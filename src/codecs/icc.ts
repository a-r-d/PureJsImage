import type { DecodeRequest, DecoderCapabilities, ImageDecoder } from '../codec.ts'
import type {
  PixelChromaticities,
  PixelColorPrimaries,
  PixelColorSemantics,
  PixelTransferFunction,
} from '../color.ts'
import { invalidInput, truncatedInput, unsupportedOperation } from '../errors.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import { MAX_ICC_PROFILE_BYTES } from './icc-limits.ts'

export { MAX_ICC_PROFILE_BYTES } from './icc-limits.ts'

const ICC_HEADER_BYTES = 128
const SRGB_ENCODE_STEPS = 4095

interface IccTag {
  readonly offset: number
  readonly size: number
}

interface RgbMatrixIccTransform {
  readonly kind: 'rgb'
  readonly method: 'matrix'
  readonly redToRed: Float32Array
  readonly redToGreen: Float32Array
  readonly redToBlue: Float32Array
  readonly greenToRed: Float32Array
  readonly greenToGreen: Float32Array
  readonly greenToBlue: Float32Array
  readonly blueToRed: Float32Array
  readonly blueToGreen: Float32Array
  readonly blueToBlue: Float32Array
  readonly encode: Uint8Array
}

interface RgbLutIccTransform {
  readonly kind: 'rgb'
  readonly method: 'lut'
  readonly inputCurves: readonly Float32Array[]
  readonly gridPoints: readonly number[]
  readonly clut: Uint16Array
  readonly middleCurves: readonly Float32Array[]
  readonly matrix: Float64Array
  readonly outputCurves: readonly Float32Array[]
  readonly pcs: 'Lab ' | 'XYZ '
  readonly encode: Uint8Array
  readonly labMaximum?: number
}

export type RgbIccTransform = RgbLutIccTransform | RgbMatrixIccTransform

interface CmykInputAxis {
  readonly low: Uint8Array
  readonly fraction: Float32Array
}

export interface CmykIccTransform {
  readonly kind: 'cmyk'
  readonly gridPoints: number
  readonly cyan: CmykInputAxis
  readonly magenta: CmykInputAxis
  readonly yellow: CmykInputAxis
  readonly black: CmykInputAxis
  readonly clut: Uint16Array
  readonly outputTables: Uint16Array
  readonly outputEntries: number
  readonly pcs: 'Lab ' | 'XYZ '
  readonly encode: Uint8Array
}

export type JpegIccTransform = CmykIccTransform | RgbIccTransform

const byte = (data: Uint8Array, offset: number): number => data[offset] ?? 0

const uint16 = (data: Uint8Array, offset: number): number => {
  if (offset < 0 || offset + 2 > data.byteLength) throw truncatedInput('ICC value is truncated')
  return byte(data, offset) * 256 + byte(data, offset + 1)
}

const uint32 = (data: Uint8Array, offset: number): number => {
  if (offset < 0 || offset + 4 > data.byteLength) throw truncatedInput('ICC value is truncated')
  return (
    byte(data, offset) * 16_777_216 +
    byte(data, offset + 1) * 65_536 +
    byte(data, offset + 2) * 256 +
    byte(data, offset + 3)
  )
}

const fixed = (data: Uint8Array, offset: number): number => {
  const unsigned = uint32(data, offset)
  return (unsigned >= 2_147_483_648 ? unsigned - 4_294_967_296 : unsigned) / 65_536
}

const signature = (data: Uint8Array, offset: number): string =>
  String.fromCharCode(
    byte(data, offset),
    byte(data, offset + 1),
    byte(data, offset + 2),
    byte(data, offset + 3),
  )

const tags = (profile: Uint8Array, profileBytes: number): ReadonlyMap<string, IccTag> => {
  const count = uint32(profile, ICC_HEADER_BYTES)
  if (count > 4_096 || ICC_HEADER_BYTES + 4 + count * 12 > profileBytes) {
    throw invalidInput('ICC tag table is invalid')
  }
  const output = new Map<string, IccTag>()
  for (let index = 0; index < count; index += 1) {
    const entry = ICC_HEADER_BYTES + 4 + index * 12
    const name = signature(profile, entry)
    const offset = uint32(profile, entry + 4)
    const size = uint32(profile, entry + 8)
    if (size < 8 || offset < ICC_HEADER_BYTES || offset + size > profileBytes) {
      throw invalidInput(`ICC tag ${name} has an invalid extent`)
    }
    output.set(name, { offset, size })
  }
  return output
}

const validatedProfile = (
  profile: Uint8Array,
): { readonly profileBytes: number; readonly allTags: ReadonlyMap<string, IccTag> } => {
  if (profile.byteLength < ICC_HEADER_BYTES + 4) throw truncatedInput('ICC profile is truncated')
  const profileBytes = uint32(profile, 0)
  if (
    profileBytes < ICC_HEADER_BYTES + 4 ||
    profileBytes > profile.byteLength ||
    profile.byteLength > MAX_ICC_PROFILE_BYTES ||
    profileBytes > MAX_ICC_PROFILE_BYTES ||
    signature(profile, 36) !== 'acsp'
  ) {
    throw invalidInput('ICC profile header is invalid')
  }
  return { profileBytes, allTags: tags(profile, profileBytes) }
}

const utf16BigEndian = (data: Uint8Array): string => {
  if (data.byteLength % 2 !== 0) throw invalidInput('ICC localized description is malformed')
  const characters: string[] = []
  for (let offset = 0; offset < data.byteLength; offset += 2) {
    const code = uint16(data, offset)
    if (code !== 0) characters.push(String.fromCharCode(code))
  }
  return characters.join('').trim()
}

const profileDescription = (
  profile: Uint8Array,
  allTags: ReadonlyMap<string, IccTag>,
): string | undefined => {
  const tag = allTags.get('desc')
  if (!tag) return undefined
  const type = signature(profile, tag.offset)
  if (type === 'desc') {
    if (tag.size < 12) throw invalidInput('ICC profile description is truncated')
    const length = uint32(profile, tag.offset + 8)
    if (length < 1 || 12 + length > tag.size) {
      throw invalidInput('ICC profile description has an invalid extent')
    }
    if (profile[tag.offset + 12 + length - 1] !== 0) {
      throw invalidInput('ICC profile description is not null terminated')
    }
    const bytes = profile.subarray(tag.offset + 12, tag.offset + 12 + length - 1)
    return new TextDecoder('latin1').decode(bytes).trim() || undefined
  }
  if (type === 'mluc') {
    if (tag.size < 16) throw invalidInput('ICC localized description is truncated')
    const count = uint32(profile, tag.offset + 8)
    const recordBytes = uint32(profile, tag.offset + 12)
    if (count > 4096 || recordBytes !== 12 || 16 + count * recordBytes > tag.size) {
      throw invalidInput('ICC localized description table is invalid')
    }
    for (let index = 0; index < count; index += 1) {
      const record = tag.offset + 16 + index * recordBytes
      const length = uint32(profile, record + 4)
      const relativeOffset = uint32(profile, record + 8)
      if (
        length % 2 !== 0 ||
        relativeOffset < 16 + count * recordBytes ||
        relativeOffset + length > tag.size
      ) {
        throw invalidInput('ICC localized description has an invalid extent')
      }
      const value = utf16BigEndian(
        profile.subarray(tag.offset + relativeOffset, tag.offset + relativeOffset + length),
      )
      if (value) return value
    }
    return undefined
  }
  return undefined
}

export const inspectIccProfile = (profile: Uint8Array): { readonly description?: string } => {
  const { allTags } = validatedProfile(profile)
  const description = profileDescription(profile, allTags)
  return description === undefined ? {} : { description }
}

const requiredTag = (allTags: ReadonlyMap<string, IccTag>, name: string): IccTag => {
  const tag = allTags.get(name)
  if (!tag) throw invalidInput(`ICC profile is missing ${name}`)
  return tag
}

const xyzTag = (profile: Uint8Array, tag: IccTag): readonly [number, number, number] => {
  if (tag.size < 20 || signature(profile, tag.offset) !== 'XYZ ') {
    throw invalidInput('ICC colorant tag is not XYZ data')
  }
  return [
    fixed(profile, tag.offset + 8),
    fixed(profile, tag.offset + 12),
    fixed(profile, tag.offset + 16),
  ]
}

const curveValue = (profile: Uint8Array, tag: IccTag, input: number): number => {
  const type = signature(profile, tag.offset)
  if (type === 'curv') {
    const count = uint32(profile, tag.offset + 8)
    if (count === 0) return input
    if (count === 1) {
      if (tag.size < 14) throw truncatedInput('ICC gamma curve is truncated')
      return input ** (uint16(profile, tag.offset + 12) / 256)
    }
    if (count > 65_536 || 12 + count * 2 > tag.size) {
      throw invalidInput('ICC sampled curve is invalid')
    }
    const position = input * (count - 1)
    const low = Math.floor(position)
    const high = Math.min(count - 1, low + 1)
    const fraction = position - low
    const first = uint16(profile, tag.offset + 12 + low * 2)
    const second = uint16(profile, tag.offset + 12 + high * 2)
    return (first + (second - first) * fraction) / 65_535
  }
  if (type !== 'para' || tag.size < 16) {
    throw invalidInput(`ICC tone curve type ${type} is unsupported`)
  }
  const functionType = uint16(profile, tag.offset + 8)
  const parameterCount = [1, 3, 4, 5, 7][functionType]
  if (parameterCount === undefined || 12 + parameterCount * 4 > tag.size) {
    throw invalidInput(`ICC parametric curve ${functionType} is unsupported`)
  }
  const parameter = (index: number): number => fixed(profile, tag.offset + 12 + index * 4)
  const g = parameter(0)
  if (functionType === 0) return input ** g
  const a = parameter(1)
  const b = parameter(2)
  const threshold = functionType < 3 ? -b / a : parameter(4)
  if (input >= threshold) {
    const powered = (a * input + b) ** g
    if (functionType === 2) return powered + parameter(3)
    if (functionType === 4) return powered + parameter(5)
    return powered
  }
  if (functionType < 2) return 0
  if (functionType === 2) return parameter(3)
  const c = parameter(3)
  return c * input + (functionType === 4 ? parameter(6) : 0)
}

const curveLut = (profile: Uint8Array, tag: IccTag, entries = 256): Float32Array =>
  Float32Array.from({ length: entries }, (_, value) =>
    curveValue(profile, tag, value / (entries - 1)),
  )

const curveAt = (
  profile: Uint8Array,
  offset: number,
  end: number,
): { readonly tag: IccTag; readonly next: number } => {
  if (offset < 0 || offset + 12 > end) throw truncatedInput('ICC curve set is truncated')
  const type = signature(profile, offset)
  let size: number
  if (type === 'curv') {
    const count = uint32(profile, offset + 8)
    if (count > 65_536) throw invalidInput('ICC sampled curve is invalid')
    size = 12 + count * 2
  } else if (type === 'para') {
    const functionType = uint16(profile, offset + 8)
    const parameterCount = [1, 3, 4, 5, 7][functionType]
    if (parameterCount === undefined) {
      throw invalidInput(`ICC parametric curve ${functionType} is unsupported`)
    }
    size = 12 + parameterCount * 4
  } else {
    throw invalidInput(`ICC tone curve type ${type} is unsupported`)
  }
  if (offset + size > end) throw truncatedInput('ICC curve set is truncated')
  return { tag: { offset, size }, next: offset + ((size + 3) & ~3) }
}

const curveSet = (
  profile: Uint8Array,
  tag: IccTag,
  relativeOffset: number,
  channels: number,
  entries: number,
): readonly Float32Array[] => {
  if (relativeOffset === 0) {
    const identity = Float32Array.from({ length: entries }, (_, index) => index / (entries - 1))
    return Array.from({ length: channels }, () => identity)
  }
  if (relativeOffset < 32 || relativeOffset >= tag.size) {
    throw invalidInput('ICC mAB curve offset is invalid')
  }
  const end = tag.offset + tag.size
  let offset = tag.offset + relativeOffset
  const output: Float32Array[] = []
  for (let channel = 0; channel < channels; channel += 1) {
    const curve = curveAt(profile, offset, end)
    output.push(
      Float32Array.from({ length: entries }, (_, index) =>
        curveValue(profile, curve.tag, index / (entries - 1)),
      ),
    )
    offset = curve.next
  }
  return output
}

let cachedSrgbEncodeLut: Uint8Array | undefined

const srgbEncodeLut = (): Uint8Array => {
  if (cachedSrgbEncodeLut) return cachedSrgbEncodeLut
  cachedSrgbEncodeLut = Uint8Array.from({ length: SRGB_ENCODE_STEPS + 1 }, (_, index) => {
    const linear = index / SRGB_ENCODE_STEPS
    const encoded = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055
    return Math.round(encoded * 255)
  })
  return cachedSrgbEncodeLut
}

const multiply3x3 = (left: Float64Array, right: Float64Array): Float64Array => {
  const output = new Float64Array(9)
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      output[row * 3 + column] =
        (left[row * 3] ?? 0) * (right[column] ?? 0) +
        (left[row * 3 + 1] ?? 0) * (right[3 + column] ?? 0) +
        (left[row * 3 + 2] ?? 0) * (right[6 + column] ?? 0)
    }
  }
  return output
}

const multiplyMatrixVector = (
  matrix: Float64Array,
  vector: readonly [number, number, number],
): readonly [number, number, number] => [
  (matrix[0] ?? 0) * vector[0] + (matrix[1] ?? 0) * vector[1] + (matrix[2] ?? 0) * vector[2],
  (matrix[3] ?? 0) * vector[0] + (matrix[4] ?? 0) * vector[1] + (matrix[5] ?? 0) * vector[2],
  (matrix[6] ?? 0) * vector[0] + (matrix[7] ?? 0) * vector[1] + (matrix[8] ?? 0) * vector[2],
]

const inverse3x3 = (matrix: Float64Array): Float64Array => {
  const a = matrix[0] ?? 0
  const b = matrix[1] ?? 0
  const c = matrix[2] ?? 0
  const d = matrix[3] ?? 0
  const e = matrix[4] ?? 0
  const f = matrix[5] ?? 0
  const g = matrix[6] ?? 0
  const h = matrix[7] ?? 0
  const i = matrix[8] ?? 0
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) {
    throw invalidInput('RGB chromaticities do not form an invertible color space')
  }
  const scale = 1 / determinant
  return Float64Array.of(
    (e * i - f * h) * scale,
    (c * h - b * i) * scale,
    (b * f - c * e) * scale,
    (f * g - d * i) * scale,
    (a * i - c * g) * scale,
    (c * d - a * f) * scale,
    (d * h - e * g) * scale,
    (b * g - a * h) * scale,
    (a * e - b * d) * scale,
  )
}

const xyzToSrgb = Float64Array.of(
  3.2404542,
  -1.5371385,
  -0.4985314,
  -0.969266,
  1.8760108,
  0.041556,
  0.0556434,
  -0.2040259,
  1.0572252,
)

const transformFromMatrixAndCurves = (
  matrix: Float64Array,
  redCurve: Float32Array,
  greenCurve: Float32Array,
  blueCurve: Float32Array,
): RgbIccTransform => {
  const contribution = (curve: Float32Array, scale: number): Float32Array =>
    Float32Array.from(curve, (value) => value * scale)
  return {
    kind: 'rgb',
    method: 'matrix',
    redToRed: contribution(redCurve, matrix[0] ?? 0),
    redToGreen: contribution(redCurve, matrix[3] ?? 0),
    redToBlue: contribution(redCurve, matrix[6] ?? 0),
    greenToRed: contribution(greenCurve, matrix[1] ?? 0),
    greenToGreen: contribution(greenCurve, matrix[4] ?? 0),
    greenToBlue: contribution(greenCurve, matrix[7] ?? 0),
    blueToRed: contribution(blueCurve, matrix[2] ?? 0),
    blueToGreen: contribution(blueCurve, matrix[5] ?? 0),
    blueToBlue: contribution(blueCurve, matrix[8] ?? 0),
    encode: srgbEncodeLut(),
  }
}

const mabMatrix = (profile: Uint8Array, tag: IccTag, relativeOffset: number): Float64Array => {
  if (relativeOffset === 0) {
    return Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0)
  }
  if (relativeOffset < 32 || relativeOffset + 48 > tag.size) {
    throw invalidInput('ICC mAB matrix offset is invalid')
  }
  const offset = tag.offset + relativeOffset
  return Float64Array.from({ length: 12 }, (_, index) => fixed(profile, offset + index * 4))
}

const rgbLutTransform = (
  profile: Uint8Array,
  tag: IccTag,
  pcs: 'Lab ' | 'XYZ ',
  inputEntries = 256,
): RgbIccTransform => {
  const type = signature(profile, tag.offset)
  if (type === 'mft1' || type === 'mft2')
    return rgbLegacyLutTransform(profile, tag, pcs, inputEntries, type === 'mft1' ? 1 : 2)
  if (tag.size < 32 || signature(profile, tag.offset) !== 'mAB ') {
    throw unsupportedOperation('RGB ICC A2B0 must use a supported mAB transform')
  }
  const inputChannels = byte(profile, tag.offset + 8)
  const outputChannels = byte(profile, tag.offset + 9)
  if (inputChannels !== 3 || outputChannels !== 3) {
    throw unsupportedOperation('RGB ICC mAB transforms must use three input and output channels')
  }
  const outputCurveOffset = uint32(profile, tag.offset + 12)
  const matrixOffset = uint32(profile, tag.offset + 16)
  const middleCurveOffset = uint32(profile, tag.offset + 20)
  const clutOffset = uint32(profile, tag.offset + 24)
  const inputCurveOffset = uint32(profile, tag.offset + 28)
  if (clutOffset < 32 || clutOffset + 20 > tag.size) {
    throw invalidInput('ICC mAB CLUT offset is invalid')
  }
  const clutHeader = tag.offset + clutOffset
  const gridPoints = [
    byte(profile, clutHeader),
    byte(profile, clutHeader + 1),
    byte(profile, clutHeader + 2),
  ]
  if (gridPoints.some((value) => value < 2 || value > 33)) {
    throw unsupportedOperation('RGB ICC mAB CLUT grid dimensions are unsupported')
  }
  const precision = byte(profile, clutHeader + 16)
  if (precision !== 1 && precision !== 2) {
    throw invalidInput('ICC mAB CLUT precision must be one or two bytes')
  }
  const clutValues = (gridPoints[0] ?? 0) * (gridPoints[1] ?? 0) * (gridPoints[2] ?? 0) * 3
  const clutBytes = clutValues * precision
  if (clutOffset + 20 + clutBytes > tag.size) throw truncatedInput('ICC mAB CLUT is truncated')
  const clut = new Uint16Array(clutValues)
  const clutData = clutHeader + 20
  for (let index = 0; index < clutValues; index += 1) {
    clut[index] =
      precision === 1
        ? byte(profile, clutData + index) * 257
        : uint16(profile, clutData + index * 2)
  }
  return {
    kind: 'rgb',
    method: 'lut',
    inputCurves: curveSet(profile, tag, inputCurveOffset, 3, inputEntries),
    gridPoints,
    clut,
    middleCurves: curveSet(profile, tag, middleCurveOffset, 3, SRGB_ENCODE_STEPS + 1),
    matrix: mabMatrix(profile, tag, matrixOffset),
    outputCurves: curveSet(profile, tag, outputCurveOffset, 3, SRGB_ENCODE_STEPS + 1),
    pcs,
    encode: srgbEncodeLut(),
  }
}

/** RGB lut8/lut16 matrices apply only to XYZ input, so RGB uses the table stages. */
const rgbLegacyLutTransform = (
  profile: Uint8Array,
  tag: IccTag,
  pcs: 'Lab ' | 'XYZ ',
  samples: number,
  bytes: 1 | 2,
): RgbLutIccTransform => {
  const header = bytes === 1 ? 48 : 52
  if (tag.size < header) throw truncatedInput('RGB ICC LUT header is truncated')
  const grid = byte(profile, tag.offset + 10)
  if (
    byte(profile, tag.offset + 8) !== 3 ||
    byte(profile, tag.offset + 9) !== 3 ||
    grid < 2 ||
    grid > 33
  )
    throw unsupportedOperation('RGB ICC LUT requires three channels and a grid from 2 to 33')
  const inputEntries = bytes === 1 ? 256 : uint16(profile, tag.offset + 48)
  const outputEntries = bytes === 1 ? 256 : uint16(profile, tag.offset + 50)
  if (inputEntries < 2 || outputEntries < 2)
    throw invalidInput('RGB ICC LUT tables need at least two entries')
  const inputOffset = tag.offset + header
  const clutOffset = inputOffset + 3 * inputEntries * bytes
  const values = grid ** 3 * 3
  const outputOffset = clutOffset + values * bytes
  if (outputOffset + 3 * outputEntries * bytes > tag.offset + tag.size)
    throw truncatedInput('RGB ICC LUT tables are truncated')
  const value = (offset: number): number =>
    bytes === 1 ? byte(profile, offset) * 257 : uint16(profile, offset)
  const tables = (offset: number, entries: number, count: number): readonly Float32Array[] =>
    Array.from({ length: 3 }, (_, channel) =>
      Float32Array.from({ length: count }, (_, index) => {
        const position = (index / (count - 1)) * (entries - 1)
        const low = Math.floor(position)
        const a = value(offset + (channel * entries + low) * bytes)
        const b = value(offset + (channel * entries + Math.min(entries - 1, low + 1)) * bytes)
        return (a + (b - a) * (position - low)) / 65535
      }),
    )
  const identity = Float32Array.from(
    { length: SRGB_ENCODE_STEPS + 1 },
    (_, index) => index / SRGB_ENCODE_STEPS,
  )
  return {
    kind: 'rgb',
    method: 'lut',
    inputCurves: tables(inputOffset, inputEntries, samples),
    gridPoints: [grid, grid, grid],
    clut: Uint16Array.from({ length: values }, (_, index) => value(clutOffset + index * bytes)),
    middleCurves: [identity, identity, identity],
    matrix: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0),
    outputCurves: tables(outputOffset, outputEntries, SRGB_ENCODE_STEPS + 1),
    pcs,
    encode: srgbEncodeLut(),
    labMaximum: bytes === 1 ? 65535 : 65280,
  }
}

/** Bradford adaptation from the D50 profile connection space to D65. */
const d50ToD65 = Float64Array.of(
  0.9555766,
  -0.0230393,
  0.0631636,
  -0.0282895,
  1.0099416,
  0.0210077,
  0.0122982,
  -0.020483,
  1.3299098,
)

const rgbTransform = (
  profile: Uint8Array,
  allTags: ReadonlyMap<string, IccTag>,
  pcs: 'Lab ' | 'XYZ ',
  inputEntries = 256,
): RgbIccTransform => {
  const matrixAndCurves =
    allTags.has('rXYZ') &&
    allTags.has('gXYZ') &&
    allTags.has('bXYZ') &&
    allTags.has('rTRC') &&
    allTags.has('gTRC') &&
    allTags.has('bTRC')
  if (!matrixAndCurves) {
    return rgbLutTransform(profile, requiredTag(allTags, 'A2B0'), pcs, inputEntries)
  }
  const red = xyzTag(profile, requiredTag(allTags, 'rXYZ'))
  const green = xyzTag(profile, requiredTag(allTags, 'gXYZ'))
  const blue = xyzTag(profile, requiredTag(allTags, 'bXYZ'))
  const colorants = Float64Array.of(
    red[0],
    green[0],
    blue[0],
    red[1],
    green[1],
    blue[1],
    red[2],
    green[2],
    blue[2],
  )
  const matrix = multiply3x3(xyzToSrgb, multiply3x3(d50ToD65, colorants))
  const redCurve = curveLut(profile, requiredTag(allTags, 'rTRC'), inputEntries)
  const greenCurve = curveLut(profile, requiredTag(allTags, 'gTRC'), inputEntries)
  const blueCurve = curveLut(profile, requiredTag(allTags, 'bTRC'), inputEntries)
  return transformFromMatrixAndCurves(matrix, redCurve, greenCurve, blueCurve)
}

/**
 * Half an 8-bit step, compared after sRGB encoding so near-black differences count as displayed:
 * a structured description within this error renders the same.
 */
const STRUCTURED_TOLERANCE = 0.5 / 255

const standardPrimaries: readonly (readonly [PixelColorPrimaries, readonly number[]])[] = [
  ['srgb', [0.64, 0.33, 0.3, 0.6, 0.15, 0.06]],
  ['display-p3', [0.68, 0.32, 0.265, 0.69, 0.15, 0.06]],
  ['rec2020', [0.708, 0.292, 0.17, 0.797, 0.131, 0.046]],
]

const structuredTransfer = (
  profile: Uint8Array,
  curves: readonly IccTag[],
): PixelTransferFunction | undefined => {
  const [first] = curves
  if (!first) return undefined
  const values: number[] = []
  for (let index = 0; index <= 64; index += 1) {
    const value = curveValue(profile, first, index / 64)
    for (const curve of curves)
      if (
        Math.abs(linearToSrgb(curveValue(profile, curve, index / 64)) - linearToSrgb(value)) >
        STRUCTURED_TOLERANCE
      )
        return undefined
    values.push(value)
  }
  const gamma = Math.log(values[32] ?? 0) / Math.log(0.5)
  const candidates: readonly (readonly [PixelTransferFunction, (input: number) => number])[] = [
    [
      { kind: 'srgb' },
      (input) => (input <= 0.04045 ? input / 12.92 : ((input + 0.055) / 1.055) ** 2.4),
    ],
    [
      { kind: 'bt709' },
      (input) => (input < 0.081 ? input / 4.5 : ((input + 0.099) / 1.099) ** (1 / 0.45)),
    ],
    [{ kind: 'linear' }, (input) => input],
    [{ kind: 'gamma', exponent: gamma }, (input) => input ** gamma],
  ]
  return candidates.find(
    ([transfer, decode]) =>
      (transfer.kind !== 'gamma' || (gamma >= 1 && gamma <= 8_192)) &&
      values.every(
        (value, index) =>
          Math.abs(linearToSrgb(value) - linearToSrgb(decode(index / 64))) <= STRUCTURED_TOLERANCE,
      ),
  )?.[0]
}

/**
 * The structured color equal to a matrix/TRC RGB or GRAY profile, when one exists. Profiles with
 * LUT tags, unequal channel curves or curves other than sRGB, BT.709, linear or a pure gamma
 * return undefined. Colorants are adapted to D65 as the profile transforms above do.
 */
export const structuredIccColor = (
  profile: Uint8Array,
):
  | Pick<PixelColorSemantics, 'family' | 'primaries' | 'transfer' | 'chromaticities'>
  | undefined => {
  try {
    const { allTags } = validatedProfile(profile)
    const space = signature(profile, 16)
    const names = space === 'GRAY' ? ['kTRC'] : space === 'RGB ' ? ['rTRC', 'gTRC', 'bTRC'] : []
    const curves = names.flatMap((name) => allTags.get(name) ?? [])
    if (
      curves.length === 0 ||
      curves.length !== names.length ||
      signature(profile, 20) !== 'XYZ ' ||
      ['A2B0', 'A2B1', 'A2B2'].some((name) => allTags.has(name))
    )
      return undefined
    const transfer = structuredTransfer(profile, curves)
    if (!transfer) return undefined
    if (space === 'GRAY') return { family: 'gray', primaries: 'srgb', transfer }
    let whiteX = 0
    let whiteY = 0
    let whiteZ = 0
    const points = ['rXYZ', 'gXYZ', 'bXYZ'].map((name) => {
      const [x, y, z] = multiplyMatrixVector(d50ToD65, xyzTag(profile, requiredTag(allTags, name)))
      whiteX += x
      whiteY += y
      whiteZ += z
      return { x: x / (x + y + z), y: y / (x + y + z) }
    })
    const [red, green, blue] = points
    const whiteSum = whiteX + whiteY + whiteZ
    // Colorants must add up to the D50 connection-space white, which adapts to D65.
    if (
      !red ||
      !green ||
      !blue ||
      Math.abs(whiteX / whiteSum - 0.3127) > 0.002 ||
      Math.abs(whiteY / whiteSum - 0.329) > 0.002
    )
      return undefined
    const coordinates = [red.x, red.y, green.x, green.y, blue.x, blue.y]
    const standard = standardPrimaries.find(([, expected]) =>
      expected.every((value, index) => Math.abs(value - (coordinates[index] ?? 0)) <= 0.002),
    )
    // Structured color matrices need real primaries. ProPhoto RGB's green, for example, lies
    // outside the spectral locus, so only an exact copy of the profile describes it.
    if (!standard && points.some((point) => point.x < 0 || point.y <= 0 || point.x + point.y > 1))
      return undefined
    return standard
      ? { family: 'rgb', primaries: standard[0], transfer }
      : {
          family: 'rgb',
          primaries: 'unspecified',
          transfer,
          chromaticities: { whitePoint: { x: 0.3127, y: 0.329 }, primaries: [red, green, blue] },
        }
  } catch {
    return undefined
  }
}

export interface RgbChromaticities {
  readonly whiteX: number
  readonly whiteY: number
  readonly redX: number
  readonly redY: number
  readonly greenX: number
  readonly greenY: number
  readonly blueX: number
  readonly blueY: number
}

const chromaticityXyz = (x: number, y: number): readonly [number, number, number] => {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y <= 0 || x + y > 1) {
    throw invalidInput('PNG cHRM contains an invalid chromaticity')
  }
  return [x / y, 1, (1 - x - y) / y]
}

const chromaticityMatrix = (chromaticities: RgbChromaticities): Float64Array => {
  const red = chromaticityXyz(chromaticities.redX, chromaticities.redY)
  const green = chromaticityXyz(chromaticities.greenX, chromaticities.greenY)
  const blue = chromaticityXyz(chromaticities.blueX, chromaticities.blueY)
  const white = chromaticityXyz(chromaticities.whiteX, chromaticities.whiteY)
  const primaries = Float64Array.of(
    red[0],
    green[0],
    blue[0],
    red[1],
    green[1],
    blue[1],
    red[2],
    green[2],
    blue[2],
  )
  const scales = multiplyMatrixVector(inverse3x3(primaries), white)
  if (scales.some((scale) => !Number.isFinite(scale) || scale <= 0)) {
    throw invalidInput('PNG cHRM primaries do not contain the declared white point')
  }
  const sourceToXyz = Float64Array.of(
    red[0] * scales[0],
    green[0] * scales[1],
    blue[0] * scales[2],
    red[1] * scales[0],
    green[1] * scales[1],
    blue[1] * scales[2],
    red[2] * scales[0],
    green[2] * scales[1],
    blue[2] * scales[2],
  )
  const bradford = Float64Array.of(
    0.8951,
    0.2664,
    -0.1614,
    -0.7502,
    1.7135,
    0.0367,
    0.0389,
    -0.0685,
    1.0296,
  )
  const inverseBradford = Float64Array.of(
    0.9869929,
    -0.1470543,
    0.1599627,
    0.4323053,
    0.5183603,
    0.0492912,
    -0.0085287,
    0.0400428,
    0.9684867,
  )
  const sourceCone = multiplyMatrixVector(bradford, white)
  const destinationCone = multiplyMatrixVector(bradford, [0.95047, 1, 1.08883])
  if (sourceCone.some((value) => !Number.isFinite(value) || Math.abs(value) < 1e-12)) {
    throw invalidInput('PNG cHRM white point cannot be chromatically adapted')
  }
  const adaptation = multiply3x3(
    inverseBradford,
    multiply3x3(
      Float64Array.of(
        destinationCone[0] / sourceCone[0],
        0,
        0,
        0,
        destinationCone[1] / sourceCone[1],
        0,
        0,
        0,
        destinationCone[2] / sourceCone[2],
      ),
      bradford,
    ),
  )
  return multiply3x3(xyzToSrgb, multiply3x3(adaptation, sourceToXyz))
}

export const createPngColorTransform = (
  gamma: number,
  chromaticities?: RgbChromaticities,
  entries = 256,
): RgbIccTransform => {
  if (!Number.isFinite(gamma) || gamma <= 0) throw invalidInput('PNG gAMA value must be positive')
  const curve = Float32Array.from(
    { length: entries },
    (_, value) => (value / (entries - 1)) ** (1 / gamma),
  )
  const matrix = chromaticities
    ? chromaticityMatrix(chromaticities)
    : Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1)
  return transformFromMatrixAndCurves(matrix, curve, curve, curve)
}

/** 16-bit gray gamma samples to 16-bit sRGB samples. */
export const createPngGrayTransform16 = (gamma: number): Uint16Array => {
  if (!Number.isFinite(gamma) || gamma <= 0) throw invalidInput('PNG gAMA value must be positive')
  return Uint16Array.from({ length: 65_536 }, (_, value) =>
    Math.round(linearToSrgb((value / 65_535) ** (1 / gamma)) * 65_535),
  )
}

export const createPngGrayTransform = (gamma: number): Uint8Array => {
  if (!Number.isFinite(gamma) || gamma <= 0) throw invalidInput('PNG gAMA value must be positive')
  const encode = srgbEncodeLut()
  return Uint8Array.from({ length: 256 }, (_, value) => {
    const linear = (value / 255) ** (1 / gamma)
    return encode[Math.round(linear * SRGB_ENCODE_STEPS)] ?? 0
  })
}

const nclxChromaticities = (primaries: number): RgbChromaticities => {
  if (primaries === 1) {
    return {
      whiteX: 0.3127,
      whiteY: 0.329,
      redX: 0.64,
      redY: 0.33,
      greenX: 0.3,
      greenY: 0.6,
      blueX: 0.15,
      blueY: 0.06,
    }
  }
  if (primaries === 9) {
    return {
      whiteX: 0.3127,
      whiteY: 0.329,
      redX: 0.708,
      redY: 0.292,
      greenX: 0.17,
      greenY: 0.797,
      blueX: 0.131,
      blueY: 0.046,
    }
  }
  if (primaries === 12) {
    return {
      whiteX: 0.3127,
      whiteY: 0.329,
      redX: 0.68,
      redY: 0.32,
      greenX: 0.265,
      greenY: 0.69,
      blueX: 0.15,
      blueY: 0.06,
    }
  }
  throw unsupportedOperation(`NCLX color primaries ${primaries} are not supported`)
}

/** Converts linear source RGB to linear sRGB, retaining out-of-gamut values. */
export const nclxToLinearSrgbMatrix = (primaries: number): Float64Array =>
  chromaticityMatrix(nclxChromaticities(primaries))

const cachedNclxLumaCoefficients = new Map<number, readonly [number, number, number]>()

export const nclxLumaCoefficients = (primaries: number): readonly [number, number, number] => {
  const cached = cachedNclxLumaCoefficients.get(primaries)
  if (cached) return cached
  const sourceToSrgb = chromaticityMatrix(nclxChromaticities(primaries))
  const srgbY = [0.212_672_9, 0.715_152_2, 0.072_175] as const
  const coefficients: readonly [number, number, number] = [
    srgbY[0] * (sourceToSrgb[0] ?? 0) +
      srgbY[1] * (sourceToSrgb[3] ?? 0) +
      srgbY[2] * (sourceToSrgb[6] ?? 0),
    srgbY[0] * (sourceToSrgb[1] ?? 0) +
      srgbY[1] * (sourceToSrgb[4] ?? 0) +
      srgbY[2] * (sourceToSrgb[7] ?? 0),
    srgbY[0] * (sourceToSrgb[2] ?? 0) +
      srgbY[1] * (sourceToSrgb[5] ?? 0) +
      srgbY[2] * (sourceToSrgb[8] ?? 0),
  ]
  cachedNclxLumaCoefficients.set(primaries, coefficients)
  return coefficients
}

export const nclxToLinear = (transferCharacteristics: number, encoded: number): number => {
  if (transferCharacteristics === 8) return encoded
  if (transferCharacteristics === 13) {
    return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4
  }
  if (transferCharacteristics === 1 || transferCharacteristics === 6) {
    return encoded < 0.081 ? encoded / 4.5 : ((encoded + 0.099) / 1.099) ** (1 / 0.45)
  }
  if (transferCharacteristics === 14 || transferCharacteristics === 15) {
    return encoded < 0.081_45 ? encoded / 4.5 : ((encoded + 0.099_3) / 1.099_3) ** (1 / 0.45)
  }
  if (transferCharacteristics === 16) {
    const m1 = 2610 / 16_384
    const m2 = 2523 / 32
    const c1 = 3424 / 4096
    const c2 = 2413 / 128
    const c3 = 2392 / 128
    const signal = Math.max(encoded, 0) ** (1 / m2)
    const numerator = Math.max(signal - c1, 0)
    const denominator = c2 - c3 * signal
    return denominator <= 0 ? 10_000 / 203 : ((numerator / denominator) ** (1 / m1) * 10_000) / 203
  }
  if (transferCharacteristics === 18) {
    return encoded <= 0.5
      ? (encoded * encoded) / 3
      : (Math.exp((encoded - 0.559_910_73) / 0.178_832_77) + 0.284_668_92) / 12
  }
  throw unsupportedOperation(
    `NCLX transfer characteristics ${transferCharacteristics} are not supported`,
  )
}
export const nclxFromLinear = (transferCharacteristics: number, linear: number): number => {
  if (transferCharacteristics === 8) return linear
  if (transferCharacteristics === 13) {
    return linear <= 0.003_130_8 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055
  }
  if (transferCharacteristics === 1 || transferCharacteristics === 6) {
    return linear < 0.018 ? linear * 4.5 : 1.099 * linear ** 0.45 - 0.099
  }
  if (transferCharacteristics === 14 || transferCharacteristics === 15) {
    return linear < 0.018_1 ? linear * 4.5 : 1.099_3 * linear ** 0.45 - 0.099_3
  }
  throw unsupportedOperation(
    `NCLX transfer characteristics ${transferCharacteristics} cannot encode linear RGB`,
  )
}

const NCLX_HDR_CURVE_STEPS = 4096

export interface NclxHdrToneMap {
  readonly encodedToLinear: Float32Array
  readonly linearToSrgb: Uint8Array
  readonly sourceToSrgb: Float64Array
  readonly sourcePeak: number
  readonly hlgLumaCoefficients?: readonly [number, number, number]
  readonly hlgSystemGamma?: number
}

const cachedNclxHdrToneMaps = new Map<string, NclxHdrToneMap>()

export const createNclxHdrToneMap = (
  primaries: number,
  transferCharacteristics: 16 | 18,
): NclxHdrToneMap => {
  const key = `${primaries}:${transferCharacteristics}`
  const cached = cachedNclxHdrToneMaps.get(key)
  if (cached) return cached
  const encodedToLinear = Float32Array.from({ length: NCLX_HDR_CURVE_STEPS + 1 }, (_, index) =>
    nclxToLinear(transferCharacteristics, index / NCLX_HDR_CURVE_STEPS),
  )
  // BT.2100 defines PQ against 10,000 cd/m² and the reference HLG display at 1,000 cd/m².
  // Normalize both to BT.2408's 203 cd/m² HDR reference white before the SDR operator.
  const toneMap = {
    encodedToLinear,
    linearToSrgb: srgbEncodeLut(),
    sourceToSrgb: chromaticityMatrix(nclxChromaticities(primaries)),
    sourcePeak: (transferCharacteristics === 16 ? 10_000 : 1_000) / 203,
    ...(transferCharacteristics === 18
      ? { hlgLumaCoefficients: nclxLumaCoefficients(primaries) }
      : {}),
  }
  cachedNclxHdrToneMaps.set(key, toneMap)
  return toneMap
}

const sampleNclxHdrCurve = (curve: Float32Array, encoded: number): number => {
  const position = Math.max(0, Math.min(1, encoded)) * NCLX_HDR_CURVE_STEPS
  const low = Math.floor(position)
  const high = Math.min(NCLX_HDR_CURVE_STEPS, low + 1)
  const fraction = position - low
  return (curve[low] ?? 0) * (1 - fraction) + (curve[high] ?? 0) * fraction
}
export const nclxHdrToLinear = (toneMap: NclxHdrToneMap, encoded: number): number =>
  sampleNclxHdrCurve(toneMap.encodedToLinear, encoded)

export const writeNclxHdrLinearToneMappedRgba = (
  data: Uint8Array,
  offset: number,
  linearRed: number,
  linearGreen: number,
  linearBlue: number,
  toneMap: NclxHdrToneMap,
): void => {
  let sourceRed = linearRed
  let sourceGreen = linearGreen
  let sourceBlue = linearBlue
  const hlgLuma = toneMap.hlgLumaCoefficients
  if (hlgLuma) {
    const sceneLuminance = Math.max(
      0,
      hlgLuma[0] * sourceRed + hlgLuma[1] * sourceGreen + hlgLuma[2] * sourceBlue,
    )
    // BT.2100's HLG OOTF applies one luminance-derived system-gamma factor to all
    // three scene-linear channels. A per-channel exponent would distort hue.
    const ootfScale =
      sceneLuminance === 0
        ? 0
        : sceneLuminance ** ((toneMap.hlgSystemGamma ?? 1.2) - 1) * toneMap.sourcePeak
    sourceRed *= ootfScale
    sourceGreen *= ootfScale
    sourceBlue *= ootfScale
  }
  const signal = Math.max(sourceRed, sourceGreen, sourceBlue, 1e-6)
  // Reinhard's global operator, normalized so the transfer's nominal peak maps to SDR white.
  // Scaling all source-primary channels by the brightest-channel result preserves hue.
  const mappedSignal = (signal / (signal + 1)) * ((toneMap.sourcePeak + 1) / toneMap.sourcePeak)
  const scale = mappedSignal / signal
  const matrix = toneMap.sourceToSrgb
  const red =
    (matrix[0] ?? 0) * sourceRed + (matrix[1] ?? 0) * sourceGreen + (matrix[2] ?? 0) * sourceBlue
  const green =
    (matrix[3] ?? 0) * sourceRed + (matrix[4] ?? 0) * sourceGreen + (matrix[5] ?? 0) * sourceBlue
  const blue =
    (matrix[6] ?? 0) * sourceRed + (matrix[7] ?? 0) * sourceGreen + (matrix[8] ?? 0) * sourceBlue
  // The linear primary transform follows tone mapping, matching FFmpeg/zimg's source-gamut
  // Reinhard path and avoiding a destination-gamut clip before highlight compression.
  data[offset] = encodeLinear(red * scale, toneMap.linearToSrgb)
  data[offset + 1] = encodeLinear(green * scale, toneMap.linearToSrgb)
  data[offset + 2] = encodeLinear(blue * scale, toneMap.linearToSrgb)
  data[offset + 3] = 255
}

export const writeNclxHdrToneMappedRgba = (
  data: Uint8Array,
  offset: number,
  encodedRed: number,
  encodedGreen: number,
  encodedBlue: number,
  toneMap: NclxHdrToneMap,
): void => {
  writeNclxHdrLinearToneMappedRgba(
    data,
    offset,
    sampleNclxHdrCurve(toneMap.encodedToLinear, encodedRed),
    sampleNclxHdrCurve(toneMap.encodedToLinear, encodedGreen),
    sampleNclxHdrCurve(toneMap.encodedToLinear, encodedBlue),
    toneMap,
  )
}

export const linearToSrgb = (linear: number): number =>
  linear <= 0.003_130_8 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055

const cachedNclxTransforms = new Map<string, RgbIccTransform>()

export const createNclxSrgbTransform = (
  primaries: number,
  transferCharacteristics: number,
  entries: 256 | 65536 = 256,
): RgbIccTransform => {
  const key = `${primaries}:${transferCharacteristics}`
  const cached = entries === 256 && cachedNclxTransforms.get(key)
  if (cached) return cached
  const curve = Float32Array.from({ length: entries }, (_, value) =>
    nclxToLinear(transferCharacteristics, value / (entries - 1)),
  )
  const transform = transformFromMatrixAndCurves(
    chromaticityMatrix(nclxChromaticities(primaries)),
    curve,
    curve,
    curve,
  )
  if (entries === 256) cachedNclxTransforms.set(key, transform)
  return transform
}

export const createDisplayP3Transform = (): RgbIccTransform => createNclxSrgbTransform(12, 13)

export const createStructuredGrayTransform = (
  transfer: PixelColorSemantics['transfer'],
): Uint8Array => {
  const encode = srgbEncodeLut()
  return Uint8Array.from({ length: 256 }, (_, value) => {
    const encoded = value / 255
    const linear =
      transfer.kind === 'gamma'
        ? encoded ** transfer.exponent
        : nclxToLinear(transfer.kind === 'linear' ? 8 : transfer.kind === 'srgb' ? 13 : 1, encoded)
    return encodeLinear(linear, encode)
  })
}

export const createStructuredGrayTransform16 = (
  transfer: PixelColorSemantics['transfer'],
): Uint16Array => {
  if (
    transfer.kind !== 'gamma' &&
    transfer.kind !== 'linear' &&
    transfer.kind !== 'srgb' &&
    transfer.kind !== 'bt709'
  )
    throw unsupportedOperation('Structured gray conversion requires an SDR transfer')
  return Uint16Array.from({ length: 65_536 }, (_, value) => {
    const encoded = value / 65_535
    const linear =
      transfer.kind === 'gamma'
        ? encoded ** transfer.exponent
        : nclxToLinear(transfer.kind === 'linear' ? 8 : transfer.kind === 'srgb' ? 13 : 1, encoded)
    return Math.round(Math.max(0, Math.min(1, linearToSrgb(linear))) * 65_535)
  })
}

export const createStructuredRgbTransform = (
  primaries: PixelColorSemantics['primaries'],
  transfer: PixelColorSemantics['transfer'],
  chromaticities?: PixelChromaticities,
  inputDepth: 8 | 16 = 8,
): RgbIccTransform => {
  const code =
    primaries === 'srgb' ? 1 : primaries === 'rec2020' ? 9 : primaries === 'display-p3' ? 12 : 0
  if (code === 0 && !chromaticities?.primaries)
    throw unsupportedOperation('Structured RGB conversion requires known or explicit primaries')
  const transferCode =
    transfer.kind === 'linear'
      ? 8
      : transfer.kind === 'srgb'
        ? 13
        : transfer.kind === 'bt709'
          ? 1
          : 0
  if (transferCode === 0 && transfer.kind !== 'gamma') {
    throw unsupportedOperation('PQ and HLG require explicit JPEG XL HDR output selection')
  }
  if (inputDepth === 8 && !chromaticities && transfer.kind !== 'gamma')
    return createNclxSrgbTransform(code, transferCode)
  const matrix = createStructuredRgbMatrix(primaries, chromaticities)
  const maximum = 2 ** inputDepth - 1
  const curve = Float32Array.from({ length: maximum + 1 }, (_, value) =>
    transfer.kind === 'gamma'
      ? (value / maximum) ** transfer.exponent
      : nclxToLinear(transferCode, value / maximum),
  )
  return transformFromMatrixAndCurves(matrix, curve, curve, curve)
}

/** Shared validated matrix for integer and floating structured SDR color. */
export const createStructuredRgbMatrix = (
  primaries: PixelColorSemantics['primaries'],
  chromaticities?: PixelChromaticities,
): Float64Array => {
  const code =
    primaries === 'srgb' ? 1 : primaries === 'rec2020' ? 9 : primaries === 'display-p3' ? 12 : 0
  if (code === 0 && !chromaticities?.primaries)
    throw unsupportedOperation('Structured RGB conversion requires known or explicit primaries')
  const known = code === 0 ? undefined : nclxChromaticities(code)
  const [red, green, blue] = chromaticities?.primaries ?? []
  const points: RgbChromaticities = {
    whiteX: chromaticities?.whitePoint.x ?? known?.whiteX ?? 0,
    whiteY: chromaticities?.whitePoint.y ?? known?.whiteY ?? 0,
    redX: red?.x ?? known?.redX ?? 0,
    redY: red?.y ?? known?.redY ?? 0,
    greenX: green?.x ?? known?.greenX ?? 0,
    greenY: green?.y ?? known?.greenY ?? 0,
    blueX: blue?.x ?? known?.blueX ?? 0,
    blueY: blue?.y ?? known?.blueY ?? 0,
  }
  return chromaticityMatrix(points)
}

const sampledTable = (
  profile: Uint8Array,
  offset: number,
  entries: number,
  input: number,
): number => {
  const position = input * (entries - 1)
  const low = Math.floor(position)
  const high = Math.min(entries - 1, low + 1)
  const fraction = position - low
  const first = uint16(profile, offset + low * 2)
  const second = uint16(profile, offset + high * 2)
  return (first + (second - first) * fraction) / 65_535
}

const cmykInputAxis = (
  profile: Uint8Array,
  tableOffset: number,
  entries: number,
  gridPoints: number,
  samples = 256,
): CmykInputAxis => {
  const low = new Uint8Array(samples)
  const fraction = new Float32Array(samples)
  for (let value = 0; value < samples; value += 1) {
    const position =
      sampledTable(profile, tableOffset, entries, value / (samples - 1)) * (gridPoints - 1)
    low[value] = Math.min(gridPoints - 2, Math.floor(position))
    fraction[value] = position - (low[value] ?? 0)
  }
  return { low, fraction }
}

const cmykTransform = (
  profile: Uint8Array,
  allTags: ReadonlyMap<string, IccTag>,
  pcs: 'Lab ' | 'XYZ ',
  inputSamples = 256,
): CmykIccTransform => {
  const tag = requiredTag(allTags, 'A2B0')
  if (signature(profile, tag.offset) !== 'mft2' || tag.size < 52) {
    throw invalidInput('CMYK ICC profile must provide a lut16 A2B0 transform')
  }
  const inputChannels = byte(profile, tag.offset + 8)
  const outputChannels = byte(profile, tag.offset + 9)
  const gridPoints = byte(profile, tag.offset + 10)
  const inputEntries = uint16(profile, tag.offset + 48)
  const outputEntries = uint16(profile, tag.offset + 50)
  if (
    inputChannels !== 4 ||
    outputChannels !== 3 ||
    gridPoints < 2 ||
    gridPoints > 33 ||
    inputEntries < 2 ||
    outputEntries < 2
  ) {
    throw invalidInput('CMYK ICC lut16 dimensions are unsupported')
  }
  const inputBytes = inputChannels * inputEntries * 2
  const clutValues = gridPoints ** inputChannels * outputChannels
  const clutBytes = clutValues * 2
  const outputBytes = outputChannels * outputEntries * 2
  if (52 + inputBytes + clutBytes + outputBytes > tag.size) {
    throw truncatedInput('CMYK ICC lut16 data is truncated')
  }
  const inputOffset = tag.offset + 52
  const clutOffset = inputOffset + inputBytes
  const outputOffset = clutOffset + clutBytes
  const clut = new Uint16Array(clutValues)
  for (let index = 0; index < clutValues; index += 1) {
    clut[index] = uint16(profile, clutOffset + index * 2)
  }
  const outputTables = new Uint16Array(outputChannels * outputEntries)
  for (let index = 0; index < outputTables.length; index += 1) {
    outputTables[index] = uint16(profile, outputOffset + index * 2)
  }
  return {
    kind: 'cmyk',
    gridPoints,
    cyan: cmykInputAxis(profile, inputOffset, inputEntries, gridPoints, inputSamples),
    magenta: cmykInputAxis(
      profile,
      inputOffset + inputEntries * 2,
      inputEntries,
      gridPoints,
      inputSamples,
    ),
    yellow: cmykInputAxis(
      profile,
      inputOffset + inputEntries * 4,
      inputEntries,
      gridPoints,
      inputSamples,
    ),
    black: cmykInputAxis(
      profile,
      inputOffset + inputEntries * 6,
      inputEntries,
      gridPoints,
      inputSamples,
    ),
    clut,
    outputTables,
    outputEntries,
    pcs,
    encode: srgbEncodeLut(),
  }
}

export const parseJpegIccTransform = (profile: Uint8Array): JpegIccTransform => {
  const { allTags } = validatedProfile(profile)
  const colorSpace = signature(profile, 16)
  const pcs = signature(profile, 20)
  if (pcs !== 'Lab ' && pcs !== 'XYZ ') throw invalidInput(`ICC PCS ${pcs} is unsupported`)
  if (colorSpace === 'RGB ') return rgbTransform(profile, allTags, pcs)
  if (colorSpace === 'CMYK') return cmykTransform(profile, allTags, pcs)
  throw invalidInput(`ICC input color space ${colorSpace} is unsupported`)
}

export const parseRgbIccTransform = (profile: Uint8Array): RgbIccTransform => {
  const transform = parseJpegIccTransform(profile)
  if (transform.kind !== 'rgb') {
    throw invalidInput('Embedded ICC profile must use the RGB input color space')
  }
  return transform
}

/** Parse the same supported RGB profile families with 16-bit input curves. */
export const parseRgbIccTransform16 = (profile: Uint8Array): RgbIccTransform => {
  const { allTags } = validatedProfile(profile)
  if (signature(profile, 16) !== 'RGB ')
    throw invalidInput('Embedded ICC profile must use RGB input')
  const pcs = signature(profile, 20)
  if (pcs !== 'Lab ' && pcs !== 'XYZ ') throw invalidInput(`ICC PCS ${pcs} is unsupported`)
  return rgbTransform(profile, allTags, pcs, 65_536)
}

/**
 * A GRAY profile's curve gives linear Y with an XYZ connection space, and L* scaled to 0 to 1
 * with a Lab connection space.
 */
const grayCurveLinear = (value: number, lab: boolean): number => {
  if (!lab) return value
  const lightness = Math.max(0, Math.min(1, value)) * 100
  return lightness > 8 ? ((lightness + 16) / 116) ** 3 : (lightness * 27) / 24_389
}

export const parseGrayIccTransform16 = (profile: Uint8Array): Uint16Array => {
  const { allTags } = validatedProfile(profile)
  if (signature(profile, 16) !== 'GRAY')
    throw invalidInput('Embedded ICC profile must use grayscale input')
  const curve = requiredTag(allTags, 'kTRC')
  const lab = signature(profile, 20) === 'Lab '
  return Uint16Array.from({ length: 65_536 }, (_, value) =>
    Math.round(
      Math.max(
        0,
        Math.min(1, linearToSrgb(grayCurveLinear(curveValue(profile, curve, value / 65_535), lab))),
      ) * 65_535,
    ),
  )
}

/** Float source values evaluate the declared gray curve before final display quantization. */
export const parseGrayIccFloatTransform16 = (profile: Uint8Array): ((sample: number) => number) => {
  const { allTags } = validatedProfile(profile)
  if (signature(profile, 16) !== 'GRAY' || signature(profile, 20) !== 'XYZ ')
    throw unsupportedOperation('Floating gray ICC conversion requires a GRAY XYZ profile')
  const curve = requiredTag(allTags, 'kTRC')
  // Validate extents and the curve family before entering output loops.
  curveAt(profile, curve.offset, curve.offset + curve.size)
  return (sample) => encodeLinear16(curveValue(profile, curve, Math.max(0, Math.min(1, sample))))
}

export const parseCmykIccTransform16 = (profile: Uint8Array): CmykIccTransform => {
  const { allTags } = validatedProfile(profile)
  if (signature(profile, 16) !== 'CMYK')
    throw invalidInput('Embedded ICC profile must use CMYK input')
  const pcs = signature(profile, 20)
  if (pcs !== 'Lab ' && pcs !== 'XYZ ') throw invalidInput(`ICC PCS ${pcs} is unsupported`)
  return cmykTransform(profile, allTags, pcs, 65_536)
}

/**
 * A GRAY profile's curve applied equally to the R, G and B samples of gray pixels a decoder
 * expanded to RGB or RGBA, converting them to sRGB.
 */
export const parseGrayIccAsRgbTransform = (profile: Uint8Array, entries = 256): RgbIccTransform => {
  const { allTags } = validatedProfile(profile)
  if (signature(profile, 16) !== 'GRAY')
    throw invalidInput('Embedded ICC profile must use grayscale input')
  const pcs = signature(profile, 20)
  if (pcs !== 'Lab ' && pcs !== 'XYZ ') throw invalidInput(`ICC PCS ${pcs} is unsupported`)
  const tag = requiredTag(allTags, 'kTRC')
  const curve = Float32Array.from({ length: entries }, (_, value) =>
    grayCurveLinear(curveValue(profile, tag, value / (entries - 1)), pcs === 'Lab '),
  )
  return transformFromMatrixAndCurves(
    Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
    curve,
    curve,
    curve,
  )
}

export const parseGrayIccTransform = (profile: Uint8Array): Uint8Array => {
  const { allTags } = validatedProfile(profile)
  if (signature(profile, 16) !== 'GRAY') {
    throw invalidInput('Embedded ICC profile must use the grayscale input color space')
  }
  const curve = requiredTag(allTags, 'kTRC')
  const lab = signature(profile, 20) === 'Lab '
  const encode = srgbEncodeLut()
  return Uint8Array.from({ length: 256 }, (_, value) =>
    encodeLinear(grayCurveLinear(curveValue(profile, curve, value / 255), lab), encode),
  )
}

export const parseCmykIccTransform = (profile: Uint8Array): CmykIccTransform => {
  const transform = parseJpegIccTransform(profile)
  if (transform.kind !== 'cmyk') {
    throw invalidInput('Embedded ICC profile must use the CMYK input color space')
  }
  return transform
}

const encodeLinear = (value: number, table: Uint8Array): number => {
  const index = Math.round(Math.max(0, Math.min(1, value)) * SRGB_ENCODE_STEPS)
  return table[index] ?? 0
}

export const tiffCieLabToSrgb = (lightness: number, a: number, b: number): number => {
  const fy = (lightness + 16) / 116
  const fx = fy + a / 500
  const fz = fy - b / 200
  const epsilon = 216 / 24_389
  const inverseScale = 27 / 24_389
  const fx3 = fx * fx * fx
  const fy3 = fy * fy * fy
  const fz3 = fz * fz * fz
  const x = 0.95047 * (fx3 > epsilon ? fx3 : (116 * fx - 16) * inverseScale)
  const y = fy3 > epsilon ? fy3 : (116 * fy - 16) * inverseScale
  const z = 1.08883 * (fz3 > epsilon ? fz3 : (116 * fz - 16) * inverseScale)
  const encode = srgbEncodeLut()
  const red = encodeLinear(3.2404542 * x - 1.5371385 * y - 0.4985314 * z, encode)
  const green = encodeLinear(-0.969266 * x + 1.8760108 * y + 0.041556 * z, encode)
  const blue = encodeLinear(0.0556434 * x - 0.2040259 * y + 1.0572252 * z, encode)
  return (red << 16) | (green << 8) | blue
}

const sampleCurveLut = (curve: Float32Array, input: number): number => {
  const position = Math.max(0, Math.min(1, input)) * (curve.length - 1)
  const low = Math.floor(position)
  const high = Math.min(curve.length - 1, low + 1)
  const fraction = position - low
  const first = curve[low] ?? 0
  return first + ((curve[high] ?? first) - first) * fraction
}

const applyRgbLutPixels = (
  data: Uint8Array,
  channels: number,
  stride: number,
  width: number,
  height: number,
  transform: RgbLutIccTransform,
): void => {
  const inputRed = transform.inputCurves[0]
  const inputGreen = transform.inputCurves[1]
  const inputBlue = transform.inputCurves[2]
  const middleRed = transform.middleCurves[0]
  const middleGreen = transform.middleCurves[1]
  const middleBlue = transform.middleCurves[2]
  const outputRed = transform.outputCurves[0]
  const outputGreen = transform.outputCurves[1]
  const outputBlue = transform.outputCurves[2]
  const redGrid = transform.gridPoints[0]
  const greenGrid = transform.gridPoints[1]
  const blueGrid = transform.gridPoints[2]
  if (
    !inputRed ||
    !inputGreen ||
    !inputBlue ||
    !middleRed ||
    !middleGreen ||
    !middleBlue ||
    !outputRed ||
    !outputGreen ||
    !outputBlue ||
    !redGrid ||
    !greenGrid ||
    !blueGrid
  ) {
    throw invalidInput('RGB ICC mAB transform storage is incomplete')
  }
  const matrix = transform.matrix
  for (let row = 0; row < height; row += 1) {
    const end = row * stride + width * channels
    for (let offset = row * stride; offset < end; offset += channels) {
      const redPosition = (inputRed[data[offset] ?? 0] ?? 0) * (redGrid - 1)
      const greenPosition = (inputGreen[data[offset + 1] ?? 0] ?? 0) * (greenGrid - 1)
      const bluePosition = (inputBlue[data[offset + 2] ?? 0] ?? 0) * (blueGrid - 1)
      const redLow = Math.min(redGrid - 2, Math.max(0, Math.floor(redPosition)))
      const greenLow = Math.min(greenGrid - 2, Math.max(0, Math.floor(greenPosition)))
      const blueLow = Math.min(blueGrid - 2, Math.max(0, Math.floor(bluePosition)))
      const redFraction = redPosition - redLow
      const greenFraction = greenPosition - greenLow
      const blueFraction = bluePosition - blueLow
      let first = 0
      let second = 0
      let third = 0
      for (let mask = 0; mask < 8; mask += 1) {
        const useRed = mask & 1
        const useGreen = (mask >>> 1) & 1
        const useBlue = (mask >>> 2) & 1
        const weight =
          (useRed ? redFraction : 1 - redFraction) *
          (useGreen ? greenFraction : 1 - greenFraction) *
          (useBlue ? blueFraction : 1 - blueFraction)
        const index =
          (((redLow + useRed) * greenGrid + greenLow + useGreen) * blueGrid + blueLow + useBlue) * 3
        first += (transform.clut[index] ?? 0) * weight
        second += (transform.clut[index + 1] ?? 0) * weight
        third += (transform.clut[index + 2] ?? 0) * weight
      }
      const middleFirst = sampleCurveLut(middleRed, first / 65_535)
      const middleSecond = sampleCurveLut(middleGreen, second / 65_535)
      const middleThird = sampleCurveLut(middleBlue, third / 65_535)
      first = sampleCurveLut(
        outputRed,
        (matrix[0] ?? 0) * middleFirst +
          (matrix[1] ?? 0) * middleSecond +
          (matrix[2] ?? 0) * middleThird +
          (matrix[9] ?? 0),
      )
      second = sampleCurveLut(
        outputGreen,
        (matrix[3] ?? 0) * middleFirst +
          (matrix[4] ?? 0) * middleSecond +
          (matrix[5] ?? 0) * middleThird +
          (matrix[10] ?? 0),
      )
      third = sampleCurveLut(
        outputBlue,
        (matrix[6] ?? 0) * middleFirst +
          (matrix[7] ?? 0) * middleSecond +
          (matrix[8] ?? 0) * middleThird +
          (matrix[11] ?? 0),
      )
      let x: number
      let y: number
      let z: number
      if (transform.pcs === 'Lab ') {
        const legacyScale = 65_535 / (transform.labMaximum ?? 65_280)
        first = Math.min(1, first * legacyScale)
        second = Math.min(1, second * legacyScale)
        third = Math.min(1, third * legacyScale)
        const fy = (first * 100 + 16) / 116
        const fx = fy + (second * 255 - 128) / 500
        const fz = fy - (third * 255 - 128) / 200
        const epsilon = 216 / 24_389
        const inverseScale = 27 / 24_389
        const fx3 = fx * fx * fx
        const fy3 = fy * fy * fy
        const fz3 = fz * fz * fz
        x = 0.9642 * (fx3 > epsilon ? fx3 : (116 * fx - 16) * inverseScale)
        y = fy3 > epsilon ? fy3 : (116 * fy - 16) * inverseScale
        z = 0.8249 * (fz3 > epsilon ? fz3 : (116 * fz - 16) * inverseScale)
      } else {
        const xyzScale = 65_535 / 32_768
        x = first * xyzScale
        y = second * xyzScale
        z = third * xyzScale
      }
      const d65X = 0.9555766 * x - 0.0230393 * y + 0.0631636 * z
      const d65Y = -0.0282895 * x + 1.0099416 * y + 0.0210077 * z
      const d65Z = 0.0122982 * x - 0.020483 * y + 1.3299098 * z
      data[offset] = encodeLinear(
        3.2404542 * d65X - 1.5371385 * d65Y - 0.4985314 * d65Z,
        transform.encode,
      )
      data[offset + 1] = encodeLinear(
        -0.969266 * d65X + 1.8760108 * d65Y + 0.041556 * d65Z,
        transform.encode,
      )
      data[offset + 2] = encodeLinear(
        0.0556434 * d65X - 0.2040259 * d65Y + 1.0572252 * d65Z,
        transform.encode,
      )
    }
  }
}

interface IdentityLimits {
  readonly red: number
  readonly green: number
  readonly blue: number
}

// For a fixed input byte, bound the two unknown contributions using the
// actual tables (the input curves need not be monotone). Addition is monotone
// for finite operands. Keep the original R + G + B order, including rounding.
// If both bounds map back to the byte through our monotone sRGB LUT, so
// does every combination in between. Return the last unproven byte.
const lastException = (
  r: Float32Array,
  g: Float32Array,
  b: Float32Array,
  axis: 0 | 1 | 2,
  encode: Uint8Array,
): number => {
  if (r.length !== 256 || g.length !== 256 || b.length !== 256) return 255
  const rMin = Math.min(...r),
    rMax = Math.max(...r)
  const gMin = Math.min(...g),
    gMax = Math.max(...g)
  const bMin = Math.min(...b),
    bMax = Math.max(...b)
  if (![rMin, rMax, gMin, gMax, bMin, bMax].every(Number.isFinite)) return 255
  const fixed = axis === 0 ? r : axis === 1 ? g : b
  for (let i = 255; i >= 0; i--) {
    const value = fixed[i] ?? 0
    const low =
      (axis === 0 ? value : rMin) + (axis === 1 ? value : gMin) + (axis === 2 ? value : bMin)
    const high =
      (axis === 0 ? value : rMax) + (axis === 1 ? value : gMax) + (axis === 2 ? value : bMax)
    if (encodeLinear(low, encode) !== i || encodeLinear(high, encode) !== i) return i
  }
  return -1
}

// Only freshly parsed, decoder-owned tables are immutable for their
// lifetime. null marks those waiting for the first sufficiently large block.
const decoderLimits = new WeakMap<RgbMatrixIccTransform, IdentityLimits | null>()
export const ownRgbIccTransform = (transform: RgbIccTransform): RgbIccTransform => {
  if (transform.method === 'matrix' && transform.encode === srgbEncodeLut())
    decoderLimits.set(transform, null)
  return transform
}

const identityLimits = (t: RgbMatrixIccTransform): IdentityLimits | undefined => {
  const limits = decoderLimits.get(t)
  if (limits !== null) return limits
  // Performance heuristic only. Avoid further setup if many exceptions are possible.
  const maximum = 80
  const red = lastException(t.redToRed, t.greenToRed, t.blueToRed, 0, t.encode)
  const green =
    red > maximum ? 255 : lastException(t.redToGreen, t.greenToGreen, t.blueToGreen, 1, t.encode)
  const blue =
    green > maximum ? 255 : lastException(t.redToBlue, t.greenToBlue, t.blueToBlue, 2, t.encode)
  if (blue > maximum) {
    decoderLimits.delete(t)
    return undefined
  }
  const result = { red, green, blue }
  decoderLimits.set(t, result)
  return result
}

const matrixByte = (
  r: Float32Array,
  g: Float32Array,
  b: Float32Array,
  red: number,
  green: number,
  blue: number,
  encode: Uint8Array,
): number => encodeLinear((r[red] ?? 0) + (g[green] ?? 0) + (b[blue] ?? 0), encode)

const applyRgbPixels = (
  data: Uint8Array,
  channels: 3 | 4,
  stride: number,
  width: number,
  height: number,
  transform: RgbIccTransform,
): void => {
  if (transform.method === 'lut') {
    applyRgbLutPixels(data, channels, stride, width, height, transform)
    return
  }
  // Sample across the block before paying for certification. If all samples
  // are dark, exceptions can dominate. This only selects the scalar loop.
  // A prime step visits different channels in packed RGB and RGBA.
  let limits: IdentityLimits | undefined
  if (width * height >= 2048) {
    for (let i = 0; i < data.length; i += 257) {
      if ((data[i] ?? 0) >= 32) {
        limits = identityLimits(transform)
        break
      }
    }
  }
  const {
    redToRed,
    greenToRed,
    blueToRed,
    encode,
    redToGreen,
    greenToGreen,
    blueToGreen,
    redToBlue,
    greenToBlue,
    blueToBlue,
  } = transform
  for (let row = 0; row < height; row++) {
    const start = row * stride
    const end = start + width * channels
    // Keep per-channel checks out of the scalar fallback.
    if (!limits) {
      for (let offset = start; offset < end; offset += channels) {
        const r = data[offset] ?? 0,
          g = data[offset + 1] ?? 0,
          b = data[offset + 2] ?? 0
        data[offset] = matrixByte(redToRed, greenToRed, blueToRed, r, g, b, encode)
        data[offset + 1] = matrixByte(redToGreen, greenToGreen, blueToGreen, r, g, b, encode)
        data[offset + 2] = matrixByte(redToBlue, greenToBlue, blueToBlue, r, g, b, encode)
      }
      continue
    }
    for (let offset = start; offset < end; offset += channels) {
      const r = data[offset] ?? 0,
        g = data[offset + 1] ?? 0,
        b = data[offset + 2] ?? 0
      if (r <= limits.red)
        data[offset] = matrixByte(redToRed, greenToRed, blueToRed, r, g, b, encode)
      if (g <= limits.green)
        data[offset + 1] = matrixByte(redToGreen, greenToGreen, blueToGreen, r, g, b, encode)
      if (b <= limits.blue)
        data[offset + 2] = matrixByte(redToBlue, greenToBlue, blueToBlue, r, g, b, encode)
    }
  }
}

export const applyRgbIcc = (data: Uint8Array, transform: RgbIccTransform): void =>
  applyRgbPixels(data, 3, data.byteLength, data.byteLength / 3, 1, transform)

const applyRgbIccBlock = (block: PixelBlock, transform: RgbIccTransform): void => {
  const channels = block.format === 'rgb8' ? 3 : block.format === 'rgba8' ? 4 : 0
  if (channels === 0) {
    throw unsupportedOperation(`RGB ICC conversion does not support ${block.format} pixels`)
  }
  applyRgbPixels(block.data, channels, block.stride, block.width, block.height, transform)
}

export class ColorManagedDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly capabilities: DecoderCapabilities
  readonly colorSemantics: PixelColorSemantics
  readonly #decoder: ImageDecoder
  readonly #transform: RgbIccTransform

  constructor(decoder: ImageDecoder, transform: RgbIccTransform) {
    this.#decoder = decoder
    this.#transform = transform
    this.width = decoder.width
    this.height = decoder.height
    this.pixelFormat = decoder.pixelFormat
    this.capabilities = decoder.capabilities
    this.colorSemantics = Object.freeze({
      family: 'rgb',
      primaries: 'srgb',
      transfer: Object.freeze({ kind: 'srgb' }),
      matrix: 'identity',
      range: 'full',
      alpha: decoder.pixelFormat.startsWith('rgba') ? 'straight' : 'none',
      provenance: 'decoder-converted',
    })
  }

  async *decode(request?: DecodeRequest): AsyncGenerator<PixelBlock> {
    for await (const block of this.#decoder.decode(request)) {
      applyRgbIccBlock(block, this.#transform)
      yield Object.freeze({ ...block, colorSemantics: this.colorSemantics })
    }
  }
}

export type DeepColorTransform =
  | { readonly kind: 'rgb'; readonly transform: RgbIccTransform }
  | { readonly kind: 'gray' | 'rgb'; readonly table: Uint16Array }

/** Converts big-endian 16-bit gray, RGB or straight-alpha RGBA rows to 16-bit sRGB in place. */
export class ColorManagedDecoder16 implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly capabilities: DecoderCapabilities
  readonly colorSemantics: PixelColorSemantics
  readonly #decoder: ImageDecoder
  readonly #color: DeepColorTransform

  constructor(decoder: ImageDecoder, color: DeepColorTransform) {
    this.#decoder = decoder
    this.#color = color
    this.width = decoder.width
    this.height = decoder.height
    this.pixelFormat = decoder.pixelFormat
    this.capabilities = decoder.capabilities
    this.colorSemantics = Object.freeze({
      family: color.kind,
      primaries: 'srgb',
      transfer: Object.freeze({ kind: 'srgb' }),
      matrix: 'identity',
      range: 'full',
      alpha: decoder.pixelFormat === 'rgba16' ? 'straight' : 'none',
      provenance: 'decoder-converted',
    })
  }

  async *decode(request?: DecodeRequest): AsyncGenerator<PixelBlock> {
    const scratch = new Uint16Array(3)
    const color = this.#color
    for await (const block of this.#decoder.decode(request)) {
      const pixelBytes =
        color.kind === 'gray'
          ? block.format === 'gray16'
            ? 2
            : 0
          : block.format === 'rgb16'
            ? 6
            : block.format === 'rgba16'
              ? 8
              : 0
      if (pixelBytes === 0)
        throw unsupportedOperation(`16-bit color conversion does not support ${block.format}`)
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let row = 0; row < block.height; row += 1) {
        const end = row * block.stride + block.width * pixelBytes
        if (color.kind === 'gray') {
          for (let offset = row * block.stride; offset < end; offset += 2)
            view.setUint16(offset, color.table[view.getUint16(offset, false)] ?? 0, false)
          continue
        }
        if ('table' in color) {
          const table = color.table
          for (let offset = row * block.stride; offset < end; offset += pixelBytes) {
            view.setUint16(offset, table[view.getUint16(offset)] ?? 0)
            view.setUint16(offset + 2, table[view.getUint16(offset + 2)] ?? 0)
            view.setUint16(offset + 4, table[view.getUint16(offset + 4)] ?? 0)
          }
          continue
        }
        for (let offset = row * block.stride; offset < end; offset += pixelBytes) {
          writeRgbIcc16(
            color.transform,
            view.getUint16(offset, false),
            view.getUint16(offset + 2, false),
            view.getUint16(offset + 4, false),
            scratch,
            0,
          )
          view.setUint16(offset, scratch[0] ?? 0, false)
          view.setUint16(offset + 2, scratch[1] ?? 0, false)
          view.setUint16(offset + 4, scratch[2] ?? 0, false)
        }
      }
      yield Object.freeze({ ...block, colorSemantics: this.colorSemantics })
    }
  }
}

export class GrayColorManagedDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly capabilities: DecoderCapabilities
  readonly colorSemantics = Object.freeze({
    family: 'gray',
    primaries: 'srgb',
    transfer: Object.freeze({ kind: 'srgb' as const }),
    matrix: 'identity',
    range: 'full',
    alpha: 'none',
    provenance: 'decoder-converted',
  } as const)
  readonly #decoder: ImageDecoder
  readonly #transform: Uint8Array

  constructor(decoder: ImageDecoder, transform: Uint8Array) {
    this.#decoder = decoder
    this.#transform = transform
    this.width = decoder.width
    this.height = decoder.height
    this.pixelFormat = decoder.pixelFormat
    this.capabilities = decoder.capabilities
  }

  async *decode(request?: DecodeRequest): AsyncGenerator<PixelBlock> {
    for await (const block of this.#decoder.decode(request)) {
      if (block.format !== 'gray8') {
        throw unsupportedOperation(`Grayscale color conversion does not support ${block.format}`)
      }
      for (let row = 0; row < block.height; row += 1) {
        const start = row * block.stride
        const end = start + block.width
        for (let offset = start; offset < end; offset += 1) {
          block.data[offset] = this.#transform[block.data[offset] ?? 0] ?? 0
        }
      }
      yield Object.freeze({ ...block, colorSemantics: this.colorSemantics })
    }
  }
}

const outputCurve = (transform: CmykIccTransform, channel: number, value: number): number => {
  const position = (value / 65_535) * (transform.outputEntries - 1)
  const low = Math.floor(position)
  const high = Math.min(transform.outputEntries - 1, low + 1)
  const fraction = position - low
  const base = channel * transform.outputEntries
  const first = transform.outputTables[base + low] ?? 0
  const second = transform.outputTables[base + high] ?? 0
  return (first + (second - first) * fraction) / 65_535
}

export const writeCmykIcc = (
  transform: CmykIccTransform,
  cyan: number,
  magenta: number,
  yellow: number,
  black: number,
  output: Uint8Array,
  offset: number,
): void => {
  const c0 = transform.cyan.low[cyan] ?? 0
  const m0 = transform.magenta.low[magenta] ?? 0
  const y0 = transform.yellow.low[yellow] ?? 0
  const k0 = transform.black.low[black] ?? 0
  const cf = transform.cyan.fraction[cyan] ?? 0
  const mf = transform.magenta.fraction[magenta] ?? 0
  const yf = transform.yellow.fraction[yellow] ?? 0
  const kf = transform.black.fraction[black] ?? 0
  const grid = transform.gridPoints
  let first = 0
  let second = 0
  let third = 0
  for (let mask = 0; mask < 16; mask += 1) {
    const useC = mask & 1
    const useM = (mask >>> 1) & 1
    const useY = (mask >>> 2) & 1
    const useK = (mask >>> 3) & 1
    const weight =
      (useC ? cf : 1 - cf) * (useM ? mf : 1 - mf) * (useY ? yf : 1 - yf) * (useK ? kf : 1 - kf)
    const index = ((((c0 + useC) * grid + m0 + useM) * grid + y0 + useY) * grid + k0 + useK) * 3
    first += (transform.clut[index] ?? 0) * weight
    second += (transform.clut[index + 1] ?? 0) * weight
    third += (transform.clut[index + 2] ?? 0) * weight
  }
  first = outputCurve(transform, 0, first)
  second = outputCurve(transform, 1, second)
  third = outputCurve(transform, 2, third)
  let x: number
  let y: number
  let z: number
  if (transform.pcs === 'Lab ') {
    const legacyScale = 65_535 / 65_280
    first = Math.min(1, first * legacyScale)
    second = Math.min(1, second * legacyScale)
    third = Math.min(1, third * legacyScale)
    const fy = (first * 100 + 16) / 116
    const fx = fy + (second * 255 - 128) / 500
    const fz = fy - (third * 255 - 128) / 200
    const fx3 = fx * fx * fx
    const fy3 = fy * fy * fy
    const fz3 = fz * fz * fz
    const epsilon = 216 / 24_389
    const inverseScale = 27 / 24_389
    x = 0.9642 * (fx3 > epsilon ? fx3 : (116 * fx - 16) * inverseScale)
    y = fy3 > epsilon ? fy3 : (116 * fy - 16) * inverseScale
    z = 0.8249 * (fz3 > epsilon ? fz3 : (116 * fz - 16) * inverseScale)
  } else {
    x = first * (65_535 / 32_768)
    y = second * (65_535 / 32_768)
    z = third * (65_535 / 32_768)
  }
  const d65X = 0.9555766 * x - 0.0230393 * y + 0.0631636 * z
  const d65Y = -0.0282895 * x + 1.0099416 * y + 0.0210077 * z
  const d65Z = 0.0122982 * x - 0.020483 * y + 1.3299098 * z
  output[offset] = encodeLinear(
    3.2404542 * d65X - 1.5371385 * d65Y - 0.4985314 * d65Z,
    transform.encode,
  )
  output[offset + 1] = encodeLinear(
    -0.969266 * d65X + 1.8760108 * d65Y + 0.041556 * d65Z,
    transform.encode,
  )
  output[offset + 2] = encodeLinear(
    0.0556434 * d65X - 0.2040259 * d65Y + 1.0572252 * d65Z,
    transform.encode,
  )
}

const encodeLinear16 = (linear: number): number => {
  if (!Number.isFinite(linear)) throw invalidInput('ICC conversion produced nonfinite color')
  return Math.round(Math.max(0, Math.min(1, linearToSrgb(linear))) * 65_535)
}

/** Barycentric weights along the tetrahedron selected by sorted cell fractions. */
const tetrahedralSample = (
  values: Uint16Array,
  base: number,
  xStep: number,
  yStep: number,
  zStep: number,
  x: number,
  y: number,
  z: number,
): number => {
  let first: number, second: number, high: number, middle: number, low: number
  if (x >= y) {
    if (y >= z) {
      first = xStep
      second = yStep
      high = x
      middle = y
      low = z
    } else if (x >= z) {
      first = xStep
      second = zStep
      high = x
      middle = z
      low = y
    } else {
      first = zStep
      second = xStep
      high = z
      middle = x
      low = y
    }
  } else if (x >= z) {
    first = yStep
    second = xStep
    high = y
    middle = x
    low = z
  } else if (y >= z) {
    first = yStep
    second = zStep
    high = y
    middle = z
    low = x
  } else {
    first = zStep
    second = yStep
    high = z
    middle = y
    low = x
  }
  return (
    (values[base] ?? 0) * (1 - high) +
    (values[base + first] ?? 0) * (high - middle) +
    (values[base + first + second] ?? 0) * (middle - low) +
    (values[base + xStep + yStep + zStep] ?? 0) * low
  )
}

/** Evaluates the supported ICC RGB families without an 8-bit sample intermediate. */
export const writeRgbIcc16 = (
  transform: RgbIccTransform,
  red: number,
  green: number,
  blue: number,
  output: Uint16Array,
  offset: number,
  floatingInput = false,
): void => {
  if (transform.method === 'matrix') {
    output[offset] = encodeLinear16(
      floatingInput
        ? sampleCurveLut(transform.redToRed, red) +
            sampleCurveLut(transform.greenToRed, green) +
            sampleCurveLut(transform.blueToRed, blue)
        : (transform.redToRed[red] ?? 0) +
            (transform.greenToRed[green] ?? 0) +
            (transform.blueToRed[blue] ?? 0),
    )
    output[offset + 1] = encodeLinear16(
      floatingInput
        ? sampleCurveLut(transform.redToGreen, red) +
            sampleCurveLut(transform.greenToGreen, green) +
            sampleCurveLut(transform.blueToGreen, blue)
        : (transform.redToGreen[red] ?? 0) +
            (transform.greenToGreen[green] ?? 0) +
            (transform.blueToGreen[blue] ?? 0),
    )
    output[offset + 2] = encodeLinear16(
      floatingInput
        ? sampleCurveLut(transform.redToBlue, red) +
            sampleCurveLut(transform.greenToBlue, green) +
            sampleCurveLut(transform.blueToBlue, blue)
        : (transform.redToBlue[red] ?? 0) +
            (transform.greenToBlue[green] ?? 0) +
            (transform.blueToBlue[blue] ?? 0),
    )
    return
  }
  const input = transform.inputCurves
  const middle = transform.middleCurves
  const curves = transform.outputCurves
  const grids = transform.gridPoints
  if (
    !input[0] ||
    !input[1] ||
    !input[2] ||
    !middle[0] ||
    !middle[1] ||
    !middle[2] ||
    !curves[0] ||
    !curves[1] ||
    !curves[2] ||
    !grids[0] ||
    !grids[1] ||
    !grids[2]
  )
    throw invalidInput('RGB ICC mAB transform storage is incomplete')
  const rp = (floatingInput ? sampleCurveLut(input[0], red) : (input[0][red] ?? 0)) * (grids[0] - 1)
  const gp =
    (floatingInput ? sampleCurveLut(input[1], green) : (input[1][green] ?? 0)) * (grids[1] - 1)
  const bp =
    (floatingInput ? sampleCurveLut(input[2], blue) : (input[2][blue] ?? 0)) * (grids[2] - 1)
  const r0 = Math.min(grids[0] - 2, Math.max(0, Math.floor(rp)))
  const g0 = Math.min(grids[1] - 2, Math.max(0, Math.floor(gp)))
  const b0 = Math.min(grids[2] - 2, Math.max(0, Math.floor(bp)))
  const rf = rp - r0
  const gf = gp - g0
  const bf = bp - b0
  const position = ((r0 * grids[1] + g0) * grids[2] + b0) * 3
  const xStep = grids[1] * grids[2] * 3,
    yStep = grids[2] * 3
  let first = tetrahedralSample(transform.clut, position, xStep, yStep, 3, rf, gf, bf)
  let second = tetrahedralSample(transform.clut, position + 1, xStep, yStep, 3, rf, gf, bf)
  let third = tetrahedralSample(transform.clut, position + 2, xStep, yStep, 3, rf, gf, bf)
  const m0 = sampleCurveLut(middle[0], first / 65_535)
  const m1 = sampleCurveLut(middle[1], second / 65_535)
  const m2 = sampleCurveLut(middle[2], third / 65_535)
  const matrix = transform.matrix
  first = sampleCurveLut(
    curves[0],
    (matrix[0] ?? 0) * m0 + (matrix[1] ?? 0) * m1 + (matrix[2] ?? 0) * m2 + (matrix[9] ?? 0),
  )
  second = sampleCurveLut(
    curves[1],
    (matrix[3] ?? 0) * m0 + (matrix[4] ?? 0) * m1 + (matrix[5] ?? 0) * m2 + (matrix[10] ?? 0),
  )
  third = sampleCurveLut(
    curves[2],
    (matrix[6] ?? 0) * m0 + (matrix[7] ?? 0) * m1 + (matrix[8] ?? 0) * m2 + (matrix[11] ?? 0),
  )
  let x: number
  let y: number
  let z: number
  if (transform.pcs === 'Lab ') {
    const fy =
      (Math.min(1, first * (65_535 / (transform.labMaximum ?? 65_280))) * 100) / 116 + 16 / 116
    const fx =
      fy + (Math.min(1, second * (65_535 / (transform.labMaximum ?? 65_280))) * 255 - 128) / 500
    const fz =
      fy - (Math.min(1, third * (65_535 / (transform.labMaximum ?? 65_280))) * 255 - 128) / 200
    const e = 216 / 24_389
    const k = 27 / 24_389
    x = 0.9642 * (fx ** 3 > e ? fx ** 3 : (116 * fx - 16) * k)
    y = fy ** 3 > e ? fy ** 3 : (116 * fy - 16) * k
    z = 0.8249 * (fz ** 3 > e ? fz ** 3 : (116 * fz - 16) * k)
  } else {
    x = first * (65_535 / 32_768)
    y = second * (65_535 / 32_768)
    z = third * (65_535 / 32_768)
  }
  const d65x = 0.9555766 * x - 0.0230393 * y + 0.0631636 * z
  const d65y = -0.0282895 * x + 1.0099416 * y + 0.0210077 * z
  const d65z = 0.0122982 * x - 0.020483 * y + 1.3299098 * z
  output[offset] = encodeLinear16(3.2404542 * d65x - 1.5371385 * d65y - 0.4985314 * d65z)
  output[offset + 1] = encodeLinear16(-0.969266 * d65x + 1.8760108 * d65y + 0.041556 * d65z)
  output[offset + 2] = encodeLinear16(0.0556434 * d65x - 0.2040259 * d65y + 1.0572252 * d65z)
}

/** Evaluates the supported lut16 CMYK family at 16-bit input and output precision. */
export const writeCmykIcc16 = (
  transform: CmykIccTransform,
  cyan: number,
  magenta: number,
  yellow: number,
  black: number,
  output: Uint16Array,
  offset: number,
): void => {
  const c0 = transform.cyan.low[cyan] ?? 0
  const m0 = transform.magenta.low[magenta] ?? 0
  const y0 = transform.yellow.low[yellow] ?? 0
  const k0 = transform.black.low[black] ?? 0
  const cf = transform.cyan.fraction[cyan] ?? 0
  const mf = transform.magenta.fraction[magenta] ?? 0
  const yf = transform.yellow.fraction[yellow] ?? 0
  const kf = transform.black.fraction[black] ?? 0
  const grid = transform.gridPoints
  const position = (((c0 * grid + m0) * grid + y0) * grid + k0) * 3
  const cStep = grid ** 3 * 3,
    mStep = grid * grid * 3,
    yStep = grid * 3
  let first =
    tetrahedralSample(transform.clut, position, mStep, yStep, 3, mf, yf, kf) * (1 - cf) +
    tetrahedralSample(transform.clut, position + cStep, mStep, yStep, 3, mf, yf, kf) * cf
  let second =
    tetrahedralSample(transform.clut, position + 1, mStep, yStep, 3, mf, yf, kf) * (1 - cf) +
    tetrahedralSample(transform.clut, position + cStep + 1, mStep, yStep, 3, mf, yf, kf) * cf
  let third =
    tetrahedralSample(transform.clut, position + 2, mStep, yStep, 3, mf, yf, kf) * (1 - cf) +
    tetrahedralSample(transform.clut, position + cStep + 2, mStep, yStep, 3, mf, yf, kf) * cf
  first = outputCurve(transform, 0, first)
  second = outputCurve(transform, 1, second)
  third = outputCurve(transform, 2, third)
  let x: number
  let y: number
  let z: number
  if (transform.pcs === 'Lab ') {
    const legacy = 65_535 / 65_280
    first = Math.min(1, first * legacy)
    second = Math.min(1, second * legacy)
    third = Math.min(1, third * legacy)
    const fy = (first * 100 + 16) / 116
    const fx = fy + (second * 255 - 128) / 500
    const fz = fy - (third * 255 - 128) / 200
    const e = 216 / 24_389
    const k = 27 / 24_389
    x = 0.9642 * (fx ** 3 > e ? fx ** 3 : (116 * fx - 16) * k)
    y = fy ** 3 > e ? fy ** 3 : (116 * fy - 16) * k
    z = 0.8249 * (fz ** 3 > e ? fz ** 3 : (116 * fz - 16) * k)
  } else {
    x = first * (65_535 / 32_768)
    y = second * (65_535 / 32_768)
    z = third * (65_535 / 32_768)
  }
  const d65x = 0.9555766 * x - 0.0230393 * y + 0.0631636 * z
  const d65y = -0.0282895 * x + 1.0099416 * y + 0.0210077 * z
  const d65z = 0.0122982 * x - 0.020483 * y + 1.3299098 * z
  output[offset] = encodeLinear16(3.2404542 * d65x - 1.5371385 * d65y - 0.4985314 * d65z)
  output[offset + 1] = encodeLinear16(-0.969266 * d65x + 1.8760108 * d65y + 0.041556 * d65z)
  output[offset + 2] = encodeLinear16(0.0556434 * d65x - 0.2040259 * d65y + 1.0572252 * d65z)
}
