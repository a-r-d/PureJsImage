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

type SampleType = 'float64' | 'uint8' | 'float32' | 'uint32' | 'uint16'
type Samples = Float64Array | Uint8Array | Float32Array | Uint32Array | Uint16Array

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

export function classShape(definition: MeasurementDefinition): readonly [number, number] {
  const { selection } = definition
  if (selection.kind !== 'ndvi' || !selection.quality)
    throw invalidInput('Unexpected scene classification subset')
  const { width, height } = selection.quality.roi
  return [height, width]
}

export function encodeArray(data: Samples, shape: readonly number[]) {
  const type =
    data instanceof Float64Array
      ? 'float64'
      : data instanceof Float32Array
        ? 'float32'
        : data instanceof Uint32Array
          ? 'uint32'
          : data instanceof Uint16Array
            ? 'uint16'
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
  classFile?: Uint8Array,
): MeasurementArrays {
  const shape = measurementShape(definition)
  const values = decodeArray(
    valuesFile,
    definition.selection.kind === 'ndvi' ? 'float32' : 'float64',
    shape,
  )
  const mask = decodeArray(maskFile, 'uint8', shape)
  if (
    !(values instanceof Float64Array || values instanceof Float32Array) ||
    !(mask instanceof Uint8Array)
  )
    throw invalidInput('Unsupported result dtype')
  if (!subsetFile) {
    if (classFile) throw invalidInput('Scene classes require embedded samples')
    return { values, mask }
  }
  const samples = decodeArray(subsetFile, definition.selection.sampleType, sampleShape(definition))
  if (definition.selection.kind === 'ndvi') {
    if (!(samples instanceof Uint16Array)) throw invalidInput('Expected raw uint16 digital numbers')
    if (!classFile && definition.selection.quality)
      throw invalidInput('Missing classes.npy for screened NDVI')
    if (!classFile) return { values, mask, samples }
    const classes = decodeArray(classFile, 'uint8', classShape(definition))
    if (!(classes instanceof Uint8Array) || classes.some((n) => n > 11))
      throw invalidInput('Invalid Sentinel-2 scene classes')
    return { values, mask, samples, classes }
  }
  if (classFile) throw invalidInput('Unexpected scene classification subset')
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
  const { values, mask, samples, classes } = arrays
  const { roi, operation } = definition.request
  const { selection } = definition
  const { outputs } = selection
  const pixels = roi.width * roi.height
  if (!Number.isSafeInteger(pixels) || pixels < 1 || pixels > maxPixels || outputs.length > 7)
    throw limitExceeded('Measurement result exceeds the output budget')
  if (
    !(selection.kind === 'ndvi'
      ? values instanceof Float32Array
      : values instanceof Float64Array) ||
    !(mask instanceof Uint8Array) ||
    values.length !== pixels * outputs.length ||
    mask.length !== values.length
  )
    throw invalidInput('Measurement result dimensions disagree')
  const embeddedSampleBytes = (samples?.byteLength ?? 0) + (classes?.byteLength ?? 0)
  if (
    samples &&
    (embeddedSampleBytes > maxSubsetBytes ||
      samples.length !== pixels * selection.selectedIndices.length ||
      !(selection.sampleType === 'uint16'
        ? samples instanceof Uint16Array
        : selection.sampleType === 'float32'
          ? samples instanceof Float32Array
          : samples instanceof Uint32Array))
  )
    throw invalidInput('Numeric subset type or length differs from the job')
  const quality = selection.kind === 'ndvi' && samples ? selection.quality?.roi : undefined
  if (
    quality
      ? !(classes instanceof Uint8Array) ||
        classes.length !== quality.width * quality.height ||
        classes.some((v) => v > 11)
      : classes !== undefined
  )
    throw invalidInput('Scene classification subset differs from the job')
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
    roi: { ...roi },
    hashes: { ...hashes },
    products,
    preview: { product: last.name, scale: 'linear', invalidColor: 'magenta' },
    embeddedSampleBytes,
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
  // Capture all pixels before the first await. Reuse the top-down BMP body
  // as RGB input. The encoder consumes a row before the sink replaces it.
  const stride = (3 * width + 3) & ~3
  const output = new Uint8Array(54 + stride * height)
  const rgb = output.subarray(54)
  let src = values.length - width * height
  for (let y = 0; y < height; y++) {
    throwIfAborted(options.signal)
    const end = y * stride + width * 3
    for (let i = y * stride; i < end; i += 3, src++) {
      const level =
        span === 0 ? 128 : Math.round((((values[src] ?? 0) * factor - low) / span) * 255)
      rgb[i] = rgb[i + 2] = mask[src] ? level : 255
      rgb[i + 1] = mask[src] ? level : 0
    }
  }

  let offset = 0
  const sink: ImageSink = {
    async write(bytes) {
      throwIfAborted(options.signal)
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
  await encoder.write({ x: 0, y: 0, width, height, stride, format: 'rgb8', data: rgb })
  await encoder.finish()
  await sink.close()
  throwIfAborted(options.signal)
  return output
}
