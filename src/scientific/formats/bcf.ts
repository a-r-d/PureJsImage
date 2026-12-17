import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument } from '../../xml.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { inflateBlock } from './deflate-block.ts'

const memberLimit = 16 * 1024 * 1024
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const ascii = new TextDecoder()

export const isBcfContainer = (bytes: Uint8Array) =>
  ascii.decode(bytes.subarray(0, 8)) === 'AAMVHFSS' &&
  ascii.decode(bytes.subarray(280, 288)) === 'AASFSSGN'

// SFS offsets are chunk numbers relative to byte 280. Each chunk starts with
// 32 bytes of housekeeping. Copy the directory and pointer tables before the
// next read since an ImageSource can reuse its storage.
const openDirectory = async (context: Readonly<ScientificOpenContext>) => {
  const { source } = context.primary
  const bytes = await readExactly(source, 0, 332, context)
  if (!isBcfContainer(bytes)) throw invalidInput('Missing Bruker SFS signature')
  const header = view(bytes)
  const version = header.getFloat32(292, true)
  if (version !== Math.fround(2.6) && version !== Math.fround(2.8))
    throw unsupportedOperation('BCF requires SFS version 2.6 or 2.8')
  const stride = header.getUint32(296, true)
  const capacity = stride - 32
  const chunks = header.getUint32(328, true)
  if (stride < 1024 || stride > 1_048_576 || chunks > Math.floor((source.size - 280) / stride))
    throw invalidInput('Invalid BCF chunk geometry')
  const entries = header.getUint32(324, true)
  const perChunk = Math.floor(capacity / 512)
  const pages = header.getUint32(316, true)
  if (!perChunk || !entries || pages !== Math.ceil(entries / perChunk))
    throw invalidInput('Inconsistent BCF directory extent')
  if (entries * 512 > memberLimit) throw limitExceeded('BCF directory exceeds 16 MiB')
  const visited = new Set<number>()
  const chunk = async (index: number, length: number) => {
    if (index === 0 || index >= chunks || visited.has(index))
      throw invalidInput('Invalid or repeated BCF chunk')
    visited.add(index)
    return readExactly(source, 312 + stride * index, length, context)
  }
  // Directory entries never cross a chunk. The first word of each
  // chunk header links to the next non-contiguous page.
  const tree = new Uint8Array(entries * 512)
  let index = header.getUint32(320, true)
  for (let first = 0; first < entries; first += perChunk) {
    tree.set(await chunk(index, Math.min(entries - first, perChunk) * 512), first * 512)
    if (first + perChunk < entries)
      index = view(await readExactly(source, 280 + stride * index, 4, context)).getUint32(0, true)
  }
  const directory = view(tree)
  const find = (name: string, parent: number, optional = false) => {
    let found = -1
    for (let i = 0; i < entries; i++) {
      const start = i * 512
      if (directory.getInt32(start + 40, true) !== parent) continue
      const field = tree.subarray(start + 224, start + 480)
      const end = field.indexOf(0)
      if (end !== name.length || ascii.decode(field.subarray(0, end)) !== name) continue
      if (found >= 0) throw invalidInput(`Ambiguous BCF directory entry ${name}`)
      found = i
    }
    if (found < 0 && !optional) throw unsupportedOperation(`Missing BCF ${name}`)
    return found
  }
  const parent = find('EDSDatabase', -1)
  const readMember = async (index: number, name: string) => {
    const file = index * 512
    const length = Number(directory.getBigUint64(file + 4, true))
    if (length < 1 || length > memberLimit)
      throw limitExceeded(`BCF ${name} must be between 1 byte and 16 MiB`)
    const count = Math.ceil(length / capacity)
    if (count * 4 > capacity)
      throw unsupportedOperation(`BCF ${name} must use a single chunk index`)
    const pointers = view(Uint8Array.from(await chunk(directory.getUint32(file, true), count * 4)))
    const data = new Uint8Array(length)
    for (let i = 0; i < count; i++) {
      const offset = i * capacity
      data.set(
        await chunk(pointers.getUint32(i * 4, true), Math.min(capacity, length - offset)),
        offset,
      )
    }
    return decompress(data, context.signal, name)
  }
  const xml = await readMember(find('HeaderData', parent), 'HeaderData')
  const map = find('SpectrumData0', parent, true)
  return { header: xml, readMap: map < 0 ? undefined : () => readMember(map, 'SpectrumData0') }
}

const decompress = async (
  bytes: Uint8Array<ArrayBuffer>,
  signal: AbortSignal | undefined,
  name: string,
) => {
  if (ascii.decode(bytes.subarray(0, 4)) !== 'AACS') return bytes
  if (bytes.length < 128) throw invalidInput('Incomplete BCF AACS header')
  const fields = view(bytes)
  const blockSize = fields.getUint32(4, true)
  const count = fields.getUint32(12, true)
  if (!count || count > 1024 || !blockSize)
    throw invalidInput('Invalid BCF AACS block count or size')
  const blocks = []
  let offset = 128
  let total = 0
  for (let i = 0; i < count; i++) {
    if (offset + 16 > bytes.length) throw invalidInput('Truncated BCF block header')
    const size = fields.getUint32(offset, true)
    const length = fields.getUint32(offset + 4, true)
    const span = size + 16
    if (offset + span > bytes.length || length < 1 || length > blockSize)
      throw invalidInput('Invalid BCF block extent')
    total += length
    if (total > memberLimit) throw limitExceeded(`Decoded BCF ${name} exceeds 16 MiB`)
    blocks.push({ input: bytes.subarray(offset + 16, offset + span), length })
    offset += span
  }
  if (offset !== bytes.length) throw invalidInput(`Trailing bytes in BCF ${name}`)
  const output = new Uint8Array(total)
  let written = 0
  for (const { input, length } of blocks) {
    await inflateBlock('BCF', input, output.subarray(written, written + length), signal)
    written += length
  }
  return output
}

export const readBcfDatabase = async (context: Readonly<ScientificOpenContext>) => {
  const { header: bytes, readMap } = await openDirectory(context)
  const declaration = ascii.decode(bytes.subarray(0, 128))
  const decoder = /encoding=['"]windows-1252['"]/i.test(declaration)
    ? new TextDecoder('windows-1252')
    : ascii
  const root = parseXmlDocument(decoder.decode(bytes), {
    maxElements: 100000,
    maxCharacters: memberLimit,
  })
  const databases = root.children.filter(
    (c) => c.name === 'ClassInstance' && c.attributes.Type === 'TRTSpectrumDatabase',
  )
  if (root.name !== 'TRTSpectrumDatabase' || databases.length !== 1 || !databases[0])
    throw unsupportedOperation('BCF requires one TRTSpectrumDatabase')
  return { db: databases[0], readMap }
}
