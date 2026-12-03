import { ImageError, limitExceeded, unsupportedFormat, unsupportedOperation } from '../errors.ts'
import { inflateWebPng } from '../codecs/png-inflate.ts'
import { badFont, checkOutlines, maxFontBytes, Table } from './tables.ts'

const align4 = (n: number) => 4 * Math.ceil(n / 4)

async function* compressedChunks(bytes: Uint8Array<ArrayBuffer>) {
  // Bound how much a single writer.write() can expand before the next reader check.
  for (let i = 0; i < bytes.length; i += 4096) yield bytes.subarray(i, i + 4096)
}

async function inflateTable(
  bytes: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for await (const chunk of inflateWebPng(compressedChunks(bytes), length)) {
      chunks.push(chunk)
      total += chunk.byteLength
    }
  } catch (error) {
    if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED')
      throw badFont('WOFF table expands beyond its declared length')
    throw badFont('invalid WOFF zlib stream')
  }
  if (total !== length) throw badFont('WOFF table decompressed length mismatch')
  const output = new Uint8Array(length)
  let pos = 0
  for (const chunk of chunks) {
    output.set(chunk, pos)
    pos += chunk.length
  }
  return output
}

interface Record {
  tag: string
  offset: number
  stored: number
  length: number
}

export async function woffTables(root: Table): Promise<Map<string, Table>> {
  root.check(0, 44)
  const flavor = root.u32(4)
  const otto = root.tag(4) === 'OTTO'
  if (!otto && flavor !== 0x10000 && root.tag(4) !== 'true')
    throw unsupportedFormat('Unsupported WOFF font flavor')
  if (root.u32(8) !== root.length || root.u16(14) !== 0) throw badFont('invalid WOFF header')
  const count = root.u16(12)
  if (!count) throw badFont('empty WOFF directory')
  if (count > 256) throw limitExceeded('Too many font tables')
  root.check(44, count * 20)
  let decoded = 12 + 16 * count
  const records: Record[] = []
  let compressed = false
  let previousTag = -1
  for (let i = 0; i < count; i++) {
    const entry = 44 + 20 * i
    const tag = root.u32(entry)
    const offset = root.u32(entry + 4),
      stored = root.u32(entry + 8),
      length = root.u32(entry + 12)
    if (tag <= previousTag || stored > length || offset & 3 || (!stored && length))
      throw badFont('invalid WOFF table directory')
    previousTag = tag
    decoded += align4(length)
    if (decoded > maxFontBytes) throw limitExceeded('Decoded WOFF font exceeds 32 MiB')
    root.check(offset, align4(stored))
    records.push({ tag: root.tag(entry), offset, stored, length })
    compressed ||= stored < length
  }
  if (decoded !== root.u32(16)) throw badFont('invalid WOFF totalSfntSize')
  // Directory order is by tag. Payload order is independent.
  records.sort((a, b) => a.offset - b.offset || a.stored - b.stored)
  let end = 44 + 20 * count
  const block = (offset: number, length: number, padded: boolean) => {
    if (offset !== end || offset & 3) throw badFont('invalid WOFF block offset')
    const extent = padded ? align4(length) : length
    root.check(offset, extent)
    for (let i = length; i < extent; i++)
      if (root.u8(offset + i)) throw badFont('invalid WOFF padding')
    end += extent
  }
  for (const r of records) block(r.offset, r.stored, true)
  const meta = root.u32(24),
    metaLen = root.u32(28),
    metaOrig = root.u32(32)
  const priv = root.u32(36),
    privLen = root.u32(40)
  if (
    Boolean(meta) !== Boolean(metaLen) ||
    Boolean(meta) !== Boolean(metaOrig) ||
    Boolean(priv) !== Boolean(privLen)
  )
    throw badFont('invalid WOFF optional block')
  if (meta) block(meta, metaLen, Boolean(priv))
  if (priv) block(priv, privLen, false)
  if (end !== root.length) throw badFont('unexpected WOFF trailing bytes')
  if (compressed && typeof DecompressionStream !== 'function')
    throw unsupportedOperation('Compressed WOFF tables require DecompressionStream')

  const tables = new Map<string, Table>()
  for (const r of records) {
    const bytes = new Uint8Array(root.view.buffer, root.view.byteOffset + r.offset, r.stored)
    // Keep one compressed table in flight. In a mixed file, release the original
    // container after loading instead of retaining it through a stored table.
    const data =
      r.stored < r.length ? await inflateTable(bytes, r.length) : compressed ? bytes.slice() : bytes
    tables.set(r.tag, new Table(new DataView(data.buffer, data.byteOffset, data.byteLength)))
  }
  return checkOutlines(tables, otto)
}
