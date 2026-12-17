import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  inflateVolume,
  rasGeometry,
  type VolumeGzipOptions,
  type VolumeShape,
  volumeGzipLimits,
} from '../formats/brain-volume.ts'
import { probeFitsGzip } from '../formats/fits-compression.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits, viewOf } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const mghReaderDescriptor = Object.freeze({
  id: 'purejsimage/mgh',
  version: '1.0.0',
  format: 'FreeSurfer MGH / MGZ',
  extensions: Object.freeze(['mgh', 'mgz']),
  mediaTypes: Object.freeze(['application/x-mgh', 'application/x-mgz']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

export type MghReaderOptions = VolumeGzipOptions

const dataOffset = 284
const sampleTypes = new Map<number, RasterSampleType>([
  [0, 'uint8'],
  [1, 'int32'],
  [3, 'float32'],
  [4, 'int16'],
])
const gzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b

const dimensions = (header: DataView): VolumeShape => [
  header.getInt32(4),
  header.getInt32(8),
  header.getInt32(12),
]

const geometry = (header: DataView, shape: VolumeShape, resourceId: string) => {
  const embedded = header.getInt16(28) !== 0
  const floats = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => header.getFloat32(start + 4 * i))
  const spacing = embedded ? floats(30, 3) : [1, 1, 1]
  const directions = embedded ? floats(42, 9) : [-1, 0, 0, 0, 0, 1, 0, -1, 0]
  const center = embedded ? floats(78, 3) : [0, 0, 0]
  if (spacing.some((step) => !Number.isFinite(step) || step <= 0))
    throw invalidInput('Invalid MGH voxel spacing')
  // Each consecutive triplet gives one column's direction in RAS.
  // Pxyz_c is at shape / 2, not at the midpoint of the endpoint voxels.
  const matrix: number[] = []
  for (let row = 0; row < 3; row++) {
    let origin = center[row] ?? 0
    for (let col = 0; col < 3; col++) {
      const step = (directions[col * 3 + row] ?? 0) * (spacing[col] ?? 0)
      matrix.push(step)
      origin -= (step * (shape[col] ?? 0)) / 2
    }
    matrix.push(origin)
  }
  matrix.push(0, 0, 0, 1)
  const { axes, planePairs, affine } = rasGeometry(
    shape,
    matrix,
    resourceId,
    'mgh:vox2ras',
    embedded,
  )
  return { axes, planePairs, metadata: { embedded, spacing, directions, center, affine } }
}

const acquisition = async (source: ImageSource, end: number, context: ScientificOpenContext) => {
  const length = Math.min(20, source.size - end)
  if (!length) return null
  if (length % 4) throw truncatedInput('Incomplete MGH acquisition parameter')
  const params = viewOf(await readExactly(source, end, length, context))
  const value = (at: number) => {
    if (at + 4 > length) return null
    const number = params.getFloat32(at)
    return Number.isFinite(number) ? number : null
  }
  return {
    trMilliseconds: value(0),
    flipAngleRadians: value(4),
    teMilliseconds: value(8),
    tiMilliseconds: value(12),
    fieldOfViewMillimeters: value(16),
  }
}

export const createMghReader = (options: Readonly<MghReaderOptions> = {}): ScientificReader => {
  const limits = volumeGzipLimits(options)
  return Object.freeze({
    descriptor: mghReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      const { extensions, mediaTypes } = mghReaderDescriptor
      const hinted =
        resourceHasHint(primary, extensions, mediaTypes) ||
        primary.name?.toLowerCase().endsWith('.mgh.gz') === true
      if (primary.source.size < 30) return { confidence: 0 }
      const prefix = await readExactly(primary.source, 0, 30, context)
      const bytes = gzip(prefix)
        ? await probeFitsGzip(
            await primary.source.read(0, Math.min(4096, primary.source.size), context),
            context.signal,
          )
        : prefix
      if (!bytes) return { confidence: 0 }
      const header = viewOf(bytes)
      const valid =
        header.getInt32(0) === 1 &&
        dimensions(header).every((n) => n > 0) &&
        header.getInt32(16) > 0 &&
        sampleTypes.has(header.getInt32(20))
      return { confidence: valid ? (hinted ? 0.98 : 0.8) : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { primary, signal } = context
      throwIfAborted(signal)
      const compressed = gzip(await readExactly(primary.source, 0, 2, context))
      const source = compressed
        ? await inflateVolume(primary.source, limits, signal)
        : primary.source
      const header = viewOf(await readExactly(source, 0, dataOffset, context))
      if (header.getInt32(0) !== 1) throw unsupportedOperation('Only MGH version 1 is supported')
      const shape = dimensions(header)
      const frames = header.getInt32(16)
      if (shape.some((n) => n <= 0) || frames < 1) throw invalidInput('Invalid MGH dimensions')
      const type = header.getInt32(20)
      const sampleType = sampleTypes.get(type)
      if (!sampleType) throw unsupportedOperation(`Unsupported MGH data type ${type}`)
      const end =
        dataOffset + shape[0] * shape[1] * shape[2] * frames * rasterSampleBytes(sampleType)
      if (!Number.isSafeInteger(end)) throw limitExceeded('MGH volume exceeds safe integers')
      if (end > source.size) throw truncatedInput('Truncated MGH volume')
      const spatial = geometry(header, shape, primary.id)
      if (frames > 1) spatial.axes.push(indexAxis('frame', frames))
      const metadata = {
        mgh: {
          version: 1,
          shape,
          frames,
          type,
          degreesOfFreedom: header.getInt32(24),
          compressed,
          storedBytes: primary.source.size,
          decodedBytes: source.size,
          ...spatial.metadata,
          acquisition: await acquisition(source, end, context),
        },
      }
      const dataset = createContiguousArrayDataset({
        source,
        dataOffset,
        sourceSampleType: sampleType,
        sourceLittleEndian: false,
        axes: spatial.axes,
        planePairs: spatial.planePairs,
        components: [{ id: 'value', kind: 'scalar' }],
        metadata,
        limits: microscopyLimits,
      })
      return singleDatasetDocument({
        context,
        reader: mghReaderDescriptor,
        dataset,
        metadata,
        datasetId: 'volume',
        datasetName: 'FreeSurfer volume',
      })
    },
  })
}
export const mghReader = createMghReader()
