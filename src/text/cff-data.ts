import { limitExceeded, unsupportedFormat } from '../errors.ts'
import { badFont, type Table } from './tables.ts'
import type { WorkBudget } from './outlines.ts'

/** CFF 1 INDEX offsets are one-based and relative to the object data. */
export interface CffIndex {
  count: number
  end: number
  get(id: number): Table
}

function index(t: Table, at: number, budget: WorkBudget): CffIndex {
  const count = t.u16(at)
  const width = count ? t.u8(at + 2) : 1
  if (width < 1 || width > 4) throw badFont('invalid CFF INDEX offset size')
  const start = at + 3
  const data = start + (count + 1) * width - 1
  const offset = (id: number) => {
    let n = 0
    for (let i = 0; i < width; i++) n = n * 256 + t.u8(start + id * width + i)
    return n
  }
  let end = at + 2
  if (count) {
    budget.spend(count + 1)
    t.check(start, (count + 1) * width)
    if (offset(0) !== 1) throw badFont('invalid CFF INDEX start')
    let previous = 1
    for (let i = 1; i <= count; i++) {
      const next = offset(i)
      if (next < previous) throw badFont('unordered CFF INDEX')
      previous = next
    }
    end = data + previous
    t.check(end, 0)
  }
  return {
    count,
    end,
    get(id) {
      if (!Number.isInteger(id) || id < 0 || id >= count) throw badFont('invalid CFF INDEX entry')
      const first = offset(id)
      return t.slice(data + first, offset(id + 1) - first)
    },
  }
}

type Dict = Map<number, number[]>

function dictionary(t: Table, budget: WorkBudget): Dict {
  budget.spend(t.length)
  const result: Dict = new Map()
  let args: number[] = []
  for (let at = 0; at < t.length; ) {
    const op = t.u8(at++)
    if (op <= 21) {
      const key = op === 12 ? 1200 + t.u8(at++) : op
      if (result.has(key)) throw badFont('duplicate CFF DICT key')
      result.set(key, args)
      args = []
      continue
    }
    if (args.length >= 48) throw limitExceeded('CFF DICT stack limit exceeded')
    if (op === 28) {
      args.push(t.i16(at))
      at += 2
    } else if (op === 29) {
      args.push(t.u32(at) | 0)
      at += 4
    } else if (op === 30) {
      let digits = ''
      let last = false
      while (!last) {
        const pair = t.u8(at++)
        for (const nibble of [pair >>> 4, pair & 15]) {
          if (nibble === 15) {
            last = true
            break
          }
          if (nibble === 13 || digits.length >= 64) throw badFont('invalid CFF real operand')
          digits += nibble <= 9 ? String(nibble) : ['.', 'E', 'E-', '', '-'][nibble - 10]
        }
      }
      const value = Number(digits)
      if (!digits || !Number.isFinite(value)) throw badFont('invalid CFF real operand')
      args.push(value)
    } else if (op >= 32 && op <= 246) args.push(op - 139)
    else if (op >= 247 && op <= 250) args.push((op - 247) * 256 + t.u8(at++) + 108)
    else if (op >= 251 && op <= 254) args.push(-(op - 251) * 256 - t.u8(at++) - 108)
    else throw badFont('reserved CFF DICT operand')
  }
  if (args.length) throw badFont('unterminated CFF DICT operands')
  return result
}

function integer(dict: Dict, op: number, fallback?: number): number {
  const args = dict.get(op)
  if (!args && fallback !== undefined) return fallback
  const n = args?.[0]
  if (args?.length !== 1 || n === undefined || !Number.isSafeInteger(n) || n < 0)
    throw badFont('invalid CFF DICT integer')
  return n
}

type Matrix = readonly [number, number, number, number, number, number]
const defaultMatrix: Matrix = [0.001, 0, 0, 0.001, 0, 0]

function matrix(dict: Dict): Matrix | undefined {
  const values = dict.get(1207)
  if (!values) return undefined
  const [a, b, c, d, e, f] = values
  if (
    values.length !== 6 ||
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined ||
    e === undefined ||
    f === undefined
  )
    throw badFont('invalid CFF FontMatrix')
  return [a, b, c, d, e, f]
}

function concatenate([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ]
}

function localSubrs(t: Table, dict: Dict, budget: WorkBudget): CffIndex | undefined {
  const pair = dict.get(18)
  if (!pair) return undefined
  const [size, offset] = pair
  if (pair.length !== 2 || size === undefined || offset === undefined)
    throw badFont('invalid CFF Private DICT')
  const priv = dictionary(t.slice(offset, size), budget)
  if (!priv.has(19)) return undefined
  const rel = integer(priv, 19)
  if (rel < size) throw badFont('CFF local subroutines overlap Private DICT')
  return index(t, offset + rel, budget)
}

function fdSelect(t: Table, glyphs: number, count: number): Uint8Array {
  const selection = new Uint8Array(glyphs)
  const format = t.u8(0)
  if (format === 0) {
    t.check(1, glyphs)
    for (let i = 0; i < glyphs; i++) selection[i] = t.u8(1 + i)
  } else if (format === 3) {
    const ranges = t.u16(1)
    t.check(3, 3 * ranges + 2)
    if (!ranges || t.u16(3) !== 0 || t.u16(3 + 3 * ranges) !== glyphs)
      throw badFont('invalid CFF FDSelect ranges')
    for (let i = 0; i < ranges; i++) {
      const at = 3 + i * 3
      const first = t.u16(at),
        end = t.u16(at + 3)
      if (first >= end || end > glyphs) throw badFont('invalid CFF FDSelect range')
      selection.fill(t.u8(at + 2), first, end)
    }
  } else throw badFont('invalid CFF FDSelect format')
  for (const fd of selection) if (fd >= count) throw badFont('CFF FDSelect index out of range')
  return selection
}

// StandardEncoding maps these occupied code ranges to consecutive SIDs (CFF Appendix B).
const standardCodes = new Uint8Array(256)
let sid = 0
for (const [first, last] of [
  [32, 126],
  [161, 175],
  [177, 180],
  [182, 189],
  [191, 191],
  [193, 200],
  [202, 203],
  [205, 208],
  [225, 225],
  [227, 227],
  [232, 235],
  [241, 241],
  [245, 245],
  [248, 251],
] as const)
  for (let i = first; i <= last; i++) standardCodes[i] = ++sid

function accentLookup(t: Table, pos: number, glyphs: number, cid: boolean) {
  const bySid = new Uint16Array(150)
  if (pos === 0 && !cid) {
    for (let id = 1; id < Math.min(glyphs, bySid.length); id++) bySid[id] = id
  } else if (pos > 2) {
    const format = t.u8(pos++)
    if (format > 2) throw badFont('invalid CFF charset')
    for (let id = 1; id < glyphs; ) {
      const first = t.u16(pos)
      pos += 2
      const extra = format === 1 ? t.u8(pos++) : format === 2 ? t.u16(pos) : 0
      if (format === 2) pos += 2
      if (id + extra >= glyphs || first + extra > 65535) throw badFont('invalid CFF charset range')
      if (!cid)
        for (let n = 0; n <= extra && first + n < bySid.length; n++) bySid[first + n] = id + n
      id += extra + 1
    }
  } else if (cid) throw badFont('CID font lacks a custom charset')
  return (code: number): number => {
    if (cid || pos === 1 || pos === 2)
      throw unsupportedFormat(
        'CFF accented endchar requires an ISOAdobe or custom name-keyed charset',
      )
    const id = bySid[standardCodes[code] ?? 0]
    if (!id) throw badFont('unknown CFF accent component')
    return id
  }
}

export function cffData(t: Table, glyphs: number, units: number, budget: WorkBudget) {
  if (t.u8(0) !== 1) throw unsupportedFormat('Only CFF version 1 is supported')
  const header = t.u8(2)
  if (header < 4 || t.u8(3) < 1 || t.u8(3) > 4) throw badFont('invalid CFF header')
  const names = index(t, header, budget)
  const tops = index(t, names.end, budget)
  if (names.count !== 1 || tops.count !== 1) throw badFont('expected one OpenType CFF font')
  const top = dictionary(tops.get(0), budget)
  if (integer(top, 1206, 2) !== 2 || integer(top, 1205, 0) !== 0 || top.has(1220))
    throw unsupportedFormat('Expected filled Type 2 CFF outlines')
  const strings = index(t, tops.end, budget)
  const global = index(t, strings.end, budget)
  const programs = index(t, integer(top, 17), budget)
  if (programs.count !== glyphs) throw badFont('CFF CharStrings count differs from maxp')
  const topMatrix = matrix(top)
  const cid = top.has(1230)
  const accent = accentLookup(t, integer(top, 15, 0), glyphs, cid)
  const fontDict = (dict: Dict) => {
    const fdMatrix = cid ? matrix(dict) : undefined
    const m =
      topMatrix && fdMatrix
        ? concatenate(topMatrix, fdMatrix)
        : (fdMatrix ?? topMatrix ?? defaultMatrix)
    const [a, b, c, d, e, f] = m
    return {
      local: localSubrs(t, dict, budget),
      a: a * units,
      b: b * units,
      c: c * units,
      d: d * units,
      e: e * units,
      f: f * units,
    }
  }
  const fds: ReturnType<typeof fontDict>[] = []
  let selection: Uint8Array | undefined
  if (cid) {
    const fdArray = index(t, integer(top, 1236), budget)
    if (!fdArray.count || fdArray.count > 256) throw badFont('invalid CFF FDArray count')
    selection = fdSelect(t.slice(integer(top, 1237)), glyphs, fdArray.count)
    for (let i = 0; i < fdArray.count; i++) fds.push(fontDict(dictionary(fdArray.get(i), budget)))
  } else fds.push(fontDict(top))
  return {
    global,
    programs,
    accent,
    font(id: number) {
      const fd = fds[selection?.[id] ?? 0]
      if (!fd) throw badFont('missing CFF font dictionary')
      return fd
    },
  }
}
