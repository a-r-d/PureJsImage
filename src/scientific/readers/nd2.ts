import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, type ImageSourceReadOptions, readExactly } from '../../source.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import {
  checkExtent,
  indexAxis,
  indexedPlaneSource,
  microscopyLimits,
  uint64,
  viewOf,
} from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const nd2ReaderDescriptor = Object.freeze({
  id: 'purejsimage/nd2',
  version: '1.0.0',
  format: 'Nikon ND2',
  extensions: Object.freeze(['nd2']),
  mediaTypes: Object.freeze(['application/x-nd2']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})
const signature = 'ND2 FILE SIGNATURE CHUNK NAME01!'
const footer = 'ND2 CHUNK MAP SIGNATURE 0000001!'
const mapName = 'ND2 FILEMAP SIGNATURE NAME 0001!'
const magic = 0x0abeceda
const ascii = new TextDecoder()
const utf16 = new TextDecoder('utf-16le')
const matches = (bytes: Uint8Array) =>
  bytes.length >= 48 &&
  viewOf(bytes).getUint32(0, true) === magic &&
  ascii.decode(bytes.subarray(16, 48)) === signature

const chunk = async (
  source: ImageSource,
  position: number,
  name: string,
  options: ImageSourceReadOptions,
) => {
  checkExtent(position, 16 + name.length, source.size)
  const bytes = await readExactly(source, position, 16 + name.length, options)
  const view = viewOf(bytes)
  const nameBytes = view.getUint32(4, true)
  if (
    view.getUint32(0, true) !== magic ||
    nameBytes < name.length ||
    ascii.decode(bytes.subarray(16)) !== name
  )
    throw invalidInput(`Invalid ND2 chunk ${name}`)
  const size = uint64(view, 8)
  const offset = position + 16 + nameBytes
  checkExtent(offset, size, source.size)
  return { offset, size }
}

const chunkMap = async (context: ScientificOpenContext) => {
  const source = context.primary.source
  const tail = await readExactly(source, source.size - 40, 40, context)
  if (ascii.decode(tail.subarray(0, 32)) !== footer)
    throw unsupportedOperation('ND2 requires a chunk map')
  const map = await chunk(source, uint64(viewOf(tail), 32), mapName, context)
  if (map.size > 16777216) throw limitExceeded('ND2 chunk map exceeds 16 MiB')
  const bytes = await readExactly(source, map.offset, map.size, context)
  const view = viewOf(bytes)
  const entries = new Map<string, { position: number; size: number }>()
  let offset = 0
  while (offset < bytes.length) {
    const end = bytes.indexOf(33, offset)
    if (end < 0 || end - offset > 1024) throw invalidInput('Invalid ND2 map key')
    const key = ascii.decode(bytes.subarray(offset, end + 1))
    if (key === footer) return entries
    checkExtent(end + 1, 16, map.size)
    if (key === 'ImageAttributesLV!' || /^ImageDataSeq\|\d+!$/.test(key)) {
      if (entries.has(key)) throw invalidInput('Duplicate ND2 image chunk')
      if (entries.size > 100000) throw limitExceeded('Too many ND2 images')
      entries.set(key, { position: uint64(view, end + 1), size: uint64(view, end + 9) })
    }
    offset = end + 17
  }
  throw invalidInput('Missing ND2 map terminator')
}

// The ImageAttributesLV chunk is a single CLx list of typed scalar fields.
const attributes = (data: Uint8Array) => {
  const view = viewOf(data)
  if (
    data[0] !== 11 ||
    data[1] !== 19 ||
    utf16.decode(data.subarray(2, 40)) !== 'SLxImageAttributes\0'
  )
    throw unsupportedOperation('Unsupported ND2 attribute list')
  checkExtent(40, 12, data.length)
  const count = view.getUint32(40, true)
  const end = uint64(view, 44)
  if (count > 256 || end > data.length || end + count * 8 > data.length)
    throw invalidInput('Invalid ND2 attribute bounds')
  let offset = 52
  const fields = new Map<string, number>()
  for (let i = 0; i < count; i++) {
    checkExtent(offset, 2, end)
    const type = data[offset]
    const length = (data[offset + 1] ?? 0) * 2
    offset += 2
    checkExtent(offset, length, end)
    const name = utf16.decode(data.subarray(offset, offset + length)).replace(/\0$/, '')
    offset += length
    if (type !== 2 && type !== 3 && type !== 6)
      throw unsupportedOperation('Unsupported ND2 attribute type')
    checkExtent(offset, type === 6 ? 8 : 4, end)
    if (fields.has(name)) throw invalidInput('Duplicate ND2 image attribute')
    fields.set(name, type === 6 ? view.getFloat64(offset, true) : view.getUint32(offset, true))
    offset += type === 6 ? 8 : 4
  }
  return fields
}

export const nd2Reader: ScientificReader = Object.freeze({
  descriptor: nd2ReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: matches(await context.primary.source.read(0, 48, context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const source = context.primary.source
    const header = await readExactly(source, 0, 54, context)
    if (!matches(header) || ascii.decode(header.subarray(48)) !== 'Ver3.0')
      throw unsupportedOperation('ND2 requires a version 3.0 signature')
    const entries = await chunkMap(context)
    const name = 'ImageAttributesLV!'
    const info = entries.get(name)
    if (!info) throw unsupportedOperation('ND2 image attributes are missing')
    const attr = await chunk(source, info.position, name, context)
    if (attr.size !== info.size || attr.size > 65536)
      throw invalidInput('Invalid ND2 attribute size')
    const fields = attributes(await readExactly(source, attr.offset, attr.size, context))
    const width = fields.get('uiWidth') ?? 0
    const height = fields.get('uiHeight') ?? 0
    const count = fields.get('uiSequenceCount') ?? 0
    const components = fields.get('uiComp') ?? 0
    const bits = fields.get('uiBpcInMemory')
    const rowBytes = fields.get('uiWidthBytes') ?? 0
    if (
      fields.get('eCompression') !== 2 ||
      (bits !== 8 && bits !== 16) ||
      (fields.get('ePixelType') ?? 1) !== 1
    )
      throw unsupportedOperation('ND2 requires uncompressed 8- or 16-bit unsigned images')
    const bytes = bits / 8
    if (
      count < 1 ||
      count !== entries.size - 1 ||
      components < 1 ||
      width < 1 ||
      height < 1 ||
      rowBytes < width * components * bytes ||
      rowBytes % bytes !== 0
    )
      throw invalidInput('Invalid ND2 sequence dimensions')
    const frameBytes = rowBytes * height
    for (let i = 0; i < count; i++) {
      if (entries.get(`ImageDataSeq|${i}!`)?.size !== frameBytes + 8)
        throw unsupportedOperation('ND2 requires complete contiguous frames')
    }
    const planes = indexedPlaneSource(source, count, frameBytes, async (index, options) => {
      const key = `ImageDataSeq|${index}!`
      const entry = entries.get(key)
      if (!entry) throw invalidInput('Missing ND2 frame')
      const image = await chunk(source, entry.position, key, options)
      if (image.size !== entry.size) throw invalidInput('ND2 chunk size mismatch')
      return image.offset + 8
    })
    const axes = [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')]
    const axisStrides = [components, rowBytes / bytes]
    if (components > 1) {
      axes.push(indexAxis('channel', components, 'channel'))
      axisStrides.push(1)
    }
    if (count > 1) {
      axes.push(indexAxis('frame', count))
      axisStrides.push(frameBytes / bytes)
    }
    const metadata = {
      bitsInMemory: bits,
      significantBits: fields.get('uiBpcSignificant') ?? bits,
      frames: count,
    }
    const dataset = createContiguousArrayDataset({
      source: planes,
      dataOffset: 0,
      sourceSampleType: bits === 8 ? 'uint8' : 'uint16',
      sourceLittleEndian: true,
      axes,
      axisStrides,
      components: [{ id: 'value', kind: 'intensity' }],
      limits: microscopyLimits,
      metadata,
    })
    return singleDatasetDocument({
      context,
      reader: nd2ReaderDescriptor,
      metadata,
      dataset,
      datasetId: 'image',
    })
  },
})
