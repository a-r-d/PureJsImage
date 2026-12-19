import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { createBmpEncoder } from '../../codecs/bmp-pixels.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { littleEndian, swapSampleBytes } from '../../sample-bytes.ts'
import { allocateNpy } from '../../scientific/npy-export.ts'
import { nativeView } from '../../scientific/numeric-tile.ts'
import type { ImageSink } from '../../sink.ts'
import type { AnalysisProjectHashes } from '../project.ts'
import type { MeasurementArrays, MeasurementDefinition } from './model.ts'
import { maxPixels, maxSubsetBytes } from './request.ts'

type SampleType = 'float64' | 'uint8' | 'float32' | 'uint32'
type Samples = Float64Array | Uint8Array | Float32Array | Uint32Array

function changeOrder(data: Uint8Array, size: number) {
  if (!littleEndian) return
  if (size !== 8) return swapSampleBytes(data, size)
  // Reverse both words as well as their order. Preserve NaN bit patterns.
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let i = 0; i < data.byteLength; i += 8) {
    const low = view.getUint32(i, true)
    view.setUint32(i, view.getUint32(i + 4, true))
    view.setUint32(i + 4, low)
  }
}

export function measurementShape({
  selection,
  request,
}: MeasurementDefinition): readonly [number, number, number] {
  return [selection.outputs.length, request.roi.height, request.roi.width]
}

export function sampleShape({
  selection,
  request,
}: MeasurementDefinition): readonly [number, number, number] {
  return [request.roi.height, request.roi.width, selection.selectedIndices.length]
}

export function encodeArray(data: Samples, shape: readonly number[]) {
  const type =
    data instanceof Float64Array
      ? 'float64'
      : data instanceof Float32Array
        ? 'float32'
        : data instanceof Uint32Array
          ? 'uint32'
          : 'uint8'
  if (data.length !== shape.reduce((n, v) => n * v, 1))
    throw invalidInput('Numeric payload length differs from the job')
  const { npy, offset } = allocateNpy(type, shape, data.byteLength)
  const target = npy.subarray(offset)
  target.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  changeOrder(target, data.BYTES_PER_ELEMENT)
  return npy
}

function decodeArray(bytes: Uint8Array, type: SampleType, shape: readonly number[]) {
  // Accept only the writer's exact header, with no object arrays, extra fields
  // or trailing bytes. Sizes come from the checked job, never from the file.
  const header = allocateNpy(type, shape, 0).npy
  const size = rasterSampleBytes(type)
  const length = shape.reduce((n, v) => n * v, size)
  if (
    !Number.isSafeInteger(length) ||
    length > maxSubsetBytes ||
    bytes.length !== header.length + length ||
    !header.every((n, i) => n === bytes[i])
  )
    throw invalidInput('NPY type, dimensions or length differ from the job')
  const data = Uint8Array.from(bytes.subarray(header.length))
  changeOrder(data, size)
  return nativeView(data, type)
}

export function decodeArrays(
  definition: MeasurementDefinition,
  valuesFile: Uint8Array,
  maskFile: Uint8Array,
  subsetFile?: Uint8Array,
): MeasurementArrays {
  const shape = measurementShape(definition)
  const values = decodeArray(valuesFile, 'float64', shape)
  const mask = decodeArray(maskFile, 'uint8', shape)
  if (!(values instanceof Float64Array) || !(mask instanceof Uint8Array))
    throw invalidInput('Unsupported result dtype')
  if (!subsetFile) return { values, mask }
  const samples = decodeArray(subsetFile, definition.selection.sampleType, sampleShape(definition))
  if (!(samples instanceof Float32Array || samples instanceof Uint32Array))
    throw invalidInput('Unsupported subset dtype')
  return { values, mask, samples }
}

export interface MeasurementProductSummary {
  readonly name: string
  readonly unit: string | null
  readonly valid: number
  readonly invalid: number
  readonly minimum: number | null
  readonly maximum: number | null
}

export interface MeasurementSummary {
  readonly schemaVersion: 1
  readonly operation: MeasurementDefinition['request']['operation']
  readonly roi: MeasurementDefinition['request']['roi']
  readonly hashes: AnalysisProjectHashes
  readonly products: readonly MeasurementProductSummary[]
  readonly preview: {
    readonly product: string
    readonly scale: 'linear'
    readonly invalidColor: 'magenta'
  }
  readonly embeddedSampleBytes: number
}

export function summarizeMeasurement(
  definition: MeasurementDefinition,
  hashes: AnalysisProjectHashes,
  arrays: MeasurementArrays,
): MeasurementSummary {
  const { values, mask, samples } = arrays
  const { roi, operation } = definition.request
  const outputs = definition.selection.outputs
  const pixels = roi.width * roi.height
  if (!Number.isSafeInteger(pixels) || pixels < 1 || pixels > maxPixels || outputs.length > 7)
    throw limitExceeded('Measurement result exceeds the output budget')
  if (values.length !== pixels * outputs.length || mask.length !== values.length)
    throw invalidInput('Measurement result dimensions disagree')
  if (
    samples &&
    (samples.byteLength > maxSubsetBytes ||
      samples.length !== pixels * definition.selection.selectedIndices.length ||
      !(definition.selection.sampleType === 'float32'
        ? samples instanceof Float32Array
        : samples instanceof Uint32Array))
  )
    throw invalidInput('Numeric subset type or length differs from the job')
  const products = outputs.map(({ name, unit }, plane) => {
    let minimum = Infinity
    let maximum = -Infinity
    let valid = 0
    for (let p = plane * pixels; p < (plane + 1) * pixels; p++) {
      const value = values[p]
      if (mask[p] === 0 && Number.isNaN(value)) continue
      if (mask[p] !== 1 || value === undefined || !Number.isFinite(value))
        throw invalidInput('Expected a finite value with mask 1 or NaN with mask 0')
      minimum = Math.min(minimum, value)
      maximum = Math.max(maximum, value)
      valid++
    }
    return {
      name,
      unit,
      valid,
      invalid: pixels - valid,
      minimum: valid ? minimum : null,
      maximum: valid ? maximum : null,
    }
  })
  const last = products.at(-1)
  if (!last) throw invalidInput('Measurement has no products')
  return {
    schemaVersion: 1,
    operation,
    roi,
    hashes,
    products,
    preview: { product: last.name, scale: 'linear', invalidColor: 'magenta' },
    embeddedSampleBytes: samples?.byteLength ?? 0,
  }
}

/** Display the last product using the finite range. A constant plane is mid-gray. */
export async function measurementPreview(
  arrays: MeasurementArrays,
  summary: MeasurementSummary,
  options: AbortOptions,
) {
  const product = summary.products.at(-1)
  if (!product) throw invalidInput('No preview product')
  const { width, height } = summary.roi
  const { values, mask } = arrays
  const min = product.minimum ?? 0
  const max = product.maximum ?? 0
  const factor = Number.isFinite(max - min) ? 1 : 0.5
  const low = min * factor
  const span = max * factor - low
  const row = new Uint8Array(3 * width)
  // Preallocate the encoder's top-down, padded 24-bit BMP to avoid retaining
  // an object and a copied byte array per row of a narrow, tall map.
  const output = new Uint8Array(54 + ((3 * width + 3) & ~3) * height)
  let offset = 0
  const sink: ImageSink = {
    async write(bytes) {
      if (bytes.length > output.length - offset)
        throw invalidInput('Preview exceeds its planned size')
      output.set(bytes, offset)
      offset += bytes.length
    },
    async close() {
      if (offset !== output.length) throw invalidInput('Incomplete preview')
    },
    async abort() {
      offset = 0
    },
  }
  const encoder = await createBmpEncoder(sink, { width, height, pixelFormat: 'rgb8', options: {} })
  let src = values.length - width * height
  for (let y = 0; y < height; y++) {
    throwIfAborted(options.signal)
    for (let x = 0; x < row.length; x += 3, src++) {
      const level =
        span === 0 ? 128 : Math.round((((values[src] ?? 0) * factor - low) / span) * 255)
      row[x] = row[x + 2] = mask[src] ? level : 255
      row[x + 1] = mask[src] ? level : 0
    }
    await encoder.write({
      x: 0,
      y,
      width,
      height: 1,
      stride: row.length,
      format: 'rgb8',
      data: row,
    })
  }
  await encoder.finish()
  await sink.close()
  throwIfAborted(options.signal)
  return output
}
