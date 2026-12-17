import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, type ImageSourceReadOptions, readExactly } from '../../source.ts'
import { inflateBlock } from '../formats/deflate-block.ts'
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
import { nd2Fields, nd2FrameAxes, nd2SpatialAxis } from './nd2-metadata.ts'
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
const metadataKeys = new Set([
  'ImageAttributes!',
  'ImageAttributesLV!',
  'ImageMetadata!',
  'ImageMetadataLV!',
  'ImageCalibration|0!',
  'ImageCalibrationLV|0!',
  'CustomData|AcqTimesCache!',
])
const frameLimit = 64 * 1024 * 1024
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
  let frames = 0
  while (offset < bytes.length) {
    const end = bytes.indexOf(33, offset)
    if (end < 0 || end - offset > 1024) throw invalidInput('Invalid ND2 map key')
    const key = ascii.decode(bytes.subarray(offset, end + 1))
    if (key === footer) return { entries, frames }
    checkExtent(end + 1, 16, map.size)
    const image = /^ImageDataSeq\|\d+!$/.test(key)
    if (metadataKeys.has(key) || image) {
      if (image) frames++
      if (entries.has(key)) throw invalidInput('Duplicate ND2 image chunk')
      if (frames > 100000) throw limitExceeded('Too many ND2 images')
      entries.set(key, { position: uint64(view, end + 1), size: uint64(view, end + 9) })
    }
    offset = end + 17
  }
  throw invalidInput('Missing ND2 map terminator')
}

export const nd2Reader: ScientificReader = Object.freeze({
  descriptor: nd2ReaderDescriptor,
  matchesHeader: matches,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: matches(await context.primary.source.read(0, 48, context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const source = context.primary.source
    const header = await readExactly(source, 0, 54, context)
    const version = ascii.decode(header.subarray(48))
    if (!matches(header) || (version !== 'Ver3.0' && version !== 'Ver2.1'))
      throw unsupportedOperation('ND2 requires a version 2.1 or 3.0 signature')
    const { entries, frames } = await chunkMap(context)
    const readChunk = async (key: string, maximum: number) => {
      const entry = entries.get(key)
      if (!entry) return undefined
      const block = await chunk(source, entry.position, key, context)
      // Some Nikon exports repeat the chunk position in the map size field.
      // Use only the independently bounded chunk header for those records.
      if (block.size !== entry.size && entry.size !== entry.position)
        throw invalidInput('ND2 metadata chunk size mismatch')
      if (block.size > maximum) throw limitExceeded(`ND2 ${key} exceeds metadata byte limit`)
      return readExactly(source, block.offset, block.size, context)
    }
    const xml = version === 'Ver2.1'
    const attr = await readChunk(xml ? 'ImageAttributes!' : 'ImageAttributesLV!', 65536)
    if (!attr) throw unsupportedOperation('ND2 image attributes are missing')
    const fields = nd2Fields(attr, 'SLxImageAttributes', xml).values
    const width = fields.get('uiWidth') ?? 0
    const height = fields.get('uiHeight') ?? 0
    const count = fields.get('uiSequenceCount') ?? 0
    const components = fields.get('uiComp') ?? 0
    const bits = fields.get('uiBpcInMemory')
    const rowBytes = fields.get('uiWidthBytes') ?? 0
    const compression = fields.get('eCompression')
    if (
      (compression !== 0 && compression !== 2) ||
      (bits !== 8 && bits !== 16) ||
      (fields.get('ePixelType') ?? 1) !== 1
    )
      throw unsupportedOperation(
        'ND2 requires uncompressed or lossless 8- or 16-bit unsigned images',
      )
    const bytes = bits / 8
    if (
      count < 1 ||
      count !== frames ||
      ![width, height, count, components, rowBytes].every(Number.isSafeInteger) ||
      components < 1 ||
      width < 1 ||
      height < 1 ||
      rowBytes < width * components * bytes ||
      rowBytes % bytes !== 0
    )
      throw invalidInput('Invalid ND2 sequence dimensions')
    const frameBytes = rowBytes * height
    if (!Number.isSafeInteger(frameBytes * count))
      throw limitExceeded('ND2 array size exceeds safe integers')
    if (compression === 0 && frameBytes > frameLimit)
      throw limitExceeded('ND2 decoded frame exceeds 64 MiB')
    for (let i = 0; i < count; i++) {
      const entry = entries.get(`ImageDataSeq|${i}!`)
      if (!entry) throw invalidInput('Missing ND2 frame')
      const size = compression === 2 && entry.size === entry.position ? frameBytes + 8 : entry.size
      if (size <= 8) throw invalidInput('Missing ND2 frame payload')
      if (compression === 2 && size !== frameBytes + 8)
        throw unsupportedOperation('ND2 requires complete contiguous frames')
      if (compression === 0 && size - 8 > frameLimit)
        throw limitExceeded('ND2 compressed frame exceeds 64 MiB')
    }
    const locate = async (index: number, options: ImageSourceReadOptions) => {
      const key = `ImageDataSeq|${index}!`
      const entry = entries.get(key)
      if (!entry) throw invalidInput('Missing ND2 frame')
      const image = await chunk(source, entry.position, key, options)
      if (image.size !== (compression === 2 ? frameBytes + 8 : entry.size))
        throw invalidInput('ND2 chunk size mismatch')
      return { offset: image.offset + 8, size: image.size - 8 }
    }
    // Each lossless frame is a separate zlib stream. Keep only the most
    // recently selected frame so small strided reads do not inflate it per row.
    let cached: { index: number; data: Uint8Array } | undefined
    let closed = false
    const planes: ImageSource =
      compression === 2
        ? indexedPlaneSource(
            source,
            count,
            frameBytes,
            async (index, options) => (await locate(index, options)).offset,
          )
        : {
            size: frameBytes * count,
            async read(offset, length, options = {}) {
              if (closed) throw invalidInput('ND2 document is closed')
              checkExtent(offset, length, this.size)
              const index = Math.floor(offset / frameBytes)
              const local = offset % frameBytes
              checkExtent(local, length, frameBytes)
              if (cached?.index === index) return cached.data.subarray(local, local + length)
              cached = undefined
              const block = await locate(index, options)
              const encoded = Uint8Array.from(
                await readExactly(source, block.offset, block.size, options),
              )
              const data = new Uint8Array(frameBytes)
              await inflateBlock('ND2', encoded, data, options.signal)
              if (closed) throw invalidInput('ND2 document is closed')
              cached = { index, data }
              return data.subarray(local, local + length)
            },
          }
    const calibrationKey = xml ? 'ImageCalibration|0!' : 'ImageCalibrationLV|0!'
    const calibrationData = await readChunk(calibrationKey, 65536)
    const calibration = calibrationData
      ? nd2Fields(calibrationData, 'SLxCalibration', xml)
      : undefined
    const axes = [
      nd2SpatialAxis('x', width, calibration, context.primary.id, calibrationKey),
      nd2SpatialAxis('y', height, calibration, context.primary.id, calibrationKey),
    ]
    const axisStrides = [components, rowBytes / bytes]
    if (components > 1) {
      axes.push(indexAxis('channel', components, 'channel'))
      axisStrides.push(1)
    }
    if (count > 1) {
      const key = xml ? 'ImageMetadata!' : 'ImageMetadataLV!'
      const experiment = await readChunk(key, 4_194_304)
      const fields = experiment ? nd2Fields(experiment, 'SLxExperiment', xml) : undefined
      const times =
        entries.get('CustomData|AcqTimesCache!')?.size === count * 8
          ? await readChunk('CustomData|AcqTimesCache!', count * 8)
          : undefined
      let stride = frameBytes / bytes
      for (const axis of nd2FrameAxes(fields, count, context.primary.id, key, times)) {
        axes.push(axis)
        axisStrides.push(stride)
        stride *= axis.length
      }
    }
    const metadata = {
      version: version.slice(3),
      compression: compression === 0 ? 'zlib' : 'none',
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
    const document = await singleDatasetDocument({
      context,
      reader: nd2ReaderDescriptor,
      metadata,
      dataset,
      datasetId: 'image',
    })
    if (compression === 2) return document
    return Object.freeze({
      ...document,
      close() {
        closed = true
        cached = undefined
      },
    })
  },
})
