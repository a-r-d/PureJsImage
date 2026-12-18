import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { ascii, gridView } from './terrain-grid.ts'

export interface PciSegment {
  readonly name: string
  readonly type: number
  // Start and capacity exclude the two sector segment header.
  readonly start: number
  readonly capacity: number
}

export function decimal(text: string) {
  if (!/^ *-?\d+ *$/u.test(text) || !Number.isSafeInteger(Number(text)))
    throw invalidInput('Invalid PCIDSK integer field')
  return Number(text)
}

const maxPages = 262144

function pageMap(
  data: Uint8Array,
  v2: boolean,
  segments: ReadonlyMap<number, PciSegment>,
  width: number,
  height: number,
) {
  const v = gridView(data)
  const text = (pos: number, n: number) => ascii(data.subarray(pos, pos + n))
  if (data.length < 512 || text(0, 10) !== 'VERSION  1' || text(509, 1) !== 'L')
    throw unsupportedOperation('Expected a little-endian PCIDSK block directory')
  if (!v2 && text(128, 12) !== 'SUBVERSION 1')
    throw unsupportedOperation('Expected PCIDSK TILEV1.1 or TILEV2')
  const pageSize = v2 ? v.getUint32(14, true) : 8192
  if (pageSize < 8192 || pageSize > 1048576 || (pageSize & (pageSize - 1)) !== 0)
    throw unsupportedOperation('Unsupported PCIDSK page size')
  const layers = v2 ? v.getUint32(10, true) : decimal(text(10, 8))
  if (layers < 1 || layers > 4096) throw limitExceeded('Invalid PCIDSK layer count')
  const entries = v2 ? 0 : decimal(text(18, 8))
  if (entries < 0 || entries > maxPages) throw limitExceeded('Invalid PCIDSK directory size')
  // TILEV1.1 has linked ASCII block records before the layer headers.
  // TILEV2 has a binary block vector after all layer and tile headers.
  const layer = 512 + entries * 28
  const info = layer + (v2 ? 18 : 24) * layers
  const table = info + 38 * layers + 18
  if (info + 38 * layers > data.length) throw invalidInput('Truncated PCIDSK layer headers')
  if ((v2 ? v.getUint16(layer, true) : decimal(text(layer, 4))) !== 2)
    throw unsupportedOperation('Expected PCIDSK image layer zero')
  const first = v2 ? v.getUint32(layer + 2, true) : decimal(text(layer + 4, 8))
  const length = v2 ? Number(v.getBigUint64(layer + 10, true)) : decimal(text(layer + 12, 12))
  const pages = Math.ceil(length / pageSize)
  if (length <= 0 || length > 2147483648 || pages > maxPages)
    throw limitExceeded('Invalid PCIDSK layer size')
  if (v2 && (v.getUint32(layer + 6, true) !== pages || table + 6 * (first + pages) > data.length))
    throw invalidInput('Invalid PCIDSK binary block range')
  const tw = v.getUint32(info + 8, true),
    th = v.getUint32(info + 12, true)
  if (v.getUint32(info, true) !== width || v.getUint32(info + 4, true) !== height || !tw || !th)
    throw invalidInput('PCIDSK layer dimensions disagree with the image header')
  if (
    text(info + 16, 4).trim() !== '8U' ||
    text(info + 20, 8).trim() !== 'NONE' ||
    v.getUint16(info + 28, true) !== 0
  )
    throw unsupportedOperation('Expected uncompressed PCIDSK byte tiles without a fill value')
  const count = Math.ceil(width / tw) * Math.ceil(height / th)
  if (tw * th > 1048576 || count > 262144)
    throw limitExceeded('PCIDSK tile or index exceeds the supported limit')
  const offsets = new Float64Array(pages)
  const visited = new Set<number>()
  let index = first
  for (let i = 0; i < pages; i++) {
    const pos = v2 ? table + index * 6 : 512 + index * 28
    if (!v2 && (index < 0 || index >= entries || decimal(text(pos + 12, 8)) !== 0))
      throw invalidInput('Invalid PCIDSK block chain')
    const id = v2 ? v.getUint16(pos, true) : decimal(text(pos, 4))
    const block = v2 ? v.getUint32(pos + 2, true) : decimal(text(pos + 4, 8))
    const s = segments.get(id)
    const used = Math.min(pageSize, length - i * pageSize)
    if (
      s?.type !== 182 ||
      s.name !== (v2 ? 'TileData' : 'SysBData') ||
      block < 0 ||
      block * pageSize + used > s.capacity
    )
      throw invalidInput('Invalid PCIDSK block reference')
    const start = s.start + block * pageSize
    if (visited.has(start)) throw invalidInput('Repeated PCIDSK block')
    visited.add(start)
    offsets[i] = start
    index = v2 ? index + 1 : decimal(text(pos + 20, 8))
  }
  if (!v2 && index !== -1) throw invalidInput('Unterminated PCIDSK block chain')
  return { offsets, pageSize, length, tw, th, count }
}

export async function pcidskTiles(
  source: ImageSource,
  dir: PciSegment,
  segments: ReadonlyMap<number, PciSegment>,
  width: number,
  height: number,
  options: AbortOptions,
) {
  const v2 = dir.name === 'TileDir'
  if (dir.capacity > 8388608) throw limitExceeded('PCIDSK directory exceeds 8 MiB')
  const { offsets, pageSize, length, tw, th, count } = pageMap(
    await readExactly(source, dir.start, dir.capacity, options),
    v2,
    segments,
    width,
    height,
  )
  async function read(offset: number, bytes: number, request: AbortOptions) {
    if (offset + bytes > length) throw invalidInput('PCIDSK read exceeds layer')
    let out: Uint8Array | undefined
    for (let pos = 0; pos < bytes; ) {
      throwIfAborted(request.signal)
      const index = Math.floor((offset + pos) / pageSize)
      const start = offsets[index]
      if (start === undefined) throw invalidInput('Missing PCIDSK page')
      const within = (offset + pos) % pageSize
      const n = Math.min(pageSize - within, bytes - pos)
      if (start + within + n > source.size) throw invalidInput('PCIDSK read exceeds file size')
      const part = await readExactly(source, start + within, n, request)
      if (n === bytes) return part
      out ??= new Uint8Array(bytes)
      out.set(part, pos)
      pos += n
    }
    if (!out) throw invalidInput('Empty PCIDSK layer read')
    return out
  }
  const indexSize = v2 ? count * 12 : 128 + count * 20
  const index = await read(0, indexSize, options)
  const view = gridView(index)
  const text = v2 ? '' : ascii(index)
  if (
    !v2 &&
    (decimal(text.slice(0, 8)) !== width ||
      decimal(text.slice(8, 16)) !== height ||
      decimal(text.slice(16, 24)) !== tw ||
      decimal(text.slice(24, 32)) !== th ||
      text.slice(32, 36).trim() !== '8U' ||
      text.slice(54, 62).trim() !== 'NONE')
  )
    throw invalidInput('PCIDSK tile index disagrees with layer')
  const starts = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const off = 128 + i * 12
    const s = 128 + count * 12 + i * 8
    // TILEV2 stores a repeated byte pattern in the size field of a sparse tile.
    const start = v2 ? Number(view.getBigInt64(i * 12, true)) : decimal(text.slice(off, off + 12))
    const size = v2 ? view.getUint32(i * 12 + 8, true) : decimal(text.slice(s, s + 8))
    if (!size || start === -1) throw unsupportedOperation('Sparse PCIDSK tiles are unsupported')
    if (start < indexSize || size !== tw * th || start + size > length)
      throw invalidInput('Invalid PCIDSK tile extent')
    starts[i] = start
  }
  // A sparse layer can end immediately after its index. For a dense layer,
  // require the used portion of every page, excluding unused segment capacity.
  for (let i = 0; i < offsets.length; i++) {
    if ((offsets[i] ?? Infinity) + Math.min(pageSize, length - i * pageSize) > source.size)
      throw invalidInput('PCIDSK page exceeds file size')
  }
  return {
    tileWidth: tw,
    tileHeight: th,
    async readTile(i: number, w: number, h: number, request: AbortOptions) {
      const start = starts[i]
      if (start === undefined) throw invalidInput('Missing PCIDSK tile')
      const data = await read(start, tw * th, request)
      if (w === tw && h === th) return data
      const out = new Uint8Array(w * h)
      for (let y = 0; y < h; y++) out.set(data.subarray(y * tw, y * tw + w), y * w)
      return out
    },
  }
}
