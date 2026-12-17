import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterBlock, type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import type { Hdf5Datatype } from './hdf5-dataset.ts'
import type { Hdf5File } from './hdf5-file.ts'

const checkedProduct = (values: readonly number[], maximum: number, label: string): number => {
  let product = 1n
  for (const value of values) {
    product *= BigInt(value)
    if (product > BigInt(maximum)) throw limitExceeded(`${label} exceeds ${maximum} bytes`)
  }
  return Number(product)
}

export const hdf5SampleType = (datatype: Hdf5Datatype): RasterSampleType => {
  if (datatype.kind === 'float') {
    if (datatype.format === 'binary16') return 'float16'
    if (datatype.format === 'binary32') return 'float32'
    return 'float64'
  }
  if (datatype.kind !== 'integer') {
    throw unsupportedOperation('HDF5 numeric data must use an integer or float datatype')
  }
  if (
    datatype.bitOffset !== 0 ||
    datatype.bitPrecision !== datatype.byteLength * 8 ||
    datatype.lowPadding !== 0 ||
    datatype.highPadding !== 0
  ) {
    throw unsupportedOperation('HDF5 numeric data uses a packed integer datatype')
  }
  if (datatype.signed) {
    if (datatype.byteLength === 1) return 'int8'
    if (datatype.byteLength === 2) return 'int16'
    if (datatype.byteLength === 4) return 'int32'
    if (datatype.byteLength === 8) return 'int64'
    throw unsupportedOperation(`HDF5 signed ${datatype.byteLength * 8}-bit data is unsupported`)
  }
  if (datatype.byteLength === 1) return 'uint8'
  if (datatype.byteLength === 2) return 'uint16'
  if (datatype.byteLength === 4) return 'uint32'
  if (datatype.byteLength === 8) return 'uint64'
  throw unsupportedOperation(`HDF5 unsigned ${datatype.byteLength * 8}-bit data is unsupported`)
}

// Only homogeneous tightly packed compounds have one component type and
// byte order. Do not reinterpret arbitrary records, padding or named fields.
export function packedHdf5Samples(type: Hdf5Datatype) {
  if (type.kind !== 'compound') return undefined
  const first = type.members[0]?.datatype
  if (!first || (first.kind !== 'integer' && first.kind !== 'float')) return undefined
  if (type.members.some(({ name }) => name.includes(','))) return undefined
  const names = type.members.map((m) => m.name).join(',')
  const complex = names === 'r,i' && first.kind === 'float'
  if (
    !complex &&
    !(first.kind === 'integer' && !first.signed && (names === 'R,G,B,A' || names === 'R,G,B'))
  )
    return undefined
  if (
    type.byteLength !== first.byteLength * type.members.length ||
    !type.members.every(
      ({ datatype, offset }, i) =>
        offset === i * first.byteLength &&
        (datatype.kind === 'integer' || datatype.kind === 'float') &&
        datatype.byteOrder === first.byteOrder &&
        hdf5SampleType(datatype) === hdf5SampleType(first),
    )
  )
    return undefined
  const components = complex
    ? [
        { id: 'real', kind: 'other' as const },
        { id: 'imaginary', kind: 'other' as const },
      ]
    : (['red', 'green', 'blue', 'alpha'] as const)
        .slice(0, type.members.length)
        .map((kind) => ({ id: kind, kind }))
  return { first, components }
}

const canonicalData = (
  data: Uint8Array<ArrayBuffer>,
  shape: readonly number[],
  horizontalAxis: number | undefined,
  verticalAxis: number | undefined,
  bytesPerSample: number,
  littleEndian: boolean,
  channels: number,
): Uint8Array<ArrayBuffer> => {
  const width = horizontalAxis === undefined ? shape[0] : shape[horizontalAxis]
  const height = verticalAxis === undefined ? 1 : shape[verticalAxis]
  if (width === undefined || height === undefined)
    throw invalidInput('HDF5 block shape is incomplete')
  const strides = new Float64Array(shape.length)
  let stride = 1
  for (let axis = shape.length - 1; axis >= 0; axis -= 1) {
    strides[axis] = stride
    stride *= shape[axis] ?? 0
  }
  const horizontalStride = horizontalAxis === undefined ? 1 : (strides[horizontalAxis] ?? 0)
  const verticalStride = verticalAxis === undefined ? 0 : (strides[verticalAxis] ?? 0)
  const direct = horizontalStride === 1 && (height === 1 || verticalStride === width)
  const output = direct ? data : new Uint8Array(data.byteLength)
  if (!direct) {
    // Transpose and normalize byte order together without a view per sample.
    const first = littleEndian ? bytesPerSample - 1 : 0
    const step = littleEndian ? -1 : 1
    let target = 0
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let source = (y * verticalStride + x * horizontalStride) * bytesPerSample * channels + first
        for (let channel = 0; channel < channels; channel++, source += bytesPerSample) {
          for (let i = 0; i < bytesPerSample; i++) output[target++] = data[source + i * step] ?? 0
        }
      }
    }
    return output
  }
  if (littleEndian && bytesPerSample > 1) {
    for (let offset = 0; offset < output.byteLength; offset += bytesPerSample) {
      for (let left = 0, right = bytesPerSample - 1; left < right; left += 1, right -= 1) {
        const value = output[offset + left] ?? 0
        output[offset + left] = output[offset + right] ?? 0
        output[offset + right] = value
      }
    }
  }
  return output
}

export class Hdf5ScientificDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly #file: Pick<Hdf5File, 'readDataset'>
  readonly #storageAxes: NormalizedScientificDatasetDescriptor['axes']
  readonly #paths: readonly string[]
  readonly #littleEndian: boolean
  readonly #maxPlaneBytes: number

  constructor(
    file: Pick<Hdf5File, 'readDataset'>,
    paths: readonly string[],
    datatype: Hdf5Datatype,
    descriptor: NormalizedScientificDatasetDescriptor,
    maxPlaneBytes: number,
    storageAxes = descriptor.axes,
  ) {
    this.#file = file
    this.#storageAxes = storageAxes
    this.#paths = paths
    const primitive = packedHdf5Samples(datatype)?.first ?? datatype
    this.#littleEndian =
      (primitive.kind === 'integer' || primitive.kind === 'float') &&
      primitive.byteLength > 1 &&
      primitive.byteOrder === 'little-endian'
    this.descriptor = descriptor
    this.#maxPlaneBytes = maxPlaneBytes
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
    if (this.#storageAxes.length < 2) {
      throw unsupportedOperation('One-dimensional HDF5 datasets support readSeries(), not planes')
    }
    const normalized = normalizeScientificPlaneReadRequest(this.descriptor, request)
    const bytesPerSample = rasterSampleBytes(this.descriptor.sampleType)
    checkedProduct(
      [normalized.width, normalized.height, bytesPerSample, this.descriptor.components.length],
      this.#maxPlaneBytes,
      'HDF5 selected plane',
    )
    const horizontalAxis = this.#storageAxes.findIndex(({ id }) => id === normalized.displayAxes[0])
    const verticalAxis = this.#storageAxes.findIndex(({ id }) => id === normalized.displayAxes[1])
    const fixed = new Map(normalized.fixedIndices.map(({ axisId, index }) => [axisId, index]))
    const start = this.#storageAxes.map((axis, index) =>
      index === horizontalAxis
        ? normalized.x
        : index === verticalAxis
          ? normalized.y
          : (fixed.get(axis.id) ?? 0),
    )
    const shape = this.#storageAxes.map((_axis, index) =>
      index === horizontalAxis ? normalized.width : index === verticalAxis ? normalized.height : 1,
    )
    const path = this.#paths[normalized.resolutionLevel]
    if (!path) throw invalidInput('HDF5 resolution level is missing')
    for await (const block of this.#file.readDataset(
      path,
      { start, shape },
      normalized.signal === undefined ? {} : { signal: normalized.signal },
    )) {
      throwIfAborted(normalized.signal)
      const width = block.shape[horizontalAxis]
      const height = block.shape[verticalAxis]
      const x = block.start[horizontalAxis]
      const y = block.start[verticalAxis]
      if (width === undefined || height === undefined || x === undefined || y === undefined) {
        throw invalidInput('HDF5 selected plane block is incomplete')
      }
      const data = canonicalData(
        block.data,
        block.shape,
        horizontalAxis,
        verticalAxis,
        bytesPerSample,
        this.#littleEndian,
        this.descriptor.components.length,
      )
      yield Object.freeze({
        x,
        y,
        width,
        height,
        stride: width * bytesPerSample * this.descriptor.components.length,
        format: Object.freeze({
          sampleType: this.descriptor.sampleType,
          channels: this.descriptor.components.length,
          planar: false,
        }),
        data,
      })
    }
  }

  async *readSeries(
    request: Readonly<ScientificSeriesReadRequest>,
  ): AsyncIterable<ScientificSeriesBlock> {
    const normalized = normalizeScientificSeriesReadRequest(this.descriptor, request)
    const selectedAxis = this.#storageAxes.findIndex(({ id }) => id === normalized.axisId)
    const bytesPerSample = rasterSampleBytes(this.descriptor.sampleType)
    checkedProduct(
      [normalized.length, bytesPerSample, this.descriptor.components.length],
      this.#maxPlaneBytes,
      'HDF5 selected series',
    )
    const fixed = new Map(normalized.fixedIndices.map(({ axisId, index }) => [axisId, index]))
    const start = this.#storageAxes.map((axis, index) =>
      index === selectedAxis ? normalized.start : (fixed.get(axis.id) ?? 0),
    )
    const shape = this.#storageAxes.map((_axis, index) =>
      index === selectedAxis ? normalized.length : 1,
    )
    const path = this.#paths[normalized.resolutionLevel]
    if (!path) throw invalidInput('HDF5 resolution level is missing')
    for await (const block of this.#file.readDataset(
      path,
      { start, shape },
      normalized.signal === undefined ? {} : { signal: normalized.signal },
    )) {
      throwIfAborted(normalized.signal)
      const blockStart = block.start[selectedAxis]
      const length = block.shape[selectedAxis]
      if (blockStart === undefined || length === undefined) {
        throw invalidInput('HDF5 selected series block is incomplete')
      }
      yield Object.freeze({
        start: blockStart,
        length,
        format: Object.freeze({
          sampleType: this.descriptor.sampleType,
          channels: this.descriptor.components.length,
          planar: false,
        }),
        data: canonicalData(
          block.data,
          block.shape,
          selectedAxis,
          undefined,
          bytesPerSample,
          this.#littleEndian,
          this.descriptor.components.length,
        ),
      })
    }
  }
}
