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
import { copyNativePlane, numpyDtypes } from './native-plane.ts'

export interface ScientificNpyExport {
  /** Complete NumPy v1.0 file, in row-major order. */
  readonly npy: Uint8Array<ArrayBuffer>
  /** Coordinates and provenance for the exported selection, encoded as JSON. */
  readonly sidecar: string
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
    dtype: numpyDtypes[descriptor.sampleType],
    axes: [axis(displayAxes[1], y, height), axis(displayAxes[0], x, width)],
    fixedAxes: fixedIndices.map(({ axisId, index }) => axis(axisId, index, 1)),
    components: descriptor.components,
    noDataValue: Number.isNaN(descriptor.noDataValue) ? 'NaN' : descriptor.noDataValue,
    omitted: ['source metadata', 'spatial transforms', 'display settings'],
  })
  if (text.length > 4_194_304) throw limitExceeded('NPY sidecar exceeds 4,194,304 characters')
  return text
}

/** Internal NumPy v1 encoder for row-major planes and measurement stacks.
 * Pass zero payload bytes to obtain just the exact header for validation. */
export function allocateNpy(sampleType: RasterSampleType, shape: readonly number[], bytes: number) {
  const header = `{'descr': '${numpyDtypes[sampleType]}', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`
  const offset = Math.ceil((10 + header.length + 1) / 64) * 64
  const npy = new Uint8Array(offset + bytes)
  npy.set([147, 78, 85, 77, 80, 89, 1, 0])
  new DataView(npy.buffer).setUint16(8, offset - 10, true)
  npy.set(new TextEncoder().encode(`${header.padEnd(offset - 11, ' ')}\n`), 10)
  return { npy, offset }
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
  const { width, height, signal } = selection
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
  const { npy, offset } = allocateNpy(descriptor.sampleType, shape, bytes)
  await copyNativePlane(dataset, selection, npy.subarray(offset), width)
  return { npy, sidecar }
}
