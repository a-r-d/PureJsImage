import { throwIfAborted } from '../abort.ts'
import type { EncodeRequest, ImageEncoder, PreservedMetadata } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { validateImageDimensions } from '../limits.ts'
import { iccColorSpace } from '../metadata.ts'
import {
  type AvifEncodeOptions,
  parseBackground,
  validateAvifLossless,
  validBackground,
} from '../pipeline.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import { parseAv1SequenceHeader } from './av1.ts'
import {
  Av1CoefficientEncoder,
  type EncoderCdfs,
  loadEncoderCdfs,
  quantizerContext,
} from './av1-coeff-encode.ts'
import type { Av1EncoderFilters } from './av1-encode-filter.ts'
import { type Av1EncodeBand, Av1LossyTile } from './av1-encode-intra.ts'
import { edgePartitionCdf, partitionDefaults } from './av1-encode-tables.ts'
import { av1EncoderMatrixLevel, chromaQuantizerDelta } from './av1-encode-transform.ts'
import { parseAv1Frame } from './av1-frame.ts'
import { Av1SymbolEncoder } from './av1-symbol-encode.ts'
import { parseRgbIccTransform } from './icc.ts'

const probabilityTop = 1 << 15
const maximumTileWidth = 4096
const maximumTileArea = 4096 * 2304
const maximumFrameHeight = 1 << 16
const yModeDcDefaults = [
  15588, 17027, 19338, 20218, 20682, 21110, 21825, 23244, 24189, 28165, 29093, 30466, 32768, 0,
] as const
const uvModeDcDefaults = [
  10407, 11208, 12900, 13181, 13823, 14175, 14899, 15656, 15986, 20086, 20995, 22455, 24212, 32768,
  0,
] as const
const skipDefaults = [31671, 32768, 0] as const
const allZeroQ0Defaults = [
  31849, 5892, 12112, 21935, 20289, 27473, 32487, 7654, 19473, 29984, 9961, 30242, 32117,
] as const
class BitWriter {
  #bytes = new Uint8Array(32)
  #position = 0

  write(value: number, bits: number): void {
    if (!Number.isSafeInteger(bits) || bits < 0 || bits > 32) {
      throw invalidInput(`Invalid AV1 bit width: ${bits}`)
    }
    if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** bits) {
      throw invalidInput(`AV1 value does not fit in ${bits} bits`)
    }
    this.#ensure(this.#position + bits)
    for (let bit = bits - 1; bit >= 0; bit -= 1) {
      const position = this.#position
      if (((value / 2 ** bit) & 1) !== 0) {
        this.#bytes[position >>> 3] =
          (this.#bytes[position >>> 3] ?? 0) | (1 << (7 - (position & 7)))
      }
      this.#position += 1
    }
  }

  trailingBits(): void {
    this.write(1, 1)
    this.align()
  }

  align(): void {
    const remainder = this.#position & 7
    if (remainder !== 0) this.write(0, 8 - remainder)
  }

  finish(): Uint8Array {
    if ((this.#position & 7) !== 0) throw invalidInput('AV1 bit writer is not byte-aligned')
    return this.#bytes.slice(0, this.#position >>> 3)
  }

  #ensure(bits: number): void {
    const bytes = Math.ceil(bits / 8)
    if (bytes <= this.#bytes.length) return
    let length = this.#bytes.length
    while (length < bytes) length *= 2
    const grown = new Uint8Array(length)
    grown.set(this.#bytes)
    this.#bytes = grown
  }
}

const cdf = (values: readonly number[]): Uint16Array => new Uint16Array(values)
const bytes32 = (value: number): Uint8Array =>
  Uint8Array.of((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255)
const ascii = (value: string): Uint8Array =>
  Uint8Array.from(value, (character) => character.charCodeAt(0))

const concatenate = (parts: readonly Uint8Array[]): Uint8Array => {
  let length = 0
  for (const part of parts) length += part.byteLength
  const output = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

const box = (type: string, ...payloads: readonly Uint8Array[]): Uint8Array => {
  let payloadLength = 0
  for (const payload of payloads) payloadLength += payload.byteLength
  const size = payloadLength + 8
  if (size > 0xffff_ffff) throw limitExceeded(`AVIF ${type} box exceeds 32-bit size`)
  return concatenate([bytes32(size), ascii(type), ...payloads])
}

const fullBox = (type: string, payload: Uint8Array, version = 0, flags = 0): Uint8Array =>
  box(type, Uint8Array.of(version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255), payload)

const leb128 = (value: number): Uint8Array => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw invalidInput('AV1 OBU length is invalid')
  }
  const bytes: number[] = []
  let remaining = value
  do {
    const next = remaining % 128
    remaining = Math.floor(remaining / 128)
    bytes.push(next | (remaining > 0 ? 0x80 : 0))
  } while (remaining > 0)
  return Uint8Array.from(bytes)
}

const obu = (type: number, payload: Uint8Array): Uint8Array =>
  concatenate([Uint8Array.of((type << 3) | 2), leb128(payload.byteLength), payload])

const bitWidth = (value: number): number => Math.max(1, Math.ceil(Math.log2(value)))

export interface AvifInternalColorConfiguration {
  readonly fullChroma?: boolean
  readonly colorPrimaries: number
  readonly transferCharacteristics: number
  readonly matrixCoefficients: number
  readonly fullRange: boolean
}

const defaultColorConfiguration = Object.freeze<AvifInternalColorConfiguration>({
  colorPrimaries: 1,
  transferCharacteristics: 13,
  matrixCoefficients: 1,
  fullRange: true,
})

const rgbColorConfiguration = Object.freeze({
  ...defaultColorConfiguration,
  matrixCoefficients: 0,
  fullChroma: true,
})

const sequenceHeader = (
  width: number,
  height: number,
  color: Readonly<AvifInternalColorConfiguration>,
  monochrome: boolean,
  cdefEnabled = false,
  level = 0,
): Uint8Array => {
  const writer = new BitWriter()
  const widthBits = bitWidth(width)
  const heightBits = bitWidth(height)
  const highProfile = !monochrome && color.fullChroma
  writer.write(highProfile ? 1 : 0, 3)
  writer.write(1, 1)
  writer.write(1, 1)
  writer.write(level, 5)
  writer.write(widthBits - 1, 4)
  writer.write(heightBits - 1, 4)
  writer.write(width - 1, widthBits)
  writer.write(height - 1, heightBits)
  writer.write(0, 3) // 64x64 superblocks, no filter intra or intra edge filter
  writer.write(0, 1) // enable_superres
  writer.write(Number(cdefEnabled), 1)
  writer.write(0, 1) // enable_restoration
  writer.write(0, 1) // high_bitdepth
  if (!highProfile) writer.write(Number(monochrome), 1)
  writer.write(Number(!monochrome), 1) // color_description_present_flag
  if (monochrome) {
    writer.write(1, 1) // Alpha uses the full byte range.
  } else {
    writer.write(color.colorPrimaries, 8)
    writer.write(color.transferCharacteristics, 8)
    writer.write(color.matrixCoefficients, 8)
    // BT.709 primaries, sRGB transfer and identity imply full-range 4:4:4.
    if (color !== rgbColorConfiguration) {
      writer.write(color.fullRange ? 1 : 0, 1)
      if (!highProfile) writer.write(0, 2) // chroma_sample_position
    }
    writer.write(0, 1)
  }
  writer.write(0, 1) // film_grain_params_present
  writer.trailingBits()
  return writer.finish()
}

interface EncodedAv1Item {
  readonly bytes: Uint8Array
  readonly level: number
  readonly legacy: boolean
}

// AV1 Annex A, single still picture. Level 31 covers unusually narrow, tall
// or incompressible pictures that cannot meet a named level.
const stillPictureLevel = (width: number, height: number, compressedBytes: number): number => {
  const area = width * height
  if (width < 16 || height < 16 || (compressedBytes - 128) * 0.8 > Math.floor((area * 15) / 8))
    return 31
  for (const [level, maxArea, maxWidth, maxHeight] of stillPictureLevels)
    if (area <= maxArea && width <= maxWidth && height <= maxHeight) return level
  return 31
}
const stillPictureLevels = [
  [0, 147456, 2048, 1152],
  [1, 278784, 2816, 1584],
  [4, 665856, 4352, 2448],
  [5, 1065024, 5504, 3096],
  [8, 2359296, 6144, 3456],
  [12, 8912896, 8192, 4352],
  [16, 35651584, 16384, 8704],
] as const

const finishAv1Item = (
  width: number,
  height: number,
  color: Readonly<AvifInternalColorConfiguration>,
  monochrome: boolean,
  frame: Uint8Array,
  legacy: boolean,
  cdef = false,
): EncodedAv1Item => {
  const frameObu = obu(6, frame)
  const level = legacy ? 0 : stillPictureLevel(width, height, frameObu.length)
  const sequence = sequenceHeader(width, height, color, monochrome, cdef, level)
  return { bytes: concatenate([obu(1, sequence), frameObu]), level, legacy }
}

const frameHeader = (
  width: number,
  height: number,
  monochrome: boolean,
  quantizer = 0,
  filters?: Av1EncoderFilters,
  screenContent = false,
  adaptive = false,
): Uint8Array => {
  const writer = new BitWriter()
  writer.write(0, 1) // disable_cdf_update
  writer.write(Number(screenContent), 1)
  if (screenContent) writer.write(0, 1) // force_integer_mv
  writer.write(0, 1) // render_and_frame_size_different
  if (screenContent) writer.write(0, 1) // allow_intrabc
  const superblockColumns = Math.ceil(width / 64)
  const superblockRows = Math.ceil(height / 64)
  writer.write(1, 1)
  if (superblockColumns > 1) writer.write(0, 1)
  if (superblockRows > 1) writer.write(0, 1)
  writer.write(quantizer, 8) // base_q_idx
  writer.write(0, 1) // DeltaQYDc
  if (!monochrome) {
    const delta = chromaQuantizerDelta(quantizer)
    for (let i = 0; i < 2; i++) {
      writer.write(Number(delta !== 0), 1)
      if (delta) writer.write(delta & 127, 7)
    }
  }
  writer.write(Number(quantizer > 0), 1) // using_qmatrix
  if (quantizer) {
    writer.write(av1EncoderMatrixLevel, 4)
    writer.write(av1EncoderMatrixLevel, 4)
  }
  writer.write(0, 1) // segmentation_enabled
  if (quantizer) {
    writer.write(Number(adaptive), 1) // delta_q_present
    if (adaptive) {
      writer.write(2, 2) // delta_q_res: four quantizer indices
      writer.write(0, 1) // delta_lf_present
    }
    const level = filters?.level ?? 0
    writer.write(level, 6)
    writer.write(level, 6)
    if (level && !monochrome) {
      writer.write(level, 6)
      writer.write(level, 6)
    }
    writer.write(0, 4) // loop_filter_sharpness and loop_filter_delta_enabled
    if (filters && (filters.primary || filters.uvPrimary)) {
      writer.write(filters.damping - 3, 2)
      writer.write(0, 2) // cdef_bits
      writer.write(filters.primary, 4)
      writer.write(Math.min(filters.secondary, 3), 2)
      if (!monochrome) {
        writer.write(filters.uvPrimary, 4)
        writer.write(Math.min(filters.uvSecondary, 3), 2)
      }
    }
    writer.write(0, 1) // TX_MODE_LARGEST
  }
  writer.write(Number(quantizer !== 0), 1) // reduced_tx_set
  writer.align()
  return writer.finish()
}

const inverseWht4 = (
  input: Int32Array,
  inputOffset: number,
  inputStride: number,
  output: Int32Array,
  outputOffset: number,
  outputStride: number,
): void => {
  let a = input[inputOffset] ?? 0
  let c = input[inputOffset + inputStride] ?? 0
  let d = input[inputOffset + inputStride * 2] ?? 0
  let b = input[inputOffset + inputStride * 3] ?? 0
  a += c
  d -= b
  const e = (a - d) >> 1
  b = e - b
  c = e - c
  a -= b
  d += c
  output[outputOffset] = a
  output[outputOffset + outputStride] = b
  output[outputOffset + outputStride * 2] = c
  output[outputOffset + outputStride * 3] = d
}

const forwardLossless4x4 = (
  residual: Int32Array,
  intermediate: Int32Array,
  output: Int32Array,
  monochrome: boolean,
): void => {
  // Each integer lifting step is self-inverse. To undo the decoder's
  // row-then-column reconstruction exactly, alpha must transform columns
  // first. Keep the established color transform order for byte compatibility.
  const firstStride = monochrome ? 4 : 1
  const secondStride = monochrome ? 1 : 4
  for (let k = 0; k < 4; k++) {
    const offset = k * secondStride
    inverseWht4(residual, offset, firstStride, intermediate, offset, firstStride)
  }
  for (let k = 0; k < 4; k++) {
    const offset = k * firstStride
    inverseWht4(intermediate, offset, secondStride, output, offset, secondStride)
  }
}

interface Av1Planes {
  readonly y: Uint8Array
  readonly u: Uint8Array
  readonly v: Uint8Array
  readonly yStride: number
  readonly yHeight: number
  readonly chromaStride: number
  readonly chromaHeight: number
}

class ConstrainedAv1Encoder {
  readonly #monochrome: boolean
  readonly #target: Av1Planes
  readonly #reconstruction: Av1Planes
  readonly #miColumns: number
  #miRows: number
  #encodedBands = false
  readonly #chromaShift: 0 | 1
  readonly #symbols = new Av1SymbolEncoder()
  readonly #coefficients: Av1CoefficientEncoder
  readonly #partitionCdfs = new Map<string, Uint16Array>()
  readonly #skipCdf = cdf(skipDefaults)
  readonly #yModeCdf = cdf(yModeDcDefaults)
  readonly #uvModeCdf = cdf(uvModeDcDefaults)
  readonly #allZeroCdfs = allZeroQ0Defaults.map((probability) =>
    cdf([probability, probabilityTop, 0]),
  )
  readonly #blockWidths: Uint8Array
  readonly #blockHeights: Uint8Array
  readonly #lumaLevels: Uint8Array
  readonly #lumaDc: Uint8Array
  readonly #chromaLevels: readonly [Uint8Array, Uint8Array]
  readonly #chromaDc: readonly [Uint8Array, Uint8Array]
  readonly #residual = new Int32Array(16)
  readonly #transformIntermediate = new Int32Array(16)
  readonly #transformCoefficients = new Int32Array(16)

  constructor(target: Av1Planes, defaults: EncoderCdfs) {
    this.#coefficients = new Av1CoefficientEncoder(this.#symbols, defaults)
    this.#monochrome = target.chromaStride === 0
    this.#target = target
    this.#chromaShift = target.chromaStride === target.yStride ? 0 : 1
    // Alpha and RGB use exact lossless reconstruction. Previously coded neighbors are
    // already present in the target plane, including at padded image edges.
    this.#reconstruction =
      this.#monochrome || this.#chromaShift === 0
        ? target
        : {
            y: new Uint8Array(target.y.byteLength),
            u: new Uint8Array(target.u.byteLength),
            v: new Uint8Array(target.v.byteLength),
            yStride: target.yStride,
            yHeight: target.yHeight,
            chromaStride: target.chromaStride,
            chromaHeight: target.chromaHeight,
          }
    this.#miColumns = target.yStride >> 2
    this.#miRows = target.yHeight >> 2
    const lumaContexts = this.#miColumns * this.#miRows
    const chromaContexts = (target.chromaStride >> 2) * (target.chromaHeight >> 2)
    this.#blockWidths = new Uint8Array(lumaContexts)
    this.#blockHeights = new Uint8Array(lumaContexts)
    this.#lumaLevels = new Uint8Array(lumaContexts)
    this.#lumaDc = new Uint8Array(lumaContexts)
    this.#chromaLevels = [new Uint8Array(chromaContexts), new Uint8Array(chromaContexts)]
    this.#chromaDc = [new Uint8Array(chromaContexts), new Uint8Array(chromaContexts)]
  }

  // Keep one 4x4 block row for DC prediction and coefficient contexts.
  // Entropy state continues across the entire tile.
  encodeBand(top: number, rows: number): void {
    this.#encodedBands = true
    const first = top === 0 ? 0 : 1
    this.#miRows = first + (rows >> 2)
    for (let column = 0; column < this.#miColumns; column += 16) {
      this.#encodePartition(first, column, 64)
    }
    if (rows !== 64) return
    const { yStride, y, u, v } = this.#target
    const last = this.#miRows - 1
    for (const plane of [y, u, v]) {
      plane.copyWithin(0, last * 4 * yStride, this.#miRows * 4 * yStride)
    }
    for (const contexts of [
      this.#blockWidths,
      this.#blockHeights,
      this.#lumaLevels,
      this.#lumaDc,
      ...this.#chromaLevels,
      ...this.#chromaDc,
    ]) {
      contexts.copyWithin(0, last * this.#miColumns, this.#miRows * this.#miColumns)
    }
  }

  finish(
    width: number,
    height: number,
    color: Readonly<AvifInternalColorConfiguration>,
    legacy = true,
  ): EncodedAv1Item {
    if (!this.#encodedBands) {
      for (let row = 0; row < this.#miRows; row += 16) {
        for (let column = 0; column < this.#miColumns; column += 16) {
          this.#encodePartition(row, column, 64)
        }
      }
    }
    const tile = this.#symbols.finish()
    const frame = concatenate([frameHeader(width, height, this.#monochrome), tile])
    return finishAv1Item(width, height, color, this.#monochrome, frame, legacy)
  }

  #encodePartition(row: number, column: number, size: number): void {
    if (row >= this.#miRows || column >= this.#miColumns) return
    const halfMi = size >> 3
    const hasRows = row + halfMi < this.#miRows
    const hasColumns = column + halfMi < this.#miColumns
    if (size >= 8) {
      const above = row > 0 && (this.#blockWidths[(row - 1) * this.#miColumns + column] ?? 0) < size
      const left =
        column > 0 && (this.#blockHeights[row * this.#miColumns + column - 1] ?? 0) < size
      const context = Number(left) * 2 + Number(above)
      const key = `${size}:${context}`
      let partitionCdf = this.#partitionCdfs.get(key)
      if (!partitionCdf) {
        const defaults = partitionDefaults.get(size)?.[context]
        if (!defaults) throw unsupportedOperation(`Unsupported AV1 partition size ${size}`)
        partitionCdf = cdf(defaults)
        this.#partitionCdfs.set(key, partitionCdf)
      }
      if (hasRows && hasColumns) this.#symbols.writeSymbol(partitionCdf, 3)
      else if (hasColumns) {
        this.#symbols.writeSymbol(edgePartitionCdf(partitionCdf, size, 'horizontal'), 1)
      } else if (hasRows) {
        this.#symbols.writeSymbol(edgePartitionCdf(partitionCdf, size, 'vertical'), 1)
      }
    }
    if (size === 8) {
      this.#encodeBlock(row, column)
      this.#encodeBlock(row, column + 1)
      this.#encodeBlock(row + 1, column)
      this.#encodeBlock(row + 1, column + 1)
      return
    }
    const half = size >> 1
    this.#encodePartition(row, column, half)
    this.#encodePartition(row, column + halfMi, half)
    this.#encodePartition(row + halfMi, column, half)
    this.#encodePartition(row + halfMi, column + halfMi, half)
  }

  #encodeBlock(row: number, column: number): void {
    if (row >= this.#miRows || column >= this.#miColumns) return
    this.#symbols.writeSymbol(this.#skipCdf, 0)
    this.#symbols.writeSymbol(this.#yModeCdf, 0)
    const shift = this.#chromaShift
    const hasChroma = !this.#monochrome && (shift === 0 || ((row & 1) === 1 && (column & 1) === 1))
    if (hasChroma) this.#symbols.writeSymbol(this.#uvModeCdf, 0)
    this.#encodePlane(0, row, column)
    if (hasChroma) {
      this.#encodePlane(1, row >> shift, column >> shift)
      this.#encodePlane(2, row >> shift, column >> shift)
    }
    const context = row * this.#miColumns + column
    this.#blockWidths[context] = 4
    this.#blockHeights[context] = 4
  }

  #encodePlane(plane: 0 | 1 | 2, row: number, column: number): void {
    const target = plane === 0 ? this.#target.y : plane === 1 ? this.#target.u : this.#target.v
    const reconstructed =
      plane === 0
        ? this.#reconstruction.y
        : plane === 1
          ? this.#reconstruction.u
          : this.#reconstruction.v
    const stride = plane === 0 ? this.#target.yStride : this.#target.chromaStride
    const rows = plane === 0 ? this.#miRows : this.#miRows >> this.#chromaShift
    const columns = plane === 0 ? this.#miColumns : this.#miColumns >> this.#chromaShift
    const levels =
      plane === 0 ? this.#lumaLevels : plane === 1 ? this.#chromaLevels[0] : this.#chromaLevels[1]
    const dc = plane === 0 ? this.#lumaDc : plane === 1 ? this.#chromaDc[0] : this.#chromaDc[1]
    const x = column * 4
    const y = row * 4
    let prediction = 128
    if (row > 0 || column > 0) {
      let sum = 0
      let count = 0
      if (row > 0) {
        const above = (y - 1) * stride + x
        for (let local = 0; local < 4; local += 1) sum += reconstructed[above + local] ?? 128
        count += 4
      }
      if (column > 0) {
        for (let local = 0; local < 4; local += 1) {
          sum += reconstructed[(y + local) * stride + x - 1] ?? 128
        }
        count += 4
      }
      prediction = Math.floor((sum + (count >> 1)) / count)
    }
    const residual = this.#residual
    let nonzero = false
    for (let localY = 0; localY < 4; localY += 1) {
      for (let localX = 0; localX < 4; localX += 1) {
        const targetIndex = (y + localY) * stride + x + localX
        const value = target[targetIndex] ?? 0
        const difference = value - prediction
        residual[localY * 4 + localX] = difference
        if (difference !== 0) nonzero = true
        reconstructed[targetIndex] = value
      }
    }
    let aboveLevel = 0
    let leftLevel = 0
    let dcSign = 0
    if (row > 0) {
      const context = (row - 1) * columns + column
      aboveLevel = levels[context] ?? 0
      const category = dc[context] ?? 0
      dcSign += category === 1 ? -1 : category === 2 ? 1 : 0
    }
    if (column > 0) {
      const context = row * columns + column - 1
      leftLevel = levels[context] ?? 0
      const category = dc[context] ?? 0
      dcSign += category === 1 ? -1 : category === 2 ? 1 : 0
    }
    const zeroContext = plane === 0 ? 0 : 7 + Number(aboveLevel !== 0) + Number(leftLevel !== 0)
    const zeroCdf = this.#allZeroCdfs[zeroContext]
    if (!zeroCdf) throw invalidInput('AV1 all-zero coefficient context is invalid')
    this.#symbols.writeSymbol(zeroCdf, nonzero ? 0 : 1)
    const context = row * columns + column
    if (!nonzero) {
      levels[context] = 0
      dc[context] = 0
      return
    }
    forwardLossless4x4(
      residual,
      this.#transformIntermediate,
      this.#transformCoefficients,
      this.#monochrome || this.#chromaShift === 0,
    )
    const result = this.#coefficients.write(
      plane,
      4,
      4,
      0,
      this.#transformCoefficients,
      dcSign < 0 ? 1 : dcSign > 0 ? 2 : 0,
    )
    levels[context] = result.levelContext
    dc[context] = result.dcCategory
    if (row >= rows || column >= columns) throw invalidInput('AV1 coefficient context overflow')
  }
}

const readQuality = (value: unknown, name: string): number | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100)
    throw invalidInput(`AVIF ${name} must be an integer from 1 to 100`)
  return value
}

const quantizerForQuality = (quality: number): number =>
  Math.max(1, Math.round((100 - quality) * 2.4))

const resolveOptions = (value: unknown): Readonly<AvifEncodeOptions> => {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidInput('AVIF encoder options must be an object')
  }
  const background = 'background' in value ? value.background : undefined
  validBackground(background)
  const quality = readQuality('quality' in value ? value.quality : undefined, 'quality')
  const alpha = readQuality('alpha' in value ? value.alpha : undefined, 'alpha quality')
  const effort = 'effort' in value ? value.effort : undefined
  if (effort !== undefined && effort !== 1 && effort !== 2)
    throw invalidInput('AVIF effort must be 1 or 2')
  const lossless = 'lossless' in value ? value.lossless : undefined
  if (lossless !== undefined && lossless !== 'rgb' && typeof lossless !== 'boolean')
    throw invalidInput('AVIF lossless must be a boolean or rgb')
  const chromaSubsampling = 'chromaSubsampling' in value ? value.chromaSubsampling : undefined
  if (chromaSubsampling !== undefined && chromaSubsampling !== '420' && chromaSubsampling !== '444')
    throw invalidInput('AVIF chromaSubsampling must be 420 or 444')
  const options: AvifEncodeOptions = {
    ...(chromaSubsampling === undefined ? {} : { chromaSubsampling }),
    ...(alpha === undefined ? {} : { alpha }),
    ...(effort === undefined ? {} : { effort }),
    ...(background === undefined ? {} : { background }),
    ...(quality === undefined ? {} : { quality }),
    ...(lossless === undefined ? {} : { lossless }),
  }
  validateAvifLossless(options)
  return options
}

const channelsFor = (format: PixelFormat): 1 | 3 | 4 => {
  if (format === 'gray8') return 1
  if (format === 'rgb8') return 3
  if (format === 'rgba8') return 4
  throw unsupportedOperation(`AVIF encoding does not support ${format} pixels`)
}

const avifMetadata = (
  width: number,
  height: number,
  itemOffset: number,
  primary: EncodedAv1Item,
  alpha: EncodedAv1Item | undefined,
  monochrome: boolean,
  metadata: Readonly<PreservedMetadata> | undefined,
  color: Readonly<AvifInternalColorConfiguration>,
): Uint8Array => {
  const itemLength = primary.bytes.length,
    alphaLength = alpha?.bytes.length ?? 0
  const handler = fullBox(
    'hdlr',
    concatenate([
      bytes32(0),
      ascii('pict'),
      new Uint8Array(12),
      ascii('PureJsImage'),
      Uint8Array.of(0),
    ]),
  )
  const primaryItem = fullBox('pitm', Uint8Array.of(0, 1))
  const itemInfoEntry = (id: number, type: string, name: string, flags = 0) =>
    fullBox(
      'infe',
      concatenate([Uint8Array.of(0, id, 0, 0), ascii(type), ascii(name), Uint8Array.of(0)]),
      2,
      flags,
    )
  const items = [itemInfoEntry(1, 'av01', 'Color')]
  const references: Uint8Array[] = []
  if (metadata?.exif) {
    items.push(itemInfoEntry(2, 'Exif', 'Exif'))
    references.push(box('cdsc', Uint8Array.of(0, 2, 0, 1, 0, 1)))
  }
  if (alphaLength) {
    items.push(itemInfoEntry(3, 'av01', 'Alpha', 1)) // Hidden auxiliary item
    references.push(box('auxl', Uint8Array.of(0, 3, 0, 1, 0, 1)))
  }
  if (metadata?.xmp) {
    // A MIME entry carries the content type after its null-terminated name.
    items.push(itemInfoEntry(4, 'mime', 'XMP\0application/rdf+xml\0', 1))
    references.push(box('cdsc', Uint8Array.of(0, 4, 0, 1, 0, 1)))
  }
  const itemInfo = fullBox('iinf', concatenate([Uint8Array.of(0, items.length), ...items]))
  const itemLocation = (itemId: number, offset: number, length: number): Uint8Array =>
    concatenate([Uint8Array.of(0, itemId, 0, 0, 0, 1), bytes32(offset), bytes32(length)])
  const exifPayloadLength = metadata?.exif ? metadata.exif.byteLength + 4 : 0
  const alphaOffset = itemOffset + itemLength + exifPayloadLength
  const location = fullBox(
    'iloc',
    concatenate([
      Uint8Array.of(0x44, 0, 0, items.length),
      itemLocation(1, itemOffset, itemLength),
      ...(exifPayloadLength === 0
        ? []
        : [itemLocation(2, itemOffset + itemLength, exifPayloadLength)]),
      ...(alphaLength ? [itemLocation(3, alphaOffset, alphaLength)] : []),
      ...(metadata?.xmp
        ? [itemLocation(4, alphaOffset + alphaLength, metadata.xmp.byteLength)]
        : []),
    ]),
  )
  const colorProperty = metadata?.icc
    ? box('colr', ascii('prof'), metadata.icc)
    : box(
        'colr',
        concatenate([
          ascii('nclx'),
          Uint8Array.of(
            color.colorPrimaries >>> 8,
            color.colorPrimaries,
            color.transferCharacteristics >>> 8,
            color.transferCharacteristics,
            color.matrixCoefficients >>> 8,
            color.matrixCoefficients,
            color.fullRange ? 0x80 : 0,
          ),
        ]),
      )
  const properties = box(
    'iprp',
    box(
      'ipco',
      fullBox('ispe', concatenate([bytes32(width), bytes32(height)])),
      fullBox('pixi', monochrome ? Uint8Array.of(1, 8) : Uint8Array.of(3, 8, 8, 8)),
      box(
        'av1C',
        Uint8Array.of(
          0x81,
          primary.level | (color.fullChroma ? 0x20 : 0),
          monochrome ? 0x1c : color.fullChroma ? 0 : 0x0c,
          0,
        ),
      ),
      colorProperty,
      ...(alphaLength
        ? [
            fullBox('pixi', Uint8Array.of(1, 8)),
            box('av1C', Uint8Array.of(0x81, alpha?.level ?? 0, 0x1c, 0)),
            fullBox('auxC', ascii('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0')),
          ]
        : []),
    ),
    fullBox(
      'ipma',
      concatenate([
        bytes32(alphaLength ? 2 : 1),
        Uint8Array.of(0, 1, 4, 1, 2, primary.legacy ? 3 : 0x83, 4),
        // The auxiliary shares ispe (1) and has its own pixi, av1C and auxC (5–7).
        ...(alphaLength ? [Uint8Array.of(0, 3, 4, 1, 5, 0x86, 0x87)] : []),
      ]),
    ),
  )
  return fullBox(
    'meta',
    concatenate([
      handler,
      primaryItem,
      location,
      itemInfo,
      properties,
      ...(references.length ? [fullBox('iref', concatenate(references))] : []),
    ]),
  )
}

const baselineFileType = box(
  'ftyp',
  concatenate([
    ascii('avif'),
    bytes32(0),
    ascii('avif'),
    ascii('mif1'),
    ascii('miaf'),
    ascii('MA1B'),
  ]),
)

const generalFileType = box(
  'ftyp',
  ascii('avif'),
  bytes32(0),
  ascii('avif'),
  ascii('mif1'),
  ascii('miaf'),
)

class AvifEncoder implements ImageEncoder {
  readonly #sink: ImageSink
  readonly #width: number
  readonly #height: number
  readonly #format: PixelFormat
  readonly #channels: 1 | 3 | 4
  readonly #background: readonly [number, number, number, number] | undefined
  readonly #maxDecodedBytes: number
  #alpha: Uint8Array | undefined
  readonly #alphaQuantizer: number
  #alphaTile: Av1LossyTile | undefined
  #alphaBand: Av1EncodeBand | undefined
  readonly #createAlphaTile: (() => Av1LossyTile) | undefined
  readonly #signal: AbortSignal | undefined
  readonly #planes: Av1Planes
  readonly #chromaSumU: Float64Array
  readonly #chromaSumV: Float64Array
  readonly #metadata: Readonly<PreservedMetadata> | undefined
  readonly #color: Readonly<AvifInternalColorConfiguration>
  readonly #chromaCounts: Uint8Array
  #receivedRows = 0
  readonly #lossy: Av1LossyTile | undefined
  readonly #rgb: ConstrainedAv1Encoder | undefined
  #exactAlpha: ConstrainedAv1Encoder | undefined
  readonly #quantizer: number
  readonly #paddedHeight: number
  #bandTop = 0
  #chromaRows = 0
  #finished = false

  constructor(
    sink: ImageSink,
    request: EncodeRequest,
    options: Readonly<AvifEncodeOptions>,
    quantizer: number,
    defaults: EncoderCdfs,
    alphaDefaults: EncoderCdfs | undefined,
    color: Readonly<AvifInternalColorConfiguration> = defaultColorConfiguration,
  ) {
    this.#sink = sink
    this.#width = request.width
    this.#height = request.height
    this.#format = request.pixelFormat
    this.#channels = channelsFor(request.pixelFormat)
    if (options.background === 'transparent') {
      throw invalidInput('AVIF opaque output requires a solid #RRGGBB or #RRGGBBAA background')
    }
    this.#background =
      options.background === undefined ? undefined : parseBackground(options.background)
    this.#maxDecodedBytes = request.limits?.maxDecodedBytes ?? Infinity
    this.#signal = request.signal
    this.#metadata = request.metadata
    const rgb = options.lossless === 'rgb'
    if (rgb && color !== defaultColorConfiguration)
      throw invalidInput('Pixel-lossless AVIF requires the identity color matrix')
    if (request.metadata?.exif && request.metadata.exif.byteLength > 16 * 1024 * 1024) {
      throw invalidInput('Preserved AVIF EXIF data exceeds 16 MiB')
    }
    const xmp = request.metadata?.xmp
    if (
      xmp !== undefined &&
      (!(xmp instanceof Uint8Array) || !xmp.byteLength || xmp.byteLength > 16 * 1024 * 1024)
    )
      throw invalidInput('Preserved AVIF XMP must contain 1 byte to 16 MiB')
    if (request.metadata?.icc) {
      if (request.metadata.icc.byteLength > 16 * 1024 * 1024) {
        throw invalidInput('Preserved AVIF ICC profile exceeds 16 MiB')
      }
      if (iccColorSpace(request.metadata.icc) !== 'rgb') {
        throw invalidInput('Preserved ICC profile does not describe AVIF RGB output')
      }
      parseRgbIccTransform(request.metadata.icc)
    }
    if (
      !Number.isSafeInteger(request.width) ||
      !Number.isSafeInteger(request.height) ||
      request.width < 1 ||
      request.height < 1
    )
      throw invalidInput('AVIF encoder requires positive integer dimensions')
    if (request.height > maximumFrameHeight) {
      throw unsupportedOperation(
        `Constrained AVIF encoding supports frames up to ${maximumFrameHeight}px high`,
      )
    }
    const paddedTileArea = Math.ceil(request.width / 64) * Math.ceil(request.height / 64) * 64 * 64
    if (request.width > maximumTileWidth || paddedTileArea > maximumTileArea) {
      throw unsupportedOperation(
        `Constrained AVIF encoding supports one tile up to ${maximumTileWidth}px wide and ${maximumTileArea} padded pixels`,
      )
    }
    if (request.limits) validateImageDimensions(request.width, request.height, 1, request.limits, 1)
    const yStride = Math.ceil(request.width / 8) * 8
    const yHeight = Math.ceil(request.height / 8) * 8
    this.#paddedHeight = yHeight
    const lossy = !options.lossless
    const monochrome = lossy && request.pixelFormat === 'gray8'
    const yuv444 = lossy && !monochrome && options.chromaSubsampling === '444'
    this.#color = rgb ? rgbColorConfiguration : yuv444 ? { ...color, fullChroma: true } : color
    const chromaStride = monochrome ? 0 : this.#color.fullChroma ? yStride : yStride >> 1
    const chromaHeight = monochrome ? 0 : this.#color.fullChroma ? yHeight : yHeight >> 1
    this.#quantizer = quantizer
    // Keep the decoded-byte admission limit even for banded encoders.
    // The RGB planes need three bytes per padded pixel before alpha.
    const workingBytes = yStride * yHeight * (monochrome ? 2 : 3)
    if (request.limits && workingBytes > request.limits.maxDecodedBytes) {
      throw limitExceeded(
        `AVIF encoder working set is ${workingBytes} bytes; maxDecodedBytes is ${request.limits.maxDecodedBytes}`,
      )
    }
    const createTile = (q: number, mono: boolean, cdfs: EncoderCdfs): Av1LossyTile => {
      const seq = sequenceHeader(request.width, request.height, this.#color, mono)
      const frame = frameHeader(request.width, request.height, mono, q)
      const header = parseAv1Frame(
        parseAv1SequenceHeader(seq),
        concatenate([frame, Uint8Array.of(0)]),
      ).header
      return new Av1LossyTile(header, options.effort === 2, cdfs, yuv444 && !mono ? 0 : 1)
    }
    if (lossy) this.#lossy = createTile(quantizer, monochrome, defaults)
    this.#alphaQuantizer =
      alphaDefaults && options.alpha !== undefined ? quantizerForQuality(options.alpha) : 0
    if (alphaDefaults)
      this.#createAlphaTile = () => createTile(this.#alphaQuantizer, true, alphaDefaults)
    // One 64-row superblock band and its preceding 4x4 block row.
    const rgbRows = Math.min(68, yHeight)
    const storageRows = rgb ? rgbRows : lossy ? Math.min(64, yHeight) + 1 : yHeight
    const chromaStorageRows = this.#color.fullChroma
      ? storageRows
      : lossy
        ? Math.min(32, chromaHeight) + 1
        : chromaHeight
    this.#planes = {
      y: new Uint8Array(yStride * storageRows),
      u: new Uint8Array(chromaStride * chromaStorageRows),
      v: new Uint8Array(chromaStride * chromaStorageRows),
      yStride,
      yHeight: rgb ? rgbRows : yHeight,
      chromaStride,
      chromaHeight: rgb ? rgbRows : chromaHeight,
    }
    if (rgb) this.#rgb = new ConstrainedAv1Encoder(this.#planes, defaults)
    this.#chromaSumU = new Float64Array(this.#color.fullChroma ? 0 : chromaStride)
    this.#chromaSumV = new Float64Array(this.#color.fullChroma ? 0 : chromaStride)
    this.#chromaCounts = new Uint8Array(this.#color.fullChroma ? 0 : chromaStride)
  }

  async write(block: PixelBlock): Promise<void> {
    if (this.#finished) throw new Error('Cannot write to a finished AVIF encoder')
    throwIfAborted(this.#signal)
    if (
      block.x !== 0 ||
      block.y !== this.#receivedRows ||
      block.width !== this.#width ||
      !Number.isSafeInteger(block.height) ||
      block.height < 1 ||
      block.y + block.height > this.#height ||
      block.format !== this.#format
    ) {
      throw invalidInput('AVIF encoder requires ordered, full-width pixel blocks')
    }
    const rowBytes = this.#width * this.#channels
    if (
      !Number.isSafeInteger(block.stride) ||
      block.stride < rowBytes ||
      block.data.byteLength < block.stride * (block.height - 1) + rowBytes
    ) {
      throw invalidInput('AVIF encoder pixel block data is truncated')
    }
    for (let localRow = 0; localRow < block.height; localRow += 1) {
      if (this.#rgb) this.#appendRgb(block.data, localRow * block.stride)
      else if (this.#color.fullChroma) this.#append444(block.data, localRow * block.stride)
      else this.#appendRow(block.data, localRow * block.stride)
      if (this.#alpha && !this.#alphaTile && !this.#exactAlpha)
        await this.#startExactAlpha(this.#alpha)
      this.#receivedRows += 1
      if (this.#receivedRows - this.#bandTop === 64) this.#finishBand()
    }
  }

  async finish(): Promise<void> {
    if (this.#finished) throw new Error('AVIF encoder is already finished')
    this.#finished = true
    throwIfAborted(this.#signal)
    if (this.#receivedRows !== this.#height) {
      throw invalidInput(`AVIF encoder received ${this.#receivedRows} of ${this.#height} rows`)
    }
    if (!this.#color.fullChroma && (this.#height & 1) === 1 && this.#planes.chromaStride)
      this.#flushChromaRow()
    if (this.#bandTop < this.#height) this.#finishBand()
    let av1: EncodedAv1Item
    if (this.#rgb) {
      av1 = this.#rgb.finish(this.#width, this.#height, this.#color, false)
    } else if (this.#lossy) {
      av1 = this.#finishLossyItem(this.#lossy, this.#quantizer, this.#planes.chromaStride === 0)
    } else {
      this.#padPlanes()
      av1 = new ConstrainedAv1Encoder(this.#planes, await loadEncoderCdfs(0)).finish(
        this.#width,
        this.#height,
        this.#color,
      )
    }
    const alpha = this.#alphaTile
      ? this.#finishLossyItem(this.#alphaTile, this.#alphaQuantizer, true)
      : this.#exactAlpha?.finish(this.#width, this.#height, this.#color, !this.#lossy && !this.#rgb)
    const fileType =
      !this.#color.fullChroma && Math.max(av1.level, alpha?.level ?? 0) <= 13
        ? baselineFileType
        : generalFileType
    const alphaLength = alpha?.bytes.length ?? 0
    const exifPayload = this.#metadata?.exif
      ? concatenate([bytes32(0), this.#metadata.exif])
      : undefined
    const provisionalMetadata = avifMetadata(
      this.#width,
      this.#height,
      0,
      av1,
      alpha,
      this.#planes.chromaStride === 0,
      this.#metadata,
      this.#color,
    )
    const itemOffset = fileType.byteLength + provisionalMetadata.byteLength + 8
    const metadata = avifMetadata(
      this.#width,
      this.#height,
      itemOffset,
      av1,
      alpha,
      this.#planes.chromaStride === 0,
      this.#metadata,
      this.#color,
    )
    const xmp = this.#metadata?.xmp
    const mediaDataLength =
      8 + av1.bytes.length + alphaLength + (exifPayload?.byteLength ?? 0) + (xmp?.byteLength ?? 0)
    await this.#sink.write(fileType)
    await this.#sink.write(metadata)
    await this.#sink.write(bytes32(mediaDataLength))
    await this.#sink.write(ascii('mdat'))
    await this.#sink.write(av1.bytes)
    if (exifPayload) await this.#sink.write(exifPayload)
    if (alpha) await this.#sink.write(alpha.bytes)
    if (xmp) await this.#sink.write(xmp)
  }

  async abort(): Promise<void> {
    this.#finished = true
  }

  #finishLossyItem(tile: Av1LossyTile, quantizer: number, monochrome: boolean): EncodedAv1Item {
    const filters = tile.filters.select()
    const header = frameHeader(
      this.#width,
      this.#height,
      monochrome,
      quantizer,
      filters,
      tile.screenContent,
      tile.adaptiveQuantization,
    )
    return finishAv1Item(
      this.#width,
      this.#height,
      this.#color,
      monochrome,
      concatenate([header, tile.finish()]),
      false,
      Boolean(filters.primary || filters.uvPrimary),
    )
  }

  #appendRow(source: Uint8Array, sourceOffset: number): void {
    const yOffset =
      (this.#lossy ? this.#receivedRows - this.#bandTop + 1 : this.#receivedRows) *
      this.#planes.yStride
    if (this.#planes.chromaStride === 0) {
      this.#planes.y.set(source.subarray(sourceOffset, sourceOffset + this.#width), yOffset)
      this.#planes.y.fill(
        this.#planes.y[yOffset + this.#width - 1] ?? 0,
        yOffset + this.#width,
        yOffset + this.#planes.yStride,
      )
      return
    }
    const alphaOffset = this.#alphaQuantizer ? yOffset : this.#exactRowOffset()
    for (let x = 0; x < this.#width; x += 1) {
      const pixel = sourceOffset + x * this.#channels
      let red: number
      let green: number
      let blue: number
      if (this.#format === 'gray8') {
        red = source[pixel] ?? 0
        green = red
        blue = red
      } else {
        red = source[pixel] ?? 0
        green = source[pixel + 1] ?? 0
        blue = source[pixel + 2] ?? 0
        if (this.#format === 'rgba8') {
          const alpha = source[pixel + 3] ?? 0
          if (this.#background) {
            const inverse = 255 - alpha
            red = Math.round((red * alpha + this.#background[0] * inverse) / 255)
            green = Math.round((green * alpha + this.#background[1] * inverse) / 255)
            blue = Math.round((blue * alpha + this.#background[2] * inverse) / 255)
          } else if (alpha !== 255) {
            this.#writeAlpha(alphaOffset + x, alpha)
          }
        }
      }
      const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue
      this.#planes.y[yOffset + x] = Math.max(0, Math.min(255, Math.round(luma)))
      const chroma = x >> 1
      this.#chromaSumU[chroma] = (this.#chromaSumU[chroma] ?? 0) + 128 + (blue - luma) / 1.8556
      this.#chromaSumV[chroma] = (this.#chromaSumV[chroma] ?? 0) + 128 + (red - luma) / 1.5748
      this.#chromaCounts[chroma] = (this.#chromaCounts[chroma] ?? 0) + 1
    }
    this.#alpha?.fill(
      this.#alpha[alphaOffset + this.#width - 1] ?? 255,
      alphaOffset + this.#width,
      alphaOffset + this.#planes.yStride,
    )
    const last = this.#planes.y[yOffset + this.#width - 1] ?? 0
    this.#planes.y.fill(last, yOffset + this.#width, yOffset + this.#planes.yStride)
    if ((this.#receivedRows & 1) === 1) this.#flushChromaRow()
  }

  #append444(source: Uint8Array, offset: number): void {
    const { y, u, v, yStride } = this.#planes
    const start = (this.#receivedRows - this.#bandTop + 1) * yStride
    const alphaStart = this.#alphaQuantizer ? start : this.#exactRowOffset()
    const end = start + this.#width
    for (let i = start; i < end; i++, offset += this.#channels) {
      let red = source[offset] ?? 0
      let green = source[offset + 1] ?? 0
      let blue = source[offset + 2] ?? 0
      if (this.#channels === 4) {
        const alpha = source[offset + 3] ?? 0
        if (this.#background) {
          const inverse = 255 - alpha
          red = Math.round((red * alpha + this.#background[0] * inverse) / 255)
          green = Math.round((green * alpha + this.#background[1] * inverse) / 255)
          blue = Math.round((blue * alpha + this.#background[2] * inverse) / 255)
        } else if (alpha !== 255) this.#writeAlpha(alphaStart + i - start, alpha)
      }
      const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue
      y[i] = Math.round(luma)
      u[i] = Math.min(255, Math.round(128 + (blue - luma) / 1.8556))
      v[i] = Math.min(255, Math.round(128 + (red - luma) / 1.5748))
    }
    y.fill(y[end - 1] ?? 0, end, start + yStride)
    u.fill(u[end - 1] ?? 0, end, start + yStride)
    v.fill(v[end - 1] ?? 0, end, start + yStride)
    this.#alpha?.fill(
      this.#alpha[alphaStart + this.#width - 1] ?? 255,
      alphaStart + this.#width,
      alphaStart + yStride,
    )
  }

  #appendRgb(source: Uint8Array, offset: number): void {
    const { y, u, v, yStride } = this.#planes
    const start = this.#exactRowOffset()
    const end = start + this.#width
    const step = this.#channels === 1 ? 0 : 1
    for (let i = start; i < end; i++, offset += this.#channels) {
      // AV1's identity matrix stores the components in G, B, R order.
      y[i] = source[offset + step] ?? 0
      u[i] = source[offset + 2 * step] ?? 0
      v[i] = source[offset] ?? 0
    }
    if (this.#channels === 4) {
      let a = offset - this.#width * 4 + 3
      for (let i = start; i < end; i++, a += 4) {
        const alpha = source[a] ?? 0
        if (alpha !== 255) this.#writeAlpha(i, alpha)
      }
    }
    y.fill(y[end - 1] ?? 0, end, start + yStride)
    u.fill(u[end - 1] ?? 0, end, start + yStride)
    v.fill(v[end - 1] ?? 0, end, start + yStride)
    this.#alpha?.fill(this.#alpha[end - 1] ?? 255, end, start + yStride)
  }

  #exactRowOffset(): number {
    return (this.#receivedRows - this.#bandTop + (this.#bandTop ? 4 : 0)) * this.#planes.yStride
  }

  #finishBand(): void {
    const rows = this.#receivedRows - this.#bandTop
    const padded = Math.ceil(rows / 8) * 8
    if (this.#lossy) this.#finishLossyBand(padded)
    if (this.#rgb || this.#exactAlpha) {
      const { y, u, v, yStride } = this.#planes
      if (padded > rows) {
        const end = this.#exactRowOffset()
        for (const plane of this.#rgb ? [y, u, v, this.#alpha] : [this.#alpha]) {
          if (!plane) continue
          for (let i = 0; i < padded - rows; i++)
            plane.copyWithin(end + i * yStride, end - yStride, end)
        }
      }
      this.#rgb?.encodeBand(this.#bandTop, padded)
      this.#exactAlpha?.encodeBand(this.#bandTop, padded)
      this.#alpha?.fill(255, 4 * yStride)
    }
    this.#bandTop += rows
  }

  async #startExactAlpha(alpha: Uint8Array): Promise<void> {
    const yStride = this.#planes.yStride
    this.#exactAlpha = new ConstrainedAv1Encoder(
      {
        y: alpha,
        u: new Uint8Array(0),
        v: new Uint8Array(0),
        yStride,
        yHeight: alpha.length / yStride,
        chromaStride: 0,
        chromaHeight: 0,
      },
      await loadEncoderCdfs(0),
    )
    if (!this.#bandTop) return
    // Save the first nonopaque row while replaying earlier opaque bands.
    const offset = this.#exactRowOffset()
    const first = alpha.slice(offset, offset + yStride)
    alpha.fill(255, offset, offset + yStride)
    for (let top = 0; top < this.#bandTop; top += 64) this.#exactAlpha.encodeBand(top, 64)
    alpha.set(first, offset)
  }

  #writeAlpha(offset: number, value: number): void {
    if (!this.#alpha) {
      // Keep the existing four-byte-per-padded-pixel admission limit for alpha.
      // The new plane starts opaque because all preceding samples were opaque.
      const planeBytes = this.#planes.yStride * this.#paddedHeight
      const workingBytes = planeBytes * 4
      if (workingBytes > this.#maxDecodedBytes) {
        throw limitExceeded(
          `AVIF alpha encoder working set is ${workingBytes} bytes; maxDecodedBytes is ${this.#maxDecodedBytes}`,
        )
      }
      const stride = this.#planes.yStride
      if (this.#createAlphaTile) {
        this.#alpha = new Uint8Array(this.#planes.y.length).fill(255)
        this.#alphaBand = {
          y: this.#alpha,
          u: new Uint8Array(0),
          v: new Uint8Array(0),
          yStride: stride,
          chromaStride: 0,
        }
        this.#alphaTile = this.#createAlphaTile()
        // Earlier bands were opaque. Recreate them with the same bounded
        // buffer when the first nonopaque sample arrives late in the frame.
        for (let top = 0; top < this.#bandTop; top += 64) this.#encodeAlphaBand(top, 64)
      } else this.#alpha = new Uint8Array(stride * Math.min(68, this.#paddedHeight)).fill(255)
    }
    this.#alpha[offset] = value
  }

  #encodeAlphaBand(top: number, rows: number): void {
    const band = this.#alphaBand
    if (!band || !this.#alphaTile) return
    this.#alphaTile.encodeBand(band, top, rows)
    band.y.copyWithin(0, rows * band.yStride, (rows + 1) * band.yStride)
    band.y.fill(255, band.yStride)
  }

  #flushChromaRow(): void {
    const offset =
      (this.#lossy ? this.#chromaRows - (this.#bandTop >> 1) + 1 : this.#chromaRows) *
      this.#planes.chromaStride
    const width = Math.ceil(this.#width / 2)
    for (let x = 0; x < width; x += 1) {
      const count = this.#chromaCounts[x] ?? 0
      if (count === 0) throw invalidInput('AVIF chroma accumulator is empty')
      this.#planes.u[offset + x] = Math.max(
        0,
        Math.min(255, Math.round((this.#chromaSumU[x] ?? 0) / count)),
      )
      this.#planes.v[offset + x] = Math.max(
        0,
        Math.min(255, Math.round((this.#chromaSumV[x] ?? 0) / count)),
      )
    }
    const lastU = this.#planes.u[offset + width - 1] ?? 128
    const lastV = this.#planes.v[offset + width - 1] ?? 128
    this.#planes.u.fill(lastU, offset + width, offset + this.#planes.chromaStride)
    this.#planes.v.fill(lastV, offset + width, offset + this.#planes.chromaStride)
    this.#chromaSumU.fill(0)
    this.#chromaSumV.fill(0)
    this.#chromaCounts.fill(0)
    this.#chromaRows += 1
  }

  #finishLossyBand(rows: number): void {
    const planes = this.#planes
    const valid = Math.min(this.#height - this.#bandTop, rows)
    const pad = (data: Uint8Array, stride: number, count: number, padded: number): void => {
      for (let row = count + 1; row <= padded; row++)
        data.copyWithin(row * stride, count * stride, (count + 1) * stride)
    }
    pad(planes.y, planes.yStride, valid, rows)
    const uvRows = this.#color.fullChroma ? rows : rows >> 1
    if (planes.chromaStride) {
      const uvValid = this.#color.fullChroma ? valid : (valid + 1) >> 1
      pad(planes.u, planes.chromaStride, uvValid, uvRows)
      pad(planes.v, planes.chromaStride, uvValid, uvRows)
    }
    if (this.#alphaBand) {
      pad(this.#alphaBand.y, planes.yStride, valid, rows)
      this.#encodeAlphaBand(this.#bandTop, rows)
    }
    this.#lossy?.encodeBand(planes, this.#bandTop, rows)
    planes.y.copyWithin(0, rows * planes.yStride, (rows + 1) * planes.yStride)
    const chromaEnd = uvRows * planes.chromaStride
    planes.u.copyWithin(0, chromaEnd, chromaEnd + planes.chromaStride)
    planes.v.copyWithin(0, chromaEnd, chromaEnd + planes.chromaStride)
  }

  #padPlanes(): void {
    const lastY = (this.#height - 1) * this.#planes.yStride
    for (let row = this.#height; row < this.#planes.yHeight; row += 1) {
      this.#planes.y.set(
        this.#planes.y.subarray(lastY, lastY + this.#planes.yStride),
        row * this.#planes.yStride,
      )
    }
    const lastChroma = (this.#chromaRows - 1) * this.#planes.chromaStride
    for (let row = this.#chromaRows; row < this.#planes.chromaHeight; row += 1) {
      const target = row * this.#planes.chromaStride
      this.#planes.u.set(
        this.#planes.u.subarray(lastChroma, lastChroma + this.#planes.chromaStride),
        target,
      )
      this.#planes.v.set(
        this.#planes.v.subarray(lastChroma, lastChroma + this.#planes.chromaStride),
        target,
      )
    }
  }
}

const createEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
  options: Readonly<AvifEncodeOptions>,
  color: Readonly<AvifInternalColorConfiguration> = defaultColorConfiguration,
): Promise<ImageEncoder> => {
  const q = options.lossless ? 0 : quantizerForQuality(options.quality ?? 72)
  const alphaDefaults =
    q &&
    options.alpha !== undefined &&
    request.pixelFormat === 'rgba8' &&
    options.background === undefined
      ? await loadEncoderCdfs(quantizerContext(quantizerForQuality(options.alpha)))
      : undefined
  return new AvifEncoder(
    sink,
    request,
    options,
    q,
    await loadEncoderCdfs(quantizerContext(q)),
    alphaDefaults,
    color,
  )
}

export const createAvifEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
): Promise<ImageEncoder> => createEncoder(sink, request, resolveOptions(request.options))

export const createAvifEncoderWithColorConfiguration = async (
  sink: ImageSink,
  request: EncodeRequest,
  color: Readonly<AvifInternalColorConfiguration>,
): Promise<ImageEncoder> =>
  createEncoder(
    sink,
    request,
    { lossless: true, ...resolveOptions(request.options) },
    Object.freeze({ ...color }),
  )
