import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { readExactly } from '../../source.ts'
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

export const cziReaderDescriptor = Object.freeze({
  id: 'purejsimage/czi',
  version: '1.0.0',
  format: 'Zeiss CZI',
  extensions: Object.freeze(['czi']),
  mediaTypes: Object.freeze(['application/x-czi']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyzct' }),
})
const ascii = new TextDecoder()
const label = (bytes: Uint8Array) => ascii.decode(bytes).replace(/\0+$/, '')
const segment = (bytes: Uint8Array, name: string, position: number, size: number) => {
  if (label(bytes.subarray(0, 16)) !== name) throw invalidInput(`Missing ${name} segment`)
  const view = viewOf(bytes)
  const allocated = uint64(view, 16)
  const used = uint64(view, 24) || allocated
  checkExtent(position + 32, allocated, size)
  if (used > allocated || used < bytes.length - 32) throw invalidInput('Invalid CZI segment extent')
  return used
}

interface Plane {
  readonly entry: Uint8Array
  readonly position: number
  readonly z: number
  readonly c: number
  readonly t: number
}

const directoryPlanes = (bytes: Uint8Array, count: number) => {
  const view = viewOf(bytes)
  let offset = 0
  let width = 0,
    height = 0,
    pixelType = -1,
    depth = 1,
    channels = 1,
    times = 1
  const planes: Plane[] = []
  for (let i = 0; i < count; i++) {
    checkExtent(offset, 32, bytes.length)
    const start = offset
    if (
      view.getUint16(offset) !== 0x4456 ||
      view.getUint32(offset + 14, true) !== 0 ||
      view.getUint32(offset + 18, true) !== 0
    )
      throw unsupportedOperation('CZI requires uncompressed single-file DV subblocks')
    const type = view.getUint32(offset + 2, true)
    if (i && type !== pixelType) throw unsupportedOperation('Mixed CZI pixel types')
    pixelType = type
    const position = uint64(view, offset + 6)
    const rank = view.getUint32(offset + 28, true)
    if (rank < 2 || rank > 16) throw invalidInput('Invalid CZI rank')
    offset += 32
    checkExtent(offset, 20 * rank, bytes.length)
    const coordinates = new Map<string, number>()
    for (let n = 0; n < rank; n++, offset += 20) {
      const axis = label(bytes.subarray(offset, offset + 4))
      const origin = view.getInt32(offset + 4, true)
      const size = view.getInt32(offset + 8, true)
      const stored = view.getInt32(offset + 16, true)
      if (coordinates.has(axis) || size < 1 || origin < 0)
        throw invalidInput('Invalid CZI dimension')
      if (stored !== size) throw unsupportedOperation('CZI pyramid subblocks are unsupported')
      coordinates.set(axis, origin)
      if (axis === 'X' || axis === 'Y') {
        const previous = axis === 'X' ? width : height
        if (origin !== 0 || (i && size !== previous))
          throw unsupportedOperation('CZI requires one full subblock per XY plane')
        if (axis === 'X') width = size
        else height = size
      } else if (size !== 1 || (!['Z', 'C', 'T'].includes(axis) && origin !== 0)) {
        throw unsupportedOperation('Unsupported CZI scene, mosaic or dimension')
      }
    }
    if (!coordinates.has('X') || !coordinates.has('Y'))
      throw invalidInput('Missing CZI XY dimensions')
    const z = coordinates.get('Z') ?? 0,
      c = coordinates.get('C') ?? 0,
      t = coordinates.get('T') ?? 0
    depth = Math.max(depth, z + 1)
    channels = Math.max(channels, c + 1)
    times = Math.max(times, t + 1)
    planes.push({ position, entry: bytes.subarray(start, offset), z, c, t })
  }
  if (depth * channels * times !== count)
    throw unsupportedOperation('CZI requires a complete XYZCT grid')
  const ordered = new Map<number, Plane>()
  for (const plane of planes) {
    const index = plane.c + channels * (plane.z + depth * plane.t)
    if (ordered.has(index)) throw invalidInput('Duplicate CZI plane')
    ordered.set(index, plane)
  }
  const sampleType =
    pixelType === 0 ? 'uint8' : pixelType === 1 ? 'uint16' : pixelType === 2 ? 'float32' : undefined
  if (!sampleType) throw unsupportedOperation('CZI requires Gray8, Gray16 or Gray32Float')
  return { sampleType, width, height, channels, depth, times, ordered } as const
}

export const cziReader: ScientificReader = Object.freeze({
  descriptor: cziReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    return {
      confidence: label(await context.primary.source.read(0, 16, context)) === 'ZISRAWFILE' ? 1 : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const source = context.primary.source
    const header = await readExactly(source, 0, 112, context)
    segment(header, 'ZISRAWFILE', 0, source.size)
    const view = viewOf(header)
    if (
      view.getUint32(32, true) !== 1 ||
      view.getUint32(80, true) !== 0 ||
      view.getUint32(100, true) !== 0
    )
      throw unsupportedOperation('Unsupported multipart, incomplete or non-v1 CZI')
    const offset = uint64(view, 84)
    const table = await readExactly(source, offset, 160, context)
    const length = segment(table, 'ZISRAWDIRECTORY', offset, source.size) - 128
    const count = viewOf(table).getUint32(32, true)
    if (!count || count > 100000 || length > 16777216)
      throw limitExceeded('Unsupported CZI directory size')
    const bytes = Uint8Array.from(await readExactly(source, offset + 160, length, context))
    const { width, height, sampleType, channels, depth, times, ordered } = directoryPlanes(
      bytes,
      count,
    )
    const planeBytes = width * height * rasterSampleBytes(sampleType)
    const planes = indexedPlaneSource(source, count, planeBytes, async (index, options) => {
      const plane = ordered.get(index)
      if (!plane) throw invalidInput('Missing CZI plane')
      const prefix = Math.max(256, 16 + plane.entry.length)
      const sub = await readExactly(source, plane.position, 32 + prefix, options)
      const used = segment(sub, 'ZISRAWSUBBLOCK', plane.position, source.size)
      const fields = viewOf(sub)
      const metadataBytes = fields.getUint32(32, true)
      const attachmentBytes = fields.getUint32(36, true)
      if (
        uint64(fields, 40) !== planeBytes ||
        prefix + metadataBytes + planeBytes + attachmentBytes > used ||
        !plane.entry.every((value, i) => sub[48 + i] === value)
      )
        throw invalidInput('CZI subblock disagrees with its directory')
      return plane.position + 32 + prefix + metadataBytes
    })
    const axes = [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')]
    if (channels > 1) axes.push(indexAxis('channel', channels, 'channel'))
    if (depth > 1) axes.push(indexAxis('z', depth, 'space'))
    if (times > 1) axes.push(indexAxis('time', times, 'time'))
    const dataset = createContiguousArrayDataset({
      source: planes,
      dataOffset: 0,
      sourceSampleType: sampleType,
      sourceLittleEndian: true,
      axes,
      components: [{ id: 'value', kind: 'intensity' }],
      limits: microscopyLimits,
    })
    return singleDatasetDocument({
      context,
      reader: cziReaderDescriptor,
      metadata: { subblocks: count },
      dataset,
      datasetId: 'image',
    })
  },
})
