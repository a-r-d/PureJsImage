import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../raster.ts'
import {
  normalizeScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type NormalizedScientificPlaneReadRequest,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from './dataset.ts'
import { getScientificDatasetIdentity } from './reader.ts'
import { validateRasterBlock } from './samples.ts'

export interface ScientificNpyExport {
  /** Complete NumPy v1.0 file, in row-major order. */
  readonly npy: Uint8Array<ArrayBuffer>
  /** Coordinates and provenance for the exported selection, encoded as JSON. */
  readonly sidecar: string
}

// Dataset blocks are already in canonical big-endian order. Keep their exact bit
// patterns, including NaN payloads, signed zero and integers wider than 53 bits.
const dtypes: Readonly<Record<RasterSampleType, string>> = {
  uint8: '|u1',
  int8: '|i1',
  uint16: '>u2',
  int16: '>i2',
  uint32: '>u4',
  int32: '>i4',
  uint64: '>u8',
  int64: '>i8',
  float16: '>f2',
  float32: '>f4',
  float64: '>f8',
}

const describe = (
  dataset: ScientificDataset,
  selection: NormalizedScientificPlaneReadRequest,
  shape: readonly number[],
): string => {
  const { displayAxes, fixedIndices, resolutionLevel, x, y, width, height } = selection
  const { descriptor } = dataset
  const identity = getScientificDatasetIdentity(dataset)
  const axis = (id: string, start: number, length: number) => {
    const { coordinates, entries, ...base } = resolveScientificAxisAtResolutionLevel(
      descriptor,
      id,
      resolutionLevel,
    )
    if ((entries || 'values' in coordinates) && length > 65_536) {
      throw limitExceeded('NPY sidecar supports up to 65,536 explicit coordinates per axis')
    }
    // Index coordinates refer to the original dataset, including a cropped offset.
    const values =
      'values' in coordinates ? coordinates.values.slice(start, start + length) : undefined
    const origin =
      coordinates.type === 'linear' ? coordinates.origin + start * coordinates.step : undefined
    if (origin !== undefined && !Number.isFinite(origin))
      throw invalidInput('NPY crop axis origin overflow')
    return {
      ...base,
      start,
      length,
      coordinates: values
        ? { type: coordinates.type, values }
        : origin === undefined
          ? coordinates
          : { ...coordinates, origin },
      entries: entries?.slice(start, start + length),
    }
  }
  const text = JSON.stringify({
    schemaVersion: 1,
    source: identity && {
      reader: identity.reader,
      datasetId: identity.datasetId,
      resources: identity.resources.map(({ identity: resource }) => ({
        size: resource.size,
        sha256: resource.kind === 'content' ? resource.digest : undefined,
      })),
    },
    resolutionLevel,
    shape,
    dtype: dtypes[descriptor.sampleType],
    axes: [axis(displayAxes[1], y, height), axis(displayAxes[0], x, width)],
    fixedAxes: fixedIndices.map(({ axisId, index }) => axis(axisId, index, 1)),
    components: descriptor.components,
    noDataValue: descriptor.noDataValue,
    omitted: ['source metadata', 'spatial transforms', 'display settings'],
  })
  if (text.length > 4_194_304) throw limitExceeded('NPY sidecar exceeds 4,194,304 characters')
  return text
}

/**
 * Export a native numeric crop. The shape is [height, width] with a trailing
 * component dimension for multi-component datasets. The payload limit is 64 MiB.
 */
export const exportScientificNpy = async (
  dataset: ScientificDataset,
  request: Readonly<ScientificPlaneReadRequest>,
): Promise<ScientificNpyExport> => {
  const { descriptor } = dataset
  const selection = normalizeScientificPlaneReadRequest(descriptor, request)
  const { x, y, width, height, signal } = selection
  throwIfAborted(signal)
  const channels = descriptor.components.length
  const sampleBytes = rasterSampleBytes(descriptor.sampleType)
  const pixelBytes = channels * sampleBytes
  const bytes = width * height * pixelBytes
  if (!Number.isSafeInteger(bytes) || bytes > 64 * 1024 * 1024 || height > 1_048_576) {
    throw limitExceeded('Choose a smaller NPY crop. The limit is 64 MiB and 1,048,576 rows.')
  }
  const shape = channels === 1 ? [height, width] : [height, width, channels]
  const sidecar = describe(dataset, selection, shape)
  const header = `{'descr': '${dtypes[descriptor.sampleType]}', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`
  const offset = Math.ceil((10 + header.length + 1) / 64) * 64
  const npy = new Uint8Array(offset + bytes)
  npy.set([147, 78, 85, 77, 80, 89, 1, 0])
  new DataView(npy.buffer).setUint16(8, offset - 10, true)
  npy.set(new TextEncoder().encode(header.padEnd(offset - 11, ' ') + '\n'), 10)
  // Validate tiled and padded input without retaining borrowed blocks.
  const next = new Uint32Array(height)
  for await (const block of dataset.readPlane(selection)) {
    try {
      throwIfAborted(signal)
      const { planeStride } = validateRasterBlock(block)
      const left = block.x - x
      const top = block.y - y
      if (
        block.format.sampleType !== descriptor.sampleType ||
        block.format.channels !== channels ||
        !Number.isSafeInteger(left) ||
        !Number.isSafeInteger(top) ||
        left < 0 ||
        top < 0 ||
        left + block.width > width ||
        top + block.height > height
      )
        throw invalidInput('Incompatible NPY crop block')
      for (let row = 0; row < block.height; row++) {
        if (next[top + row] !== left)
          throw invalidInput('NPY crop rows have gaps or overlapping blocks')
        next[top + row] = left + block.width
        const src = row * block.stride
        const dest = offset + ((top + row) * width + left) * pixelBytes
        if (!block.format.planar || channels === 1) {
          npy.set(block.data.subarray(src, src + block.width * pixelBytes), dest)
        } else {
          for (let c = 0; c < channels; c++) {
            let from = src + c * planeStride
            let to = dest + c * sampleBytes
            for (let col = 0; col < block.width; col++, to += pixelBytes) {
              for (let b = 0; b < sampleBytes; b++) npy[to + b] = block.data[from++] ?? 0
            }
          }
        }
      }
    } finally {
      block.release?.()
    }
  }
  throwIfAborted(signal)
  if (next.some((end) => end !== width)) throw invalidInput('Incomplete NPY crop')
  return { npy, sidecar }
}
