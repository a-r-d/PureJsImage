import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { rasGeometry, type VolumeShape } from './brain-volume.ts'

export const afniHeaderLimit = 4_194_304

type Attribute = { type: 'string'; value: string } | { type: 'integer' | 'float'; value: number[] }
type Attributes = Map<string, Attribute>

const parseAttributes = (bytes: Uint8Array) => {
  // AFNI counts bytes after the opening quote, including each terminating
  // tilde. A one-byte view lets us skip free-form multiline history strings.
  const text = new TextDecoder('latin1').decode(bytes)
  const definition = /type\s*=\s*([a-z]+)-attribute\s+name\s*=\s*(\S+)\s+count\s*=\s*(\d+)\s+/y
  const token = /\S+/y
  const whitespace = /\s*/y
  const decoder = new TextDecoder()
  const attrs: Attributes = new Map()
  let offset = 0
  const skip = () => {
    whitespace.lastIndex = offset
    whitespace.test(text)
    offset = whitespace.lastIndex
  }
  skip()
  while (offset < text.length) {
    if (attrs.size >= 4096) throw limitExceeded('AFNI HEAD exceeds 4096 attributes')
    definition.lastIndex = offset
    const match = definition.exec(text)
    const type = match?.[1]
    const name = match?.[2]
    const count = Number(match?.[3])
    if (!name || !Number.isSafeInteger(count) || count < 1)
      throw invalidInput('Invalid AFNI attribute declaration')
    if (attrs.has(name)) throw invalidInput(`Duplicate AFNI attribute ${name}`)
    offset = definition.lastIndex
    if (type === 'string') {
      if (text[offset] !== "'" || count > text.length - offset - 1 || text[offset + count] !== '~')
        throw invalidInput(`Invalid AFNI ${name} string length`)
      const value = decoder.decode(bytes.subarray(offset + 1, offset + count))
      attrs.set(name, { type, value })
      offset += count + 1
      if (offset < text.length && !/\s/u.test(text.charAt(offset)))
        throw invalidInput(`Invalid AFNI ${name} terminator`)
      skip()
      continue
    }
    if (type !== 'integer' && type !== 'float')
      throw unsupportedOperation('Unknown AFNI attribute type')
    if (count > 262_144) throw limitExceeded(`AFNI ${name} exceeds 262144 values`)
    const values: number[] = []
    const pattern =
      type === 'integer' ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/
    for (let i = 0; i < count; i++) {
      token.lastIndex = offset
      const word = token.exec(text)?.[0]
      const value = Number(word)
      if (
        !word ||
        !pattern.test(word) ||
        !Number.isFinite(value) ||
        (type === 'integer' && !Number.isSafeInteger(value))
      )
        throw invalidInput(`Invalid AFNI ${name} value`)
      values.push(value)
      offset = token.lastIndex
      skip()
    }
    attrs.set(name, { type, value: values })
  }
  return attrs
}

const stringField = (attrs: Attributes, name: string) => {
  const field = attrs.get(name)
  if (!field) return undefined
  if (field.type !== 'string') throw invalidInput(`Expected AFNI string ${name}`)
  return field.value
}
const numbers = (attrs: Attributes, name: string, type: 'integer' | 'float', count?: number) => {
  const field = attrs.get(name)
  if (field?.type !== type || (count !== undefined && field.value.length !== count))
    throw invalidInput(`Missing or invalid AFNI ${name}`)
  return field.value
}

const geometry = (attrs: Attributes, shape: VolumeShape, id: string) => {
  // AFNI DICOM coordinates point left, posterior and superior. Convert both
  // the directions and the translation into RAS before exposing the axes.
  let source = 'IJK_TO_DICOM_REAL'
  if (!attrs.has(source)) source = 'IJK_TO_DICOM'
  let matrix: number[]
  if (attrs.has(source)) matrix = numbers(attrs, source, 'float', 12).slice()
  else {
    source = 'ORIENT_SPECIFIC+DELTA+ORIGIN'
    const codes = numbers(attrs, 'ORIENT_SPECIFIC', 'integer', 3)
    const spacing = numbers(attrs, 'DELTA', 'float', 3)
    const origin = numbers(attrs, 'ORIGIN', 'float', 3)
    matrix = new Array<number>(12).fill(0)
    const signs = [1, -1, -1, 1, 1, -1]
    for (const [col, code] of codes.entries()) {
      const step = spacing[col] ?? 0
      if (!step || Math.sign(step) !== signs[code])
        throw invalidInput('Inconsistent AFNI orientation and spacing')
      const row = Math.floor(code / 2)
      matrix[4 * row + col] = step
      matrix[4 * row + 3] = origin[col] ?? 0
    }
  }
  for (let i = 0; i < 8; i++) matrix[i] = -(matrix[i] ?? 0) || 0
  matrix.push(0, 0, 0, 1)
  return { ...rasGeometry(shape, matrix, id, `afni:${source}`), source }
}

const timing = (attrs: Attributes, count: number) => {
  if (!attrs.has('TAXIS_NUMS')) return null
  const [points, slices, unitCode] = numbers(attrs, 'TAXIS_NUMS', 'integer')
  if (points !== count || slices === undefined || slices < 0 || unitCode === undefined)
    throw invalidInput('Invalid AFNI time dimensions')
  const [origin, step] = numbers(attrs, 'TAXIS_FLOATS', 'float')
  if (origin === undefined || step === undefined)
    throw invalidInput('Incomplete AFNI time coordinates')
  const unit =
    unitCode === 77001 ? 'ms' : unitCode === 77002 ? 's' : unitCode === 77003 ? 'Hz' : null
  const sliceOffsets = slices ? numbers(attrs, 'TAXIS_OFFSETS', 'float', slices) : []
  return { origin, step, unitCode, unit, sliceOffsets }
}

const sampleTypes = new Map<number, RasterSampleType>([
  [0, 'uint8'],
  [1, 'int16'],
  [3, 'float32'],
])

export const parseAfniHead = (bytes: Uint8Array, id: string) => {
  const attrs = parseAttributes(bytes)
  const [rank, count] = numbers(attrs, 'DATASET_RANK', 'integer')
  if (rank !== 3) throw unsupportedOperation('AFNI requires three spatial axes')
  if (!count || count < 0) throw invalidInput('Invalid AFNI sub-brick count')
  if (count > 4096) throw limitExceeded('AFNI exceeds 4096 sub-bricks')
  const [x = 0, y = 0, z = 0] = numbers(attrs, 'DATASET_DIMENSIONS', 'integer')
  const shape: VolumeShape = [x, y, z]
  if (shape.some((n) => n < 1)) throw invalidInput('Invalid AFNI dimensions')
  const voxels = x * y * z
  const { axes, planePairs, affine, source } = geometry(attrs, shape, id)
  const time = timing(attrs, count)
  const types = attrs.has('BRICK_TYPES')
    ? numbers(attrs, 'BRICK_TYPES', 'integer', count)
    : new Array<number>(count).fill(1)
  const factors = attrs.has('BRICK_FLOAT_FACS')
    ? numbers(attrs, 'BRICK_FLOAT_FACS', 'float', count)
    : []
  const labels = stringField(attrs, 'BRICK_LABS')?.split('~', count + 1)
  if (labels && labels.length !== count) throw invalidInput('Wrong AFNI BRICK_LABS count')
  const byteOrder = stringField(attrs, 'BYTEORDER_STRING')
  if (byteOrder !== 'LSB_FIRST' && byteOrder !== 'MSB_FIRST')
    throw unsupportedOperation('AFNI requires an explicit LSB_FIRST or MSB_FIRST byte order')
  let payloadBytes = 0
  const bricks = types.map((type, index) => {
    const sampleType = sampleTypes.get(type)
    if (!sampleType) throw unsupportedOperation(`Unsupported AFNI sub-brick type ${type}`)
    const factor = factors[index] ?? 0
    if (factor < 0) throw unsupportedOperation('Negative AFNI scaling factors are reserved')
    const offset = payloadBytes
    payloadBytes += voxels * rasterSampleBytes(sampleType)
    if (!Number.isSafeInteger(payloadBytes))
      throw limitExceeded('AFNI data size exceeds safe integers')
    return {
      index,
      label: labels?.[index] || `#${index}`,
      offset,
      type,
      sampleType,
      factor,
      coordinate: time ? time.origin + index * time.step : null,
    }
  })
  return {
    axes,
    planePairs,
    bricks,
    payloadBytes,
    little: byteOrder === 'LSB_FIRST',
    metadata: {
      shape,
      affine,
      affineSource: source,
      byteOrder,
      templateSpace: stringField(attrs, 'TEMPLATE_SPACE') ?? null,
      time,
    },
  }
}
