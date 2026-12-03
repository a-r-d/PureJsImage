import { limitExceeded, unsupportedFormat } from '../errors.ts'
import { badFont, required, type Table } from './tables.ts'

import { cffData } from './cff-data.ts'
import { type2Glyph } from './type2.ts'

const maxPoints = 65536

/** Charge expensive operations cumulatively, including when a text run repeats a glyph. */
export class WorkBudget {
  remaining = 64 * 1024 * 1024
  spend(count: number): void {
    this.remaining -= count
    if (this.remaining < 0) throw limitExceeded('Text rendering work limit exceeded')
  }
}

export interface Outline {
  readonly x: Float64Array
  readonly y: Float64Array
  /** Bit 0 marks an on-curve point, bit 1 the end of a contour, bit 2 a cubic control. */
  readonly flags: Uint8Array
  readonly length: number
}

const flagsOffset = (t: Table, contours: number) => 12 + 2 * contours + t.u16(10 + 2 * contours)

// Validate the compressed coordinate stream without expanding runs or retaining outlines.
function simplePointCount(t: Table, contours: number): number {
  if (!contours && t.length === 10) return 0
  let at = flagsOffset(t, contours)
  t.check(at, 0)
  let last = -1
  for (let i = 0; i < contours; i++) {
    const end = t.u16(10 + i * 2)
    if (end <= last) throw badFont('invalid contour endpoints')
    last = end
  }
  const count = last + 1
  let coordBytes = 0
  for (let points = 0; points < count; ) {
    const flags = t.u8(at++)
    const run = 1 + (flags & 8 ? t.u8(at++) : 0)
    if (points + run > count) throw badFont('invalid glyph flag run')
    const xBytes = flags & 2 ? 1 : flags & 16 ? 0 : 2
    const yBytes = flags & 4 ? 1 : flags & 32 ? 0 : 2
    coordBytes += (xBytes + yBytes) * run
    points += run
  }
  t.check(at, coordBytes)
  return count
}

function appendSimple(
  t: Table,
  contours: number,
  out: Outline,
  start: number,
  count: number,
): void {
  if (!count) return
  let at = flagsOffset(t, contours)
  let i = start
  while (i < start + count) {
    const flag = t.u8(at++)
    const run = 1 + (flag & 8 ? t.u8(at++) : 0)
    out.flags.fill(flag, i, i + run)
    i += run
  }
  for (const axis of [0, 1]) {
    let coord = 0
    const short = 2 << axis
    const positiveOrSame = 16 << axis
    const coords = axis === 0 ? out.x : out.y
    for (let i = start; i < start + count; i++) {
      const flag = out.flags[i] ?? 0
      if (flag & short) coord += (flag & positiveOrSame ? 1 : -1) * t.u8(at++)
      else if (!(flag & positiveOrSame)) {
        coord += t.i16(at)
        at += 2
      }
      if (coord < -32768 || coord > 32767) throw badFont('glyph coordinate out of range')
      coords[i] = coord
      if (axis === 1) out.flags[i] = flag & 1
    }
  }
  for (let i = 0; i < contours; i++) {
    const end = start + t.u16(10 + 2 * i)
    out.flags[end] = (out.flags[end] ?? 0) | 2
  }
}

function* components(t: Table, glyphs: number) {
  let at = 10
  let flags = 0
  let instructions = false
  let components = 0
  do {
    if (++components > 1024) throw limitExceeded('Too many glyph components')
    flags = t.u16(at)
    const child = t.u16(at + 2)
    at += 4
    if (child >= glyphs || flags & 0xe010) throw badFont('invalid component record')
    const words = (flags & 1) !== 0
    const xy = (flags & 2) !== 0
    const arg = () => {
      if (words) {
        at += 2
        return xy ? t.i16(at - 2) : t.u16(at - 2)
      }
      const byte = t.u8(at++)
      return xy && byte >= 128 ? byte - 256 : byte
    }
    const a = arg(),
      b = arg()
    const f2dot14 = () => {
      at += 2
      return t.i16(at - 2) / 16384
    }
    let xx = 1,
      yy = 1,
      yx = 0,
      xFromY = 0
    const transform = flags & (8 | 64 | 128)
    if (transform === 8) {
      xx = f2dot14()
      yy = xx
    } else if (transform === 64) {
      xx = f2dot14()
      yy = f2dot14()
    } else if (transform === 128) {
      xx = f2dot14()
      yx = f2dot14()
      xFromY = f2dot14()
      yy = f2dot14()
    } else if (transform) throw badFont('conflicting component transforms')
    if ((flags & 0x1800) === 0x1800) throw badFont('conflicting component offsets')
    yield { flags, child, xy, a, b, xx, yy, yx, xFromY }
    instructions ||= (flags & 256) !== 0
  } while (flags & 32)
  if (instructions) t.check(at + 2, t.u16(at))
}

export function readFace(tables: ReadonlyMap<string, Table>) {
  const head = required(tables, 'head')
  const hhea = required(tables, 'hhea')
  const maxp = required(tables, 'maxp')
  const cff = tables.get('CFF ')
  const hmtx = required(tables, 'hmtx')
  head.check(0, 54)
  hhea.check(0, 36)
  maxp.check(0, cff ? 6 : 32)
  const units = head.u16(18)
  const glyphs = maxp.u16(4)
  const metrics = hhea.u16(34)
  const format = head.i16(50)
  if (
    head.u32(0) !== 0x10000 ||
    head.u32(12) !== 0x5f0f3cf5 ||
    maxp.u32(0) !== (cff ? 0x5000 : 0x10000) ||
    hhea.u32(0) !== 0x10000 ||
    hhea.i16(32) !== 0 ||
    head.i16(52) !== 0 ||
    units < 16 ||
    units > 16384 ||
    !glyphs ||
    !metrics ||
    metrics > glyphs ||
    (format !== 0 && format !== 1)
  )
    throw badFont('invalid outline metrics')
  hmtx.check(0, 4 * metrics + (glyphs - metrics) * 2)
  let ascent = hhea.i16(4)
  let descent = hhea.i16(6)
  let gap = hhea.i16(8)
  const os2 = tables.get('OS/2')
  if (os2 && os2.u16(0) >= 4 && os2.u16(62) & 128) {
    ascent = os2.i16(68)
    descent = os2.i16(70)
    gap = os2.i16(72)
  }
  if (ascent <= descent) throw badFont('invalid line metrics')

  if (cff) {
    const budget = new WorkBudget()
    const data = cffData(cff, glyphs, units, budget)
    const counts = new Uint32Array(glyphs)
    const boxes = new Float64Array(4 * glyphs)
    for (let id = 0; id < glyphs; id++) {
      const g = type2Glyph(data, id, budget)
      counts[id] = g.length
      boxes[id * 4] = g.xMin
      boxes[id * 4 + 1] = g.yMin
      boxes[id * 4 + 2] = g.xMax
      boxes[id * 4 + 3] = g.yMax
    }
    return {
      units,
      glyphs,
      ascent,
      descent,
      gap,
      advance: (id: number) => hmtx.u16(Math.min(id, metrics - 1) * 4),
      bounds(id: number) {
        if (!counts[id]) return undefined
        const xMin = boxes[id * 4] ?? 0
        // A Type 2 path is already relative to its origin. Control-box xMin
        // bounds the curve for clipping; it need not be the actual left bearing.
        return {
          xMin,
          yMin: boxes[id * 4 + 1] ?? 0,
          xMax: boxes[id * 4 + 2] ?? 0,
          yMax: boxes[id * 4 + 3] ?? 0,
          bearing: xMin,
        }
      },
      outline(id: number, budget: WorkBudget): Outline {
        const length = counts[id] ?? 0
        budget.spend(length)
        const out: Outline = {
          length,
          x: new Float64Array(length),
          y: new Float64Array(length),
          flags: new Uint8Array(length),
        }
        type2Glyph(data, id, budget, out)
        return out
      },
    }
  }

  const loca = required(tables, 'loca')
  const glyf = required(tables, 'glyf')
  loca.check(0, (format ? 4 : 2) * (glyphs + 1))
  const offset = (id: number) => (format ? loca.u32(id * 4) : loca.u16(id * 2) * 2)
  if (offset(0) !== 0) throw badFont('invalid first loca offset')
  let prev = 0
  for (let i = 0; i <= glyphs; i++) {
    const next = offset(i)
    if (next < prev || next > glyf.length || (next !== prev && next - prev < 10))
      throw badFont('invalid loca offsets')
    prev = next
  }
  const glyph = (id: number) => {
    if (id < 0 || id >= glyphs) throw badFont('glyph index out of range')
    const start = offset(id)
    return glyf.slice(start, offset(id + 1) - start)
  }
  const pointCounts = new Uint32Array(glyphs)
  const metricIds = new Uint16Array(glyphs)
  // A zero reference count means unvisited. Depth 255 marks the current DFS path.
  const references = new Uint16Array(glyphs)
  const depths = new Uint8Array(glyphs)
  const inspect = (id: number, level: number): void => {
    const depth = depths[id] ?? 0
    if (depth === 255) throw badFont('cyclic composite glyph')
    if (level + depth > 16) throw limitExceeded('Composite glyph exceeds depth limit')
    if (references[id]) return
    depths[id] = 255
    metricIds[id] = id
    const t = glyph(id)
    let count = 0,
      refs = 1,
      maxDepth = 0
    if (t.length) {
      if (t.i16(2) > t.i16(6) || t.i16(4) > t.i16(8)) throw badFont('invalid glyph bounds')
      const contours = t.i16(0)
      if (contours >= 0) {
        count = simplePointCount(t, contours)
        if (count > maxp.u16(6) || contours > maxp.u16(8))
          throw badFont('simple glyph exceeds maxp counts')
      } else {
        for (const { child, flags, xy, a, b } of components(t, glyphs)) {
          inspect(child, level + 1)
          const childPoints = pointCounts[child] ?? 0
          if (!xy && (a >= count || b >= childPoints)) {
            if (count && a < count + 4 && b < childPoints + 4) {
              throw unsupportedFormat('TrueType component attachment to a phantom point')
            }
            throw badFont('component point attachment out of range')
          }
          count += childPoints
          refs += references[child] ?? 0
          if (count > maxPoints || refs > 1024)
            throw limitExceeded('Composite glyph exceeds expansion limit')
          maxDepth = Math.max(maxDepth, 1 + (depths[child] ?? 0))
          if (flags & 512) metricIds[id] = metricIds[child] ?? child
        }
      }
    }
    pointCounts[id] = count
    references[id] = refs
    depths[id] = maxDepth
  }
  for (let id = 0; id < glyphs; id++) inspect(id, 0)
  const bounds = (id: number) => {
    const t = glyph(id)
    if (!t.length) return undefined
    const xMin = t.i16(2),
      yMin = t.i16(4),
      xMax = t.i16(6),
      yMax = t.i16(8)
    const metric = metricIds[id] ?? id
    const bearing = hmtx.i16(
      metric < metrics ? metric * 4 + 2 : metrics * 4 + (metric - metrics) * 2,
    )
    return { xMin, yMin, xMax, yMax, bearing }
  }
  const outline = (id: number, budget: WorkBudget): Outline => {
    const length = pointCounts[id] ?? 0
    budget.spend(length)
    const out: Outline = {
      length,
      x: new Float64Array(length),
      y: new Float64Array(length),
      flags: new Uint8Array(length),
    }
    let written = 0
    const append = (index: number) => {
      const t = glyph(index)
      if (!t.length) return
      const contours = t.i16(0)
      if (contours >= 0) {
        const count = pointCounts[index] ?? 0
        appendSimple(t, contours, out, written, count)
        written += count
        return
      }
      const start = written
      for (const { flags, child, xy, a, b, xx, yy, yx, xFromY } of components(t, glyphs)) {
        const first = written
        append(child)
        budget.spend(1 + written - first)
        for (let i = first; i < written; i++) {
          const x = out.x[i] ?? 0,
            y = out.y[i] ?? 0
          out.x[i] = xx * x + xFromY * y
          out.y[i] = yx * x + yy * y
        }
        let dx = a,
          dy = b
        if (!xy) {
          dx = (out.x[start + a] ?? 0) - (out.x[first + b] ?? 0)
          dy = (out.y[start + a] ?? 0) - (out.y[first + b] ?? 0)
        } else if (flags & 0x800) {
          dx = xx * a + xFromY * b
          dy = yx * a + yy * b
        }
        for (let i = first; i < written; i++) {
          out.x[i] = (out.x[i] ?? 0) + dx
          out.y[i] = (out.y[i] ?? 0) + dy
        }
      }
    }
    append(id)
    return out
  }
  return {
    units,
    glyphs,
    ascent,
    descent,
    gap,
    bounds,
    outline,
    advance: (id: number) => hmtx.u16(Math.min(metricIds[id] ?? id, metrics - 1) * 4),
  }
}

export type Face = ReturnType<typeof readFace>
