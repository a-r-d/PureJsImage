import { invalidInput, limitExceeded, unsupportedFormat } from '../errors.ts'

export const badFont = (reason: string) => invalidInput(`OpenType font: ${reason}`)

/** All offsets are relative to one bounded table, subtable or glyph. */
export class Table {
  readonly view: DataView<ArrayBuffer>
  constructor(view: DataView<ArrayBuffer>) {
    this.view = view
  }
  get length(): number {
    return this.view.byteLength
  }
  check(at: number, size: number): void {
    if (
      !Number.isSafeInteger(at) ||
      !Number.isSafeInteger(size) ||
      at < 0 ||
      size < 0 ||
      at > this.length - size
    ) {
      throw badFont('offset exceeds table bounds')
    }
  }
  slice(at: number, size = this.length - at): Table {
    this.check(at, size)
    return new Table(new DataView(this.view.buffer, this.view.byteOffset + at, size))
  }
  u8(at: number): number {
    this.check(at, 1)
    return this.view.getUint8(at)
  }
  u16(at: number): number {
    this.check(at, 2)
    return this.view.getUint16(at)
  }
  i16(at: number): number {
    this.check(at, 2)
    return this.view.getInt16(at)
  }
  u32(at: number): number {
    this.check(at, 4)
    return this.view.getUint32(at)
  }
  tag(at: number): string {
    return String.fromCharCode(this.u8(at), this.u8(at + 1), this.u8(at + 2), this.u8(at + 3))
  }
}

export const maxFontBytes = 32 * 1024 * 1024

export function fontRoot(input: Uint8Array | ArrayBuffer): Table {
  if (!(input instanceof Uint8Array || input instanceof ArrayBuffer))
    throw badFont('expected font bytes')
  if (input.byteLength < 12) throw badFont('truncated directory')
  if (input.byteLength > maxFontBytes) throw limitExceeded('Font exceeds 32 MiB')
  // Own a snapshot so callers can recycle their input as soon as loadFont returns.
  const bytes = new Uint8Array(input instanceof ArrayBuffer ? new Uint8Array(input) : input)
  return new Table(new DataView(bytes.buffer))
}

export function fontTables(root: Table): Map<string, Table> {
  if (root.tag(0) === 'wOFF') throw unsupportedFormat('Use loadFontAsync() for WOFF 1 fonts')
  if (root.tag(0) === 'wOF2') throw unsupportedFormat('WOFF2 fonts are unsupported')
  if (root.u32(0) !== 0x10000 && root.tag(0) !== 'true' && root.tag(0) !== 'OTTO') {
    throw unsupportedFormat('Expected a TrueType or OpenType font')
  }
  const count = root.u16(4)
  if (count > 256) throw limitExceeded('Too many font tables')
  root.check(12, count * 16)
  const tables = new Map<string, Table>()
  const extents: { start: number; end: number }[] = []
  for (let i = 0; i < count; i++) {
    const entry = 12 + i * 16
    const tag = root.tag(entry)
    const offset = root.u32(entry + 8)
    const size = root.u32(entry + 12)
    if (tables.has(tag) || (offset & 3) !== 0 || offset < 12 + count * 16)
      throw badFont('invalid table directory')
    tables.set(tag, root.slice(offset, size))
    if (size) extents.push({ start: offset, end: offset + size })
  }
  extents.sort((a, b) => a.start - b.start)
  let end = 0
  for (const table of extents) {
    if (table.start < end) throw badFont('overlapping tables')
    end = table.end
  }
  return checkOutlines(tables, root.tag(0) === 'OTTO')
}

export function checkOutlines(tables: Map<string, Table>, otto: boolean): Map<string, Table> {
  if (tables.has('CFF2')) throw unsupportedFormat('CFF2 variable outlines are unsupported')
  if (otto ? !tables.has('CFF ') : !tables.has('glyf') || tables.has('CFF ')) {
    throw unsupportedFormat('Expected monochrome outlines matching the font signature')
  }
  return tables
}

export const required = (tables: ReadonlyMap<string, Table>, name: string): Table => {
  const table = tables.get(name)
  if (!table) throw badFont(`missing ${name} table`)
  return table
}

/** First record whose key is at least the requested value, or count. */
export function lowerBound(count: number, key: (index: number) => number, value: number): number {
  let lo = 0
  let hi = count
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (key(mid) < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function cmap4(source: Table, glyphs: number): (cp: number) => number {
  const t = source.slice(0, source.u16(2))
  const count = t.u16(6) / 2
  if (!Number.isInteger(count) || !count) throw badFont('invalid cmap segment count')
  t.check(14, 2 + count * 8)
  const end = (i: number) => t.u16(14 + i * 2)
  const start = (i: number) => t.u16(16 + (count + i) * 2)
  const glyph = (i: number, cp: number) => {
    const delta = t.i16(16 + (2 * count + i) * 2)
    const at = 16 + (3 * count + i) * 2
    const range = t.u16(at)
    if (!range) return (cp + delta) & 65535
    const address = at + range + (cp - start(i)) * 2
    if (range & 1 || address < 16 + count * 8) throw badFont('invalid cmap glyph array')
    const id = t.u16(address)
    return id === 0 ? 0 : (id + delta) & 65535
  }
  let prev = -1
  for (let i = 0; i < count; i++) {
    const first = start(i)
    const last = end(i)
    if (first <= prev || first > last) throw badFont('unordered cmap segments')
    // Disjoint BMP ranges visit at most 65,536 character codes.
    for (let cp = first; cp <= last; cp++) {
      if (glyph(i, cp) >= glyphs) throw badFont('cmap glyph out of range')
    }
    prev = last
  }
  if (prev !== 65535) throw badFont('missing cmap sentinel')
  return (cp) => {
    const i = lowerBound(count, end, cp)
    return i < count && start(i) <= cp ? glyph(i, cp) : 0
  }
}

function cmap12(source: Table, glyphs: number): (cp: number) => number {
  const t = source.slice(0, source.u32(4))
  const count = t.u32(12)
  t.check(16, count * 12)
  if (count > 131072) throw limitExceeded('Too many cmap groups')
  const end = (i: number) => t.u32(20 + i * 12)
  let previous = -1
  for (let i = 0; i < count; i++) {
    const start = t.u32(16 + i * 12)
    const last = end(i)
    if (
      start <= previous ||
      start > last ||
      last > 0x10ffff ||
      t.u32(24 + i * 12) + last - start >= glyphs
    ) {
      throw badFont('invalid cmap group')
    }
    previous = last
  }
  return (cp) => {
    const i = lowerBound(count, end, cp)
    if (i === count) return 0
    const start = t.u32(16 + i * 12)
    return cp < start ? 0 : t.u32(24 + i * 12) + cp - start
  }
}

export function characterMap(table: Table, glyphs: number): (cp: number) => number {
  if (table.u16(0) !== 0) throw badFont('invalid cmap version')
  const count = table.u16(2)
  table.check(4, count * 8)
  let bmp: Table | undefined
  let full: Table | undefined
  for (let i = 0; i < count; i++) {
    const at = 4 + i * 8
    const platform = table.u16(at)
    const encoding = table.u16(at + 2)
    const sub = table.slice(table.u32(at + 4))
    const format = sub.u16(0)
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue
    if (format === 12) full ??= sub
    if (format === 4) bmp ??= sub
  }
  if (full) return cmap12(full, glyphs)
  if (bmp) return cmap4(bmp, glyphs)
  throw unsupportedFormat('Font requires a Unicode cmap of format 4 or 12')
}

type Kerning = (left: number, right: number) => number

export function legacyKerning(table: Table | undefined, glyphs: number): Kerning {
  const pairs: { find: Kerning; override: boolean }[] = []
  if (table && table.u16(0) === 0) {
    let at = 4
    const count = table.u16(2)
    if (count > 64) throw limitExceeded('Too many kerning subtables')
    for (let i = 0; i < count; i++) {
      const t = table.slice(at, table.u16(at + 2))
      const coverage = t.u16(4)
      at += t.length
      if ((coverage & ~8) !== 1) continue
      const n = t.u16(6)
      t.check(14, n * 6)
      const key = (index: number) => t.u32(14 + index * 6)
      let prev = -1
      for (let j = 0; j < n; j++) {
        const k = key(j)
        if (k <= prev || k >>> 16 >= glyphs || (k & 65535) >= glyphs)
          throw badFont('invalid kern pair')
        prev = k
      }
      pairs.push({
        override: (coverage & 8) !== 0,
        find: (left, right) => {
          const k = left * 65536 + right
          const j = lowerBound(n, key, k)
          return j < n && key(j) === k ? t.i16(18 + 6 * j) : Number.NaN
        },
      })
    }
  }
  return (a, b) => {
    let adjust = 0
    for (const pair of pairs) {
      const v = pair.find(a, b)
      if (!Number.isNaN(v)) adjust = pair.override ? v : v + adjust
    }
    return adjust
  }
}
