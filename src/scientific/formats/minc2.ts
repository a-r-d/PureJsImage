import type { AbortOptions } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes, type RasterSampleType } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificAxisDescriptor,
  type ScientificAxisIndex,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import { readRasterSample } from '../samples.ts'
import { rasGeometry } from './brain-volume.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from './hdf5-attributes.ts'
import type { Hdf5File } from './hdf5-file.ts'
import { hdf5SampleType, type Hdf5ScientificDataset } from './hdf5-raster.ts'
import { attributeMap } from './hdf5-reader.ts'

export const mincImage = '/minc-2.0/image/0/image'
const dimensions = '/minc-2.0/dimensions'
type Attributes = ReadonlyMap<string, Hdf5Attribute>
const text = (attrs: Attributes, key: string) => {
  const attr = attrs.get(key)
  return attr && hdf5StringAttributeValue(attr)
}

const vector = (attrs: Attributes, key: string, count: number) => {
  const attr = attrs.get(key)
  if (
    !attr ||
    attr.dataspace.elementCount !== count ||
    (attr.datatype.kind !== 'integer' && attr.datatype.kind !== 'float')
  )
    throw invalidInput(`Invalid MINC2 ${key} attribute`)
  const { datatype, data } = attr
  const type = hdf5SampleType(datatype)
  const width = datatype.byteLength
  const little = datatype.byteOrder === 'little-endian' && width > 1
  const bytes = little ? data.slice() : data
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: number[] = []
  for (let i = 0; i < data.length; i += width) {
    if (little) bytes.subarray(i, i + width).reverse()
    const value = readRasterSample(bytes, view, i, type)
    if (!Number.isFinite(value)) throw invalidInput(`Non-finite MINC2 ${key}`)
    out.push(value)
  }
  return out
}

const order = (attrs: Attributes, rank: number) => {
  const names = text(attrs, 'dimorder')?.split(',') ?? []
  if (
    names.length !== rank ||
    new Set(names).size !== rank ||
    names.some((name) => !['xspace', 'yspace', 'zspace', 'time'].includes(name))
  )
    throw invalidInput('Invalid MINC2 dimorder')
  return names
}

export const mincGeometry = async (
  file: Hdf5File,
  shape: readonly number[],
  resourceId: string,
  options: AbortOptions,
) => {
  const attrs = await attributeMap(file, mincImage, ['dimorder', 'valid_range'], options)
  const names = order(attrs, shape.length)
  const spatial = []
  let time: ScientificAxisDescriptor | undefined
  for (const [index, name] of names.entries()) {
    const path = `${dimensions}/${name}`
    const axis = await attributeMap(
      file,
      path,
      ['length', 'start', 'step', 'spacing', 'units', 'direction_cosines'],
      options,
    )
    const length = shape[index]
    if (!length || vector(axis, 'length', 1)[0] !== length)
      throw invalidInput(`MINC2 ${name} length disagrees with the image`)
    if (text(axis, 'spacing') !== 'regular__')
      throw unsupportedOperation('MINC2 requires regularly spaced dimensions')
    const start = vector(axis, 'start', 1)[0] ?? 0
    const step = vector(axis, 'step', 1)[0] ?? 0
    if (!step) throw invalidInput('MINC2 dimension step cannot be zero')
    const unit = text(axis, 'units')
    if (name === 'time') {
      time = {
        id: 'time',
        kind: 'time',
        length,
        ...(unit ? { unit } : {}),
        coordinates: { type: 'linear', origin: start, step },
        calibration: { kind: 'embedded', resourceId, locator: path },
      }
      continue
    }
    if (unit !== 'mm') throw unsupportedOperation('MINC2 spatial dimensions require millimetres')
    const directionCosines = vector(axis, 'direction_cosines', 3)
    if (Math.abs(Math.hypot(...directionCosines) - 1) > 1e-4)
      throw invalidInput('MINC2 direction cosines must form unit vectors')
    spatial.push({ name, length, start, step, directionCosines })
  }
  const [a, b, c] = spatial
  if (!a || !b || !c || spatial.length !== 3)
    throw unsupportedOperation('MINC2 requires three spatial dimensions')
  // Each spatial dimension contributes a signed voxel step and a translation
  // along its own direction. Columns stay in the declared spatial storage order.
  const matrix: number[] = []
  for (let row = 0; row < 3; row++) {
    let origin = 0
    for (const field of spatial) {
      const cosine = field.directionCosines[row] ?? 0
      matrix.push(cosine * field.step)
      origin += cosine * field.start
    }
    matrix.push(origin)
  }
  matrix.push(0, 0, 0, 1)
  const { axes, affine } = rasGeometry(
    [a.length, b.length, c.length],
    matrix,
    resourceId,
    dimensions,
  )
  if (time) axes.splice(names.indexOf('time'), 0, time)
  return { axes, attrs, names, metadata: { path: mincImage, dimorder: names, spatial, affine } }
}

const scaleTable = async (
  file: Hdf5File,
  path: string,
  names: string[],
  axes: ScientificAxisDescriptor[],
  options: AbortOptions,
) => {
  const object = await file.get(path, options)
  if (object?.kind !== 'dataset') throw invalidInput(`Missing MINC2 scale table ${path}`)
  const { dataspace, datatype } = object.metadata
  if (datatype.kind !== 'float' || datatype.byteLength < 4 || dataspace.rank > names.length - 2)
    throw unsupportedOperation('MINC2 requires scalar or per-slice float scaling tables')
  if (dataspace.elementCount > 65536) throw limitExceeded('MINC2 scaling exceeds 65536 entries')
  const dims = order(await attributeMap(file, path, ['dimorder'], options), dataspace.rank)
  const strides = new Map<string, number>()
  let stride = 1
  for (let i = dims.length - 1; i >= 0; i--) {
    const axis = axes[names.indexOf(dims[i] ?? '')]
    if (!axis || axis.length !== dataspace.dimensions[i])
      throw invalidInput('Invalid MINC2 scale dimensions')
    strides.set(axis.id, stride)
    stride *= axis.length
  }
  const values = new Float64Array(dataspace.elementCount)
  const little = datatype.byteOrder === 'little-endian'
  const selection = { start: dataspace.dimensions.map(() => 0), shape: dataspace.dimensions }
  for await (const block of file.readDataset(path, selection, options)) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const columns = dataspace.dimensions[1] ?? 1
    let cursor = 0
    for (let y = 0; y < (block.shape[0] ?? 1); y++) {
      let dest = ((block.start[0] ?? 0) + y) * columns + (block.start[1] ?? 0)
      for (let x = 0; x < (block.shape[1] ?? 1); x++) {
        const n =
          datatype.byteLength === 4
            ? view.getFloat32(cursor, little)
            : view.getFloat64(cursor, little)
        if (!Number.isFinite(n)) throw invalidInput('Invalid MINC2 slice scale')
        values[dest++] = n
        cursor += datatype.byteLength
      }
    }
  }
  return { values, dims, strides }
}

export const mincScale = async (
  file: Hdf5File,
  geometry: Awaited<ReturnType<typeof mincGeometry>>,
  sampleType: RasterSampleType,
  options: AbortOptions,
) => {
  const { attrs, names, axes } = geometry
  const bits = rasterSampleBytes(sampleType) * 8
  if (bits > 32) throw unsupportedOperation('MINC2 supports integers up to 32 bits')
  const min = sampleType.startsWith('uint') ? 0 : -(2 ** (bits - 1))
  const max = min + 2 ** bits - 1
  const [low = min, high = max] = attrs.has('valid_range')
    ? vector(attrs, 'valid_range', 2)
    : [min, max]
  if (low < min || high > max || low >= high) throw invalidInput('Invalid MINC2 valid_range')
  const minimum = await scaleTable(file, `${mincImage}-min`, names, axes, options)
  const maximum = await scaleTable(file, `${mincImage}-max`, names, axes, options)
  if (minimum.dims.join() !== maximum.dims.join())
    throw invalidInput('Inconsistent MINC2 scale tables')
  const gains = maximum.values
  for (let i = 0; i < gains.length; i++) {
    const gain = ((gains[i] ?? 0) - (minimum.values[i] ?? 0)) / (high - low)
    if (!Number.isFinite(gain) || gain < 0) throw invalidInput('Invalid MINC2 slice range')
    gains[i] = gain
  }
  return {
    low,
    high,
    gains,
    minimum: minimum.values,
    strides: minimum.strides,
    dimorder: minimum.dims,
  }
}

export const scaledMincImage = (
  raw: Hdf5ScientificDataset,
  scale: Awaited<ReturnType<typeof mincScale>>,
): ScientificDataset => {
  const type = raw.descriptor.sampleType
  const width = rasterSampleBytes(type)
  const descriptor = normalizeScientificDatasetDescriptor({
    ...raw.descriptor,
    sampleType: 'float64',
  })
  const format = Object.freeze({ sampleType: 'float64' as const, channels: 1, planar: false })
  const stride = (id: string) => scale.strides.get(id) ?? 0
  const base = (fixed: readonly ScientificAxisIndex[]) =>
    fixed.reduce((n, axis) => n + stride(axis.axisId) * axis.index, 0)
  const convert = (
    data: Uint8Array,
    columns: number,
    rows: number,
    first: number,
    dx: number,
    dy: number,
  ) => {
    const output = new Uint8Array(columns * rows * 8)
    const src = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const dest = new DataView(output.buffer)
    let i = 0
    for (let y = 0; y < rows; y++) {
      let index = first + y * dy
      for (let x = 0; x < columns; x++, i++, index += dx) {
        const value = readRasterSample(data, src, i * width, type)
        const clipped = Math.min(scale.high, Math.max(scale.low, value))
        dest.setFloat64(
          i * 8,
          (scale.minimum[index] ?? 0) + (clipped - scale.low) * (scale.gains[index] ?? 0),
        )
      }
    }
    return output
  }
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const normalized = normalizeScientificPlaneReadRequest(descriptor, request)
      if (normalized.width * normalized.height > 33554432)
        throw limitExceeded('MINC2 scaled plane exceeds 256 MiB')
      const offset = base(normalized.fixedIndices)
      const dx = stride(normalized.displayAxes[0])
      const dy = stride(normalized.displayAxes[1])
      for await (const block of raw.readPlane(request)) {
        const first = offset + block.x * dx + block.y * dy
        yield {
          ...block,
          format,
          stride: block.width * 8,
          data: convert(block.data, block.width, block.height, first, dx, dy),
        }
      }
    },
    async *readSeries(request: Readonly<ScientificSeriesReadRequest>) {
      const normalized = normalizeScientificSeriesReadRequest(descriptor, request)
      if (normalized.length > 33554432) throw limitExceeded('MINC2 scaled series exceeds 256 MiB')
      const offset = base(normalized.fixedIndices)
      const dx = stride(normalized.axisId)
      for await (const block of raw.readSeries(request)) {
        yield {
          ...block,
          format,
          data: convert(block.data, block.length, 1, offset + block.start * dx, dx, 0),
        }
      }
    },
  })
}
