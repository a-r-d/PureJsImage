import { encodedGainMap } from '../gain-map-pipeline.ts'
import { throwIfAborted } from '../abort.ts'
import type { EncodeRequest, ImageEncoder } from '../codec.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../errors.ts'
import { defaultImageLimits, type ImageLimits, validateImageDimensions } from '../limits.ts'
import { exifOrientation, normalizeExifOrientation } from '../metadata.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import { inspectIccProfile, structuredIccColor } from './icc.ts'
import {
  acceptsJpegXlColorSemantics,
  isUntaggedJpegXlColorSemantics,
} from './jpegxl-color-semantics.ts'
import {
  defaultJpegXlWeightedPredictor,
  type JpegXlAnimationHeader,
  type JpegXlModularNode,
  JpegXlWeightedPredictor,
  smoothSqueezeTendency,
} from './jpegxl-decode.ts'
import {
  allocateJpegXlArray,
  copyJpegXlArray,
  JpegXlEncoderMemory,
  jpegXlPartsByteLength,
  withJpegXlMemory,
  withJpegXlMemoryAsync,
} from './jpegxl-encoder-memory.ts'
import {
  invalidJpegXlInput,
  isJpegXlLimitExceeded as isLimitExceeded,
  rethrowJpegXlNonLimitError,
} from './jpegxl-errors.ts'
import { findFlatScreenshotPatches, hasFlatScreenshotBackground } from './jpegxl-flat-patches.ts'
import { encodeJpegXlIccCommands } from './jpegxl-icc.ts'
import { type JpegXlLimits, resolveJpegXlLimits } from './jpegxl-limits.ts'
import {
  applyJpegXlModularRct as applyModularRct,
  chooseJpegXlModularRct,
} from './jpegxl-modular-rct.ts'
import { learnJpegXlModularTree } from './jpegxl-modular-tree.ts'
import { openJpegXlTileWorkers, type JpegXlTileWorkers } from './jpegxl-parallel-encode.ts'
import {
  encodeJpegXlVarDct8Async,
  type JpegXlForwardFrameOptions,
  jpegXlVarDctColorBits,
} from './jpegxl-vardct-encode.ts'

export class JpegXlBitWriter {
  #bytes: Uint8Array<ArrayBuffer>
  readonly memory: JpegXlEncoderMemory | undefined
  readonly #scope: JpegXlEncoderMemory['currentScope'] | undefined
  readonly outputLimit: number
  constructor(memory?: JpegXlEncoderMemory, outputLimit = memory?.outputLimit ?? 134_217_728) {
    if (!Number.isSafeInteger(outputLimit) || outputLimit < 1)
      throw limitExceeded('JPEG XL encoded output exceeds maxOutputBytes')
    this.outputLimit = outputLimit
    this.memory = memory
    this.#scope = memory?.currentScope
    this.#bytes = allocateJpegXlArray(memory, Uint8Array, Math.min(256, Math.max(1, outputLimit)))
  }
  #bitPosition = 0
  #finished: Uint8Array | undefined

  get bitPosition(): number {
    return this.#bitPosition
  }

  /** Append an exact entropy section without introducing byte padding. */
  writeEncodedBits(bytes: Uint8Array, bitCount: number): void {
    if (!Number.isSafeInteger(bitCount) || bitCount < 0 || bitCount > bytes.length * 8)
      throw invalidJpegXlInput('encoded bit extent is invalid')
    this.#ensure(this.#bitPosition + bitCount)
    const wholeBytes = Math.floor(bitCount / 8)
    for (let index = 0; index < wholeBytes; index++) this.writeBits(bytes[index] ?? 0, 8)
    const remaining = bitCount & 7
    if (remaining !== 0)
      this.writeBits((bytes[wholeBytes] ?? 0) & ((1 << remaining) - 1), remaining)
  }

  writeBits(value: number, count: number): void {
    if (
      !Number.isSafeInteger(value) ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      count > 32 ||
      value < 0 ||
      value >= (count < 31 ? 1 << count : 2 ** count)
    ) {
      throw invalidJpegXlInput('output bit field is invalid')
    }
    this.#ensure(this.#bitPosition + count)
    if (count === 0) return
    const bitOffset = this.#bitPosition & 7
    const byteOffset = this.#bitPosition >>> 3
    const shifted = value << bitOffset
    const bits = count + bitOffset
    this.#bytes[byteOffset] = (this.#bytes[byteOffset] ?? 0) | (shifted & 255)
    if (bits > 8) this.#bytes[byteOffset + 1] = (shifted >>> 8) & 255
    if (bits > 16) this.#bytes[byteOffset + 2] = (shifted >>> 16) & 255
    if (bits > 24) this.#bytes[byteOffset + 3] = shifted >>> 24
    if (bits > 32) this.#bytes[byteOffset + 4] = value >>> (32 - bitOffset)
    this.#bitPosition += count
  }

  alignToByte(): void {
    const padding = (8 - (this.#bitPosition & 7)) & 7
    if (padding !== 0) this.writeBits(0, padding)
  }

  finish(): Uint8Array {
    if (this.#finished) return this.#finished
    this.alignToByte()
    const output = allocateJpegXlArray(this.memory, Uint8Array, this.#bitPosition >>> 3)
    output.set(this.#bytes.subarray(0, output.length))
    this.memory?.release(this.#bytes)
    this.#bytes = output
    this.#finished = output
    return output
  }

  #ensure(bits: number): void {
    const bytes = Math.ceil(bits / 8)
    if (bytes <= this.#bytes.length) return
    if (this.#finished) throw invalidJpegXlInput('bit writer is finished')
    if (bytes > this.outputLimit)
      throw limitExceeded('JPEG XL encoded output exceeds maxOutputBytes')
    let length = this.#bytes.length
    while (length < bytes) length *= 2
    length = Math.min(length, this.outputLimit)
    const grown = this.memory
      ? this.memory.allocate(Uint8Array, length, this.#scope)
      : new Uint8Array(length)
    grown.set(this.#bytes)
    this.memory?.release(this.#bytes)
    this.#bytes = grown
  }
}

export const writeU32 = (
  writer: JpegXlBitWriter,
  value: number,
  distributions: readonly (
    | { readonly value: number }
    | { readonly bits: number; readonly offset: number }
  )[],
): void => {
  for (let selector = 0; selector < distributions.length; selector += 1) {
    const distribution = distributions[selector]
    if (!distribution) continue
    if ('value' in distribution) {
      if (distribution.value !== value) continue
      writer.writeBits(selector, 2)
      return
    }
    const encoded = value - distribution.offset
    if (encoded < 0 || encoded >= 2 ** distribution.bits) continue
    writer.writeBits(selector, 2)
    writer.writeBits(encoded, distribution.bits)
    return
  }
  throw invalidJpegXlInput('output integer is outside its distribution')
}

export const jpegXlSectionSizeDistribution: Parameters<typeof writeU32>[2] = [
  { bits: 10, offset: 0 },
  { bits: 14, offset: 1024 },
  { bits: 22, offset: 17408 },
  { bits: 30, offset: 4211712 },
]
export const jpegXlFrameSizeDistribution: Parameters<typeof writeU32>[2] = [
  { bits: 8, offset: 0 },
  { bits: 11, offset: 256 },
  { bits: 14, offset: 2304 },
  { bits: 30, offset: 18688 },
]
export const jpegXlZeroToThreeDistribution: Parameters<typeof writeU32>[2] = [
  { value: 0 },
  { value: 1 },
  { value: 2 },
  { value: 3 },
]
export const jpegXlBlendModeDistribution: Parameters<typeof writeU32>[2] = [
  { value: 0 },
  { value: 1 },
  { value: 2 },
  { bits: 2, offset: 3 },
]
export const jpegXlUpsamplingDistribution: Parameters<typeof writeU32>[2] = [
  { value: 1 },
  { value: 2 },
  { value: 4 },
  { value: 8 },
]
export const jpegXlModularChannelDistribution: Parameters<typeof writeU32>[2] = [
  { bits: 3, offset: 0 },
  { bits: 6, offset: 8 },
  { bits: 10, offset: 72 },
  { bits: 13, offset: 1096 },
]
export const jpegXlNameLengthDistribution: Parameters<typeof writeU32>[2] = [
  { value: 0 },
  { bits: 4, offset: 0 },
  { bits: 5, offset: 16 },
  { bits: 10, offset: 48 },
]
export const jpegXlExtraChannelCountDistribution: Parameters<typeof writeU32>[2] = [
  { value: 0 },
  { value: 1 },
  { bits: 4, offset: 2 },
  { bits: 12, offset: 1 },
]
export const jpegXlDimensionDistribution: Parameters<typeof writeU32>[2] = [
  { bits: 9, offset: 1 },
  { bits: 13, offset: 1 },
  { bits: 18, offset: 1 },
  { bits: 30, offset: 1 },
]
export const jpegXlAnimationLoopsDistribution: Parameters<typeof writeU32>[2] = [
  { value: 0 },
  { bits: 3, offset: 0 },
  { bits: 16, offset: 0 },
  { bits: 32, offset: 0 },
]
export const jpegXlAnimationNumeratorDistribution: Parameters<typeof writeU32>[2] = [
  { value: 100 },
  { value: 1000 },
  { bits: 10, offset: 1 },
  { bits: 30, offset: 1 },
]
export const jpegXlAnimationDenominatorDistribution: Parameters<typeof writeU32>[2] = [
  { value: 1 },
  { value: 1001 },
  { bits: 8, offset: 1 },
  { bits: 10, offset: 1 },
]
export const jpegXlBitDepthDistribution: Parameters<typeof writeU32>[2] = [
  { value: 8 },
  { value: 10 },
  { value: 12 },
  { bits: 6, offset: 1 },
]
export const jpegXlAlphaDimensionShiftDistribution: Parameters<typeof writeU32>[2] = [
  { value: 0 },
  { value: 3 },
  { value: 4 },
  { bits: 3, offset: 1 },
]

const writeZeroU64 = (writer: JpegXlBitWriter): void => writer.writeBits(0, 2)

export const writeU64 = (writer: JpegXlBitWriter, value: number): void => {
  if (value === 0) writer.writeBits(0, 2)
  else if (value <= 16) {
    writer.writeBits(1, 2)
    writer.writeBits(value - 1, 4)
  } else if (value <= 272) {
    writer.writeBits(2, 2)
    writer.writeBits(value - 17, 8)
  } else {
    writer.writeBits(3, 2)
    writer.writeBits(value % 4096, 12)
    value = Math.floor(value / 4096)
    while (value > 0) {
      writer.writeBits(1, 1)
      writer.writeBits(value % 256, 8)
      value = Math.floor(value / 256)
    }
    writer.writeBits(0, 1)
  }
}

const writeDimension = (writer: JpegXlBitWriter, dimension: number): void =>
  writeU32(writer, dimension, jpegXlDimensionDistribution)

type JpegXlSampleBitDepth = 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16
type JpegXlLosslessEffort = 1 | 3 | 5 | 7 | 9

interface ModularGroupSearchEvidence {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly effort: JpegXlLosslessEffort
  readonly rct: boolean
  readonly predictors: readonly number[]
  readonly entropy: 'ans'
  readonly contextModel: 'channel' | 'gradient' | 'learned'
  readonly lz77: boolean
  readonly plainBytes: number
  readonly lz77Bytes?: number
  readonly selectedBytes: number
  readonly palette: 'none' | 'ordinary' | 'delta' | 'scalar'
  readonly squeeze: boolean
  readonly squeezeProbe?: Readonly<{
    rawBytes: number
    squeezeBytes: number
    selected: boolean
  }>
  readonly candidates: readonly Readonly<{
    tool: 'raw' | 'palette' | 'delta-palette' | 'squeeze' | 'scalar-palette'
    bytes: number
  }>[]
}

interface ResolvedJpegXlEncodeOptions {
  readonly workers?: JpegXlTileWorkers
  readonly maxWorkingBytes?: number
  readonly maxOutputBytes?: number
  readonly mode: 'lossless' | 'lossy'
  readonly distance: number
  readonly progressive: boolean
  readonly effort: JpegXlLosslessEffort
  readonly container: boolean
  readonly codestreamLevel: 5 | 10
  readonly sampleBitDepth: JpegXlSampleBitDepth
  readonly alphaBitDepth?: JpegXlSampleBitDepth
  readonly orientation: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
  readonly colorSemantics: PixelColorSemantics
  /** A kept ICC profile's stream commands, written in the image header instead of structured color. */
  readonly iccCommands?: Uint8Array
  readonly toneMapping: Readonly<{
    intensityTarget: number
    minNits: number
    relativeToMaxDisplay: boolean
    linearBelow: number
  }>
  readonly intrinsicSize?: Readonly<{ width: number; height: number }>
}

export const writePositiveF16 = (writer: JpegXlBitWriter, value: number): void => {
  if (value === 0) {
    writer.writeBits(0, 16)
    return
  }
  const exponent = Math.floor(Math.log2(value))
  const encoded =
    exponent < -14
      ? Math.round(value * 2 ** 24)
      : (exponent + 15) * 1024 + Math.round((value / 2 ** exponent - 1) * 1024)
  if (encoded <= 0 || encoded >= 0x7c00)
    throw invalidJpegXlInput('tone mapping value is outside finite positive half precision')
  writer.writeBits(encoded, 16)
}

const enumDistribution = [
  { value: 0 },
  { value: 1 },
  { bits: 4, offset: 2 },
  { bits: 6, offset: 18 },
] as const

const writeEnum = (writer: JpegXlBitWriter, value: number): void =>
  writeU32(writer, value, enumDistribution)

const writeChromaticity = (
  writer: JpegXlBitWriter,
  point: Readonly<{ x: number; y: number }>,
): void => {
  for (const coordinate of [point.x, point.y]) {
    const integer = Math.round(coordinate * 1_000_000)
    const packed = integer < 0 ? -integer * 2 - 1 : integer * 2
    writeU32(writer, packed, [
      { bits: 19, offset: 0 },
      { bits: 19, offset: 524_288 },
      { bits: 20, offset: 1_048_576 },
      { bits: 21, offset: 2_097_152 },
    ])
  }
}

export const writeColorEncoding = (
  writer: JpegXlBitWriter,
  semantics: PixelColorSemantics,
): void => {
  const allDefault =
    semantics.family === 'rgb' &&
    semantics.primaries === 'srgb' &&
    semantics.transfer.kind === 'srgb' &&
    semantics.renderingIntent === 'relative' &&
    semantics.chromaticities === undefined
  writer.writeBits(allDefault ? 1 : 0, 1)
  if (allDefault) return
  writer.writeBits(0, 1)
  writeEnum(writer, semantics.family === 'gray' ? 1 : 0)
  const coordinates = semantics.chromaticities
  writeEnum(writer, coordinates === undefined ? 1 : 2)
  if (coordinates) writeChromaticity(writer, coordinates.whitePoint)
  if (semantics.family === 'rgb') {
    writeEnum(
      writer,
      coordinates?.primaries
        ? 2
        : semantics.primaries === 'srgb'
          ? 1
          : semantics.primaries === 'rec2020'
            ? 9
            : 11,
    )
  }
  if (coordinates?.primaries)
    for (const point of coordinates.primaries) writeChromaticity(writer, point)
  if (semantics.transfer.kind === 'gamma') {
    writer.writeBits(1, 1)
    const encoded = Math.round(10_000_000 / semantics.transfer.exponent)
    writer.writeBits(encoded, 24)
  } else {
    writer.writeBits(0, 1)
    writeEnum(
      writer,
      semantics.transfer.kind === 'linear'
        ? 8
        : semantics.transfer.kind === 'pq'
          ? 16
          : semantics.transfer.kind === 'hlg'
            ? 18
            : semantics.transfer.kind === 'bt709'
              ? 1
              : 13,
    )
  }
  const intent = semantics.renderingIntent
  writeEnum(
    writer,
    intent === 'perceptual' ? 0 : intent === 'saturation' ? 2 : intent === 'absolute' ? 3 : 1,
  )
}

const writeBitDepth = (writer: JpegXlBitWriter, bitDepth: JpegXlSampleBitDepth): void => {
  writer.writeBits(0, 1)
  writeU32(writer, bitDepth, jpegXlBitDepthDistribution)
}

const writeName = (writer: JpegXlBitWriter): void =>
  writeU32(writer, 0, jpegXlNameLengthDistribution)

const nextHuffmanKey = (key: number, length: number): number => {
  let step = 2 ** (length - 1)
  while ((key & step) !== 0) step >>>= 1
  return (key & (step - 1)) + step
}

const writeVarUint16 = (writer: JpegXlBitWriter, value: number): void => {
  if (value === 0) {
    writer.writeBits(0, 1)
    return
  }
  writer.writeBits(1, 1)
  if (value === 1) {
    writer.writeBits(0, 4)
    return
  }
  const bits = Math.floor(Math.log2(value))
  if (bits > 15) throw invalidJpegXlInput('prefix alphabet is too large')
  writer.writeBits(bits, 4)
  writer.writeBits(value - 2 ** bits, bits)
}

const codeLengthStatic = new Map<number, Readonly<{ key: number; bits: number }>>([
  [0, Object.freeze({ key: 0, bits: 2 })],
  [1, Object.freeze({ key: 7, bits: 4 })],
  [4, Object.freeze({ key: 1, bits: 2 })],
  [5, Object.freeze({ key: 15, bits: 4 })],
])

const writeCodeLengthStaticSymbol = (writer: JpegXlBitWriter, symbol: 0 | 1 | 4 | 5): void => {
  const code = codeLengthStatic.get(symbol)
  if (!code) throw invalidJpegXlInput('code-length symbol is unavailable')
  writer.writeBits(code.key, code.bits)
}

export interface PrefixEncoding {
  readonly keys: Uint16Array
  readonly lengths: Uint8Array
  readonly singleSymbol?: number
}

const writeEntropyHeader = (
  writer: JpegXlBitWriter,
  contexts: number,
  alphabetSize: number,
): void => {
  writer.writeBits(0, 1)
  if (contexts > 1) {
    writer.writeBits(1, 1)
    writer.writeBits(0, 2)
  }
  writer.writeBits(1, 1)
  writer.writeBits(8, 4)
  writer.writeBits(0, 4)
  writer.writeBits(0, 4)
  writeVarUint16(writer, alphabetSize - 1)
}

const canonicalEncoding = (lengths: Uint8Array, memory?: JpegXlEncoderMemory): PrefixEncoding => {
  return withJpegXlMemory(memory, () => {
    const keys = allocateJpegXlArray(memory, Uint16Array, lengths.length)
    const maximumBits = lengths.reduce((maximum, length) => Math.max(maximum, length), 0)
    let key = 0
    for (let bits = 1; bits <= maximumBits; bits += 1) {
      for (let symbol = 0; symbol < lengths.length; symbol += 1) {
        if (lengths[symbol] !== bits) continue
        keys[symbol] = key
        key = nextHuffmanKey(key, bits)
      }
    }
    return Object.freeze({ keys, lengths })
  })
}

const validateHybridValue = (value: number): void => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw invalidJpegXlInput('Modular residual is outside the supported encoder range')
  }
}

const hybridToken = (value: number): number => {
  validateHybridValue(value)
  return value < 256 ? value : 248 + (31 - Math.clz32(value))
}

export const writeHybridUint = (
  writer: JpegXlBitWriter,
  value: number,
  encoding: Readonly<PrefixEncoding>,
): void => {
  const token = hybridToken(value)
  const length = encoding.lengths[token]
  const key = encoding.keys[token]
  if (
    length === undefined ||
    key === undefined ||
    (length === 0 && encoding.singleSymbol !== token)
  ) {
    throw invalidJpegXlInput('Modular entropy token is missing from its prefix code')
  }
  writer.writeBits(key, length)
  if (value >= 256) {
    const extraBits = token - 248
    writer.writeBits(value - 2 ** extraBits, extraBits)
  }
}

export const packSigned = (value: number): number => (value < 0 ? -2 * value - 1 : 2 * value)

export const writeModularTree = (writer: JpegXlBitWriter, predictor = 1): void => {
  const memory = writer.memory
  withJpegXlMemory(memory, () => {
    if (!Number.isSafeInteger(predictor) || predictor < 0 || predictor > 13) {
      throw invalidJpegXlInput('Modular predictor is invalid')
    }
    const frequencies = allocateJpegXlArray(memory, Uint32Array, Math.max(2, predictor + 1))
    frequencies[0] = predictor === 0 ? 5 : 4
    if (predictor !== 0) frequencies[predictor] = 1
    const encoding = writePrefixCode(writer, 6, frequencies)
    for (const symbol of [0, predictor, 0, 0, 0]) writeHybridUint(writer, symbol, encoding)
  })
}

const huffmanLengths = (
  frequencies: Uint32Array,
  memory?: JpegXlEncoderMemory,
): Uint8Array | undefined => {
  return withJpegXlMemory(memory, () => {
    interface Node {
      readonly weight: number
      readonly minimumSymbol: number
      readonly symbol?: number
      readonly left?: Node
      readonly right?: Node
    }
    const nodes: Node[] = []
    for (let symbol = 0; symbol < frequencies.length; symbol += 1) {
      const weight = frequencies[symbol] ?? 0
      if (weight > 0) nodes.push({ weight, minimumSymbol: symbol, symbol })
    }
    if (nodes.length < 2) return undefined
    while (nodes.length > 1) {
      nodes.sort(
        (left, right) => left.weight - right.weight || left.minimumSymbol - right.minimumSymbol,
      )
      const left = nodes.shift()
      const right = nodes.shift()
      if (!left || !right) throw invalidJpegXlInput('Huffman tree is incomplete')
      nodes.push({
        weight: left.weight + right.weight,
        minimumSymbol: Math.min(left.minimumSymbol, right.minimumSymbol),
        left,
        right,
      })
    }
    const lengths = allocateJpegXlArray(memory, Uint8Array, frequencies.length)
    let tooDeep = false
    const visit = (node: Readonly<Node>, depth: number): void => {
      if (node.symbol !== undefined) {
        if (depth > 15) {
          tooDeep = true
          return
        }
        lengths[node.symbol] = depth
        return
      }
      if (!node.left || !node.right) throw invalidJpegXlInput('Huffman node is incomplete')
      visit(node.left, depth + 1)
      visit(node.right, depth + 1)
    }
    visit(nodes[0] as Node, 0)
    return tooDeep ? undefined : lengths
  })
}

const codeLengthOrder = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15]

const codeLengthEncoding = (memory?: JpegXlEncoderMemory): PrefixEncoding => {
  return withJpegXlMemory(memory, () => {
    const lengths = allocateJpegXlArray(memory, Uint8Array, 18)
    for (let index = 0; index < codeLengthOrder.length; index += 1) {
      const symbol = codeLengthOrder[index]
      if (symbol === undefined) throw invalidJpegXlInput('code-length order is incomplete')
      lengths[symbol] = index < 14 ? 4 : 5
    }
    return canonicalEncoding(lengths, memory)
  })
}

const writeComplexHuffmanCode = (writer: JpegXlBitWriter, lengths: Uint8Array): void => {
  const memory = writer.memory
  withJpegXlMemory(memory, () => {
    writer.writeBits(0, 2)
    for (let index = 0; index < codeLengthOrder.length; index += 1) {
      writeCodeLengthStaticSymbol(writer, index < 14 ? 4 : 5)
    }
    const encoding = codeLengthEncoding(memory)
    for (const length of lengths) {
      writer.writeBits(encoding.keys[length] ?? 0, encoding.lengths[length] ?? 0)
    }
  })
}

const writeSimpleHuffmanCode = (
  writer: JpegXlBitWriter,
  alphabetSize: number,
  symbols: readonly number[],
  frequencies: Uint32Array,
): PrefixEncoding => {
  const memory = writer.memory
  return withJpegXlMemory(memory, () => {
    writer.writeBits(1, 2)
    writer.writeBits(symbols.length - 1, 2)
    const symbolBits = Math.ceil(Math.log2(alphabetSize))
    const ordered =
      symbols.length === 3
        ? [
            [...symbols].sort(
              (left, right) => (frequencies[right] ?? 0) - (frequencies[left] ?? 0) || left - right,
            )[0] ?? 0,
            ...[...symbols]
              .sort(
                (left, right) =>
                  (frequencies[right] ?? 0) - (frequencies[left] ?? 0) || left - right,
              )
              .slice(1)
              .sort((left, right) => left - right),
          ]
        : [...symbols]
    for (const symbol of ordered) writer.writeBits(symbol, symbolBits)
    if (symbols.length === 4) writer.writeBits(0, 1)
    const lengths = allocateJpegXlArray(memory, Uint8Array, alphabetSize)
    if (symbols.length === 1) {
      lengths[ordered[0] ?? 0] = 0
    } else if (symbols.length === 2) {
      for (const symbol of [...ordered].sort((left, right) => left - right)) lengths[symbol] = 1
    } else if (symbols.length === 3) {
      lengths[ordered[0] ?? 0] = 1
      lengths[ordered[1] ?? 0] = 2
      lengths[ordered[2] ?? 0] = 2
    } else {
      for (const symbol of [...ordered].sort((left, right) => left - right)) lengths[symbol] = 2
    }
    const encoding = canonicalEncoding(lengths, memory)
    return symbols.length === 1
      ? Object.freeze({ ...encoding, singleSymbol: ordered[0] ?? 0 })
      : encoding
  })
}

const prefixAlphabetSize = (frequencies: Uint32Array): number => {
  let maximumSymbol = frequencies.length - 1
  while (maximumSymbol > 0 && frequencies[maximumSymbol] === 0) maximumSymbol -= 1
  return maximumSymbol + 1
}

const writePrefixHistogram = (
  writer: JpegXlBitWriter,
  frequencies: Uint32Array,
): PrefixEncoding => {
  const memory = writer.memory
  return withJpegXlMemory(memory, () => {
    const alphabetSize = prefixAlphabetSize(frequencies)
    if (alphabetSize === 1) {
      return Object.freeze({
        keys: allocateJpegXlArray(memory, Uint16Array, 1),
        lengths: copyJpegXlArray(memory, Uint8Array, [0]),
        singleSymbol: 0,
      })
    }
    const symbols: number[] = []
    for (let symbol = 0; symbol < alphabetSize; symbol += 1) {
      if ((frequencies[symbol] ?? 0) > 0) symbols.push(symbol)
    }
    if (symbols.length <= 4) {
      return writeSimpleHuffmanCode(writer, alphabetSize, symbols, frequencies)
    }
    let lengths = huffmanLengths(frequencies.subarray(0, alphabetSize), memory)
    if (!lengths) {
      const weights = copyJpegXlArray(memory, Uint32Array, frequencies.subarray(0, alphabetSize))
      let maximum = 0
      let total = 0
      for (const weight of weights) {
        maximum = Math.max(maximum, weight)
        total += weight
      }
      // Keep frequent symbols short when rare tails exceed the 15-bit limit.
      // Raising only nonzero weights eventually gives a balanced legal tree.
      let floor = Math.max(1, Math.floor(total / 32_768))
      while (!lengths) {
        for (let symbol = 0; symbol < weights.length; symbol++) {
          const frequency = frequencies[symbol] ?? 0
          weights[symbol] = frequency === 0 ? 0 : Math.max(frequency, floor)
        }
        lengths = huffmanLengths(weights, memory)
        if (!lengths && floor === maximum)
          throw invalidJpegXlInput('bounded Huffman tree is unavailable')
        floor = Math.min(maximum, floor * 2)
      }
    }
    writeComplexHuffmanCode(writer, lengths)
    return canonicalEncoding(lengths, memory)
  })
}

export const writePrefixCode = (
  writer: JpegXlBitWriter,
  contexts: number,
  frequencies: Uint32Array,
): PrefixEncoding => {
  writeEntropyHeader(writer, contexts, prefixAlphabetSize(frequencies))
  return writePrefixHistogram(writer, frequencies)
}

const writeChannelPrefixCode = (
  writer: JpegXlBitWriter,
  contextToChannel: Uint8Array,
  frequencies: readonly Uint32Array[],
): readonly PrefixEncoding[] => {
  writer.writeBits(0, 1)
  if (contextToChannel.length > 1) {
    const channelBits = Math.ceil(Math.log2(frequencies.length))
    writer.writeBits(1, 1)
    writer.writeBits(channelBits, 2)
    for (const channel of contextToChannel) writer.writeBits(channel, channelBits)
  }
  writer.writeBits(1, 1)
  for (let channel = 0; channel < frequencies.length; channel++) {
    writer.writeBits(8, 4)
    writer.writeBits(0, 4)
    writer.writeBits(0, 4)
  }
  // The format places all alphabet sizes before any of the prefix codes.
  for (const counts of frequencies) writeVarUint16(writer, prefixAlphabetSize(counts) - 1)
  return Object.freeze(frequencies.map((counts) => writePrefixHistogram(writer, counts)))
}

export interface HybridUintEncoding {
  readonly splitExponent: number
  readonly msbInToken: number
  readonly lsbInToken: number
}

export const encodeHybridUintPacked = (
  value: number,
  config: Readonly<HybridUintEncoding>,
): number => {
  validateHybridValue(value)
  const { splitExponent, lsbInToken, msbInToken } = config
  const splitToken = 1 << splitExponent
  if (value < splitToken) return value
  const low = value & ((1 << lsbInToken) - 1)
  const shifted = value >>> lsbInToken
  const extraBitCount = 31 - Math.clz32(shifted) - msbInToken
  const high = shifted >>> extraBitCount
  const tokenBits = msbInToken + lsbInToken
  const token =
    splitToken +
    ((extraBitCount + tokenBits - splitExponent) << tokenBits) +
    ((high - (1 << msbInToken)) << lsbInToken) +
    low
  const extraBits = shifted & ((1 << extraBitCount) - 1)
  return token + extraBitCount * 256 + extraBits * 8_192
}

export const hybridTokenForEncoding = (
  value: number,
  config: Readonly<HybridUintEncoding>,
): number => encodeHybridUintPacked(value, config) & 255

const writeVarUint8 = (writer: JpegXlBitWriter, value: number): void => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 255) {
    throw invalidJpegXlInput('ANS histogram integer is invalid')
  }
  if (value === 0) {
    writer.writeBits(0, 1)
    return
  }
  writer.writeBits(1, 1)
  if (value === 1) {
    writer.writeBits(0, 3)
    return
  }
  const bits = Math.floor(Math.log2(value))
  writer.writeBits(bits, 3)
  writer.writeBits(value - 2 ** bits, bits)
}

const histogramLogCodes = new Map<
  number,
  Readonly<{ readonly key: number; readonly bits: number }>
>([
  [-1, Object.freeze({ key: 17, bits: 5 })],
  [0, Object.freeze({ key: 11, bits: 4 })],
  [1, Object.freeze({ key: 15, bits: 4 })],
  [2, Object.freeze({ key: 3, bits: 4 })],
  [3, Object.freeze({ key: 9, bits: 4 })],
  [4, Object.freeze({ key: 7, bits: 4 })],
  [5, Object.freeze({ key: 4, bits: 3 })],
  [6, Object.freeze({ key: 2, bits: 3 })],
  [7, Object.freeze({ key: 5, bits: 3 })],
  [8, Object.freeze({ key: 6, bits: 3 })],
  [9, Object.freeze({ key: 0, bits: 3 })],
  [10, Object.freeze({ key: 33, bits: 6 })],
  [11, Object.freeze({ key: 1, bits: 7 })],
  [12, Object.freeze({ key: 65, bits: 7 })],
])

const normalizedAnsFrequencies = (
  counts: Uint32Array,
  memory?: JpegXlEncoderMemory,
): Uint16Array => {
  return withJpegXlMemory(memory, () => {
    let maximumSymbol = counts.length - 1
    while (maximumSymbol > 0 && counts[maximumSymbol] === 0) maximumSymbol -= 1
    const output = allocateJpegXlArray(memory, Uint16Array, Math.max(3, maximumSymbol + 1))
    const present: number[] = []
    let total = 0
    let omitted = 0
    for (let symbol = 0; symbol <= maximumSymbol; symbol += 1) {
      const count = counts[symbol] ?? 0
      if (count === 0) continue
      present.push(symbol)
      total += count
      if (count > (counts[omitted] ?? 0)) omitted = symbol
    }
    if (present.length === 0) {
      output[0] = 4_096
      return output
    }
    if (present.length === 1) {
      output[present[0] ?? 0] = 4_096
      return output
    }
    if (present.length === 2) {
      const first = present[0] ?? 0
      const frequency = Math.max(
        1,
        Math.min(4_095, Math.round(((counts[first] ?? 0) * 4_096) / total)),
      )
      output[first] = frequency
      output[present[1] ?? 0] = 4_096 - frequency
      return output
    }
    let assigned = 0
    for (const symbol of present) {
      const frequency = Math.max(1, Math.floor(((counts[symbol] ?? 0) * 4_096) / total))
      output[symbol] = frequency
      assigned += frequency
    }
    if (assigned > 4_096) {
      let excess = assigned - 4_096
      const omittedAvailable = Math.max(0, (output[omitted] ?? 0) - 1)
      const omittedReduction = Math.min(omittedAvailable, excess)
      output[omitted] = (output[omitted] ?? 0) - omittedReduction
      excess -= omittedReduction
      for (const symbol of present) {
        if (symbol === omitted || excess === 0) continue
        const available = Math.max(0, (output[symbol] ?? 0) - 1)
        const reduction = Math.min(available, excess)
        output[symbol] = (output[symbol] ?? 0) - reduction
        excess -= reduction
      }
      if (excess !== 0) throw invalidJpegXlInput('ANS histogram cannot be normalized')
    } else {
      output[omitted] = (output[omitted] ?? 0) + 4_096 - assigned
    }
    for (const symbol of present) {
      if (symbol === omitted || (output[symbol] ?? 0) < 2_048) continue
      const excess = (output[symbol] ?? 0) - 2_047
      output[symbol] = 2_047
      output[omitted] = (output[omitted] ?? 0) + excess
    }
    return output
  })
}

const writeAnsHistogram = (writer: JpegXlBitWriter, frequencies: Uint16Array): Uint16Array => {
  const memory = writer.memory
  return withJpegXlMemory(memory, () => {
    const symbols: number[] = []
    for (let symbol = 0; symbol < frequencies.length; symbol += 1) {
      if ((frequencies[symbol] ?? 0) !== 0) symbols.push(symbol)
    }
    if (symbols.length <= 2) {
      writer.writeBits(1, 1)
      writer.writeBits(symbols.length - 1, 1)
      for (const symbol of symbols) writeVarUint8(writer, symbol)
      if (symbols.length === 2) writer.writeBits(frequencies[symbols[0] ?? 0] ?? 0, 12)
      return frequencies
    }
    writer.writeBits(0, 1)
    writer.writeBits(0, 1)
    writer.writeBits(1, 1)
    writer.writeBits(1, 1)
    writer.writeBits(1, 1)
    writer.writeBits(6, 3)
    writeVarUint8(writer, frequencies.length - 3)
    let omitted = 0
    for (let symbol = 1; symbol < frequencies.length; symbol += 1) {
      if ((frequencies[symbol] ?? 0) > (frequencies[omitted] ?? 0)) omitted = symbol
    }
    const logCounts = allocateJpegXlArray(memory, Int8Array, frequencies.length)
    const serialized = allocateJpegXlArray(memory, Uint16Array, frequencies.length)
    for (let symbol = 0; symbol < frequencies.length; symbol += 1) {
      const frequency = frequencies[symbol] ?? 0
      const logCount =
        symbol === omitted ? 11 : frequency === 0 ? -1 : Math.floor(Math.log2(frequency))
      logCounts[symbol] = logCount
    }
    for (let symbol = 0; symbol < frequencies.length; ) {
      const logCount = logCounts[symbol] ?? -1
      if (
        logCount === -1 &&
        symbol > 0 &&
        symbol !== omitted + 1 &&
        (logCounts[symbol - 1] ?? 0) === -1
      ) {
        let repeated = 1
        while (
          repeated < 259 &&
          symbol + repeated < frequencies.length &&
          (logCounts[symbol + repeated] ?? 0) === -1
        ) {
          repeated += 1
        }
        if (repeated >= 4) {
          const repeatCode = histogramLogCodes.get(12)
          if (!repeatCode) throw invalidJpegXlInput('ANS repeat code is unavailable')
          writer.writeBits(repeatCode.key, repeatCode.bits)
          writeVarUint8(writer, repeated - 4)
          symbol += repeated
          continue
        }
      }
      const code = histogramLogCodes.get(logCount)
      if (!code) throw invalidJpegXlInput('ANS log-count code is unavailable')
      writer.writeBits(code.key, code.bits)
      symbol += 1
    }
    for (let symbol = 0; symbol < frequencies.length; symbol += 1) {
      const frequency = frequencies[symbol] ?? 0
      const logCount = logCounts[symbol] ?? -1
      if (symbol !== omitted && frequency > 1) {
        const precision = Math.max(0, Math.min(logCount, 13 - ((12 - logCount) >>> 1)))
        const mantissa = Math.floor((frequency - 2 ** logCount) / 2 ** (logCount - precision))
        writer.writeBits(mantissa, precision)
        serialized[symbol] = 2 ** logCount + mantissa * 2 ** (logCount - precision)
      } else if (symbol !== omitted && frequency === 1) {
        serialized[symbol] = 1
      }
    }
    const assigned = serialized.reduce((sum, frequency) => sum + frequency, 0)
    serialized[omitted] = 4_096 - assigned
    return serialized
  })
}

interface AnsHistogramEncoding {
  readonly frequencies: Uint16Array
  readonly residuals: readonly (Uint16Array | undefined)[]
}

const ansHistogramEncoding = (
  frequencies: Uint16Array,
  memory?: JpegXlEncoderMemory,
): AnsHistogramEncoding => {
  return withJpegXlMemory(memory, () => {
    const tableSize = 256
    const entrySize = 16
    const cutoff = allocateJpegXlArray(memory, Uint16Array, tableSize)
    const rightSymbol = allocateJpegXlArray(memory, Uint16Array, tableSize)
    const rightOffset = allocateJpegXlArray(memory, Int32Array, tableSize)
    const singleSymbol = frequencies.indexOf(4_096)
    if (singleSymbol < 0) {
      const underfull: number[] = []
      const overfull: number[] = []
      for (let index = 0; index < tableSize; index += 1) {
        cutoff[index] = frequencies[index] ?? 0
        if ((cutoff[index] ?? 0) > entrySize) overfull.push(index)
        else if ((cutoff[index] ?? 0) < entrySize) underfull.push(index)
      }
      while (overfull.length > 0) {
        const over = overfull.pop()
        const under = underfull.pop()
        if (over === undefined || under === undefined) {
          throw invalidJpegXlInput('ANS alias table is invalid')
        }
        const missing = entrySize - (cutoff[under] ?? 0)
        cutoff[over] = (cutoff[over] ?? 0) - missing
        rightSymbol[under] = over
        rightOffset[under] = cutoff[over] ?? 0
        if ((cutoff[over] ?? 0) < entrySize) underfull.push(over)
        else if ((cutoff[over] ?? 0) > entrySize) overfull.push(over)
      }
    }
    const residuals: (Uint16Array | undefined)[] = Array.from(frequencies, (frequency) =>
      frequency === 0 ? undefined : allocateJpegXlArray(memory, Uint16Array, frequency),
    )
    for (let residual = 0; residual < 4_096; residual += 1) {
      const index = residual >>> 4
      const position = residual & 15
      let symbol: number
      let offset: number
      if (singleSymbol >= 0) {
        symbol = singleSymbol
        offset = residual
      } else if (position >= (cutoff[index] ?? 0)) {
        symbol = rightSymbol[index] ?? 0
        offset = position + (rightOffset[index] ?? 0) - (cutoff[index] ?? 0)
      } else {
        symbol = index
        offset = position
      }
      const table = residuals[symbol]
      if (!table || offset < 0 || offset >= table.length) {
        throw invalidJpegXlInput('ANS encoding table is invalid')
      }
      table[offset] = residual
    }
    return Object.freeze({ frequencies, residuals: Object.freeze(residuals) })
  })
}

export interface AnsEncoding {
  // Cost-only models retain serialized frequencies without allocating payload lookup tables.
  readonly payloadTables?: boolean
  readonly contextMap: Uint8Array
  readonly config: HybridUintEncoding
  readonly histogramConfigs?: readonly HybridUintEncoding[]
  readonly histograms: readonly AnsHistogramEncoding[]
}

export const writeAnsCode = (
  writer: JpegXlBitWriter,
  contextMap: Uint8Array,
  frequencies: readonly Uint32Array[],
  config: Readonly<HybridUintEncoding>,
  lz77 = false,
  histogramConfigs?: readonly HybridUintEncoding[],
  preparePayload = true,
): AnsEncoding => {
  const memory = writer.memory
  return withJpegXlMemory(memory, () => {
    if (
      contextMap.length < 1 ||
      frequencies.length < 1 ||
      frequencies.length > 256 ||
      (contextMap.length === 1 && frequencies.length !== 1) ||
      (lz77 && contextMap.length < 2) ||
      (histogramConfigs !== undefined && histogramConfigs.length !== frequencies.length)
    ) {
      throw invalidJpegXlInput('ANS encoding shape is invalid')
    }
    writer.writeBits(lz77 ? 1 : 0, 1)
    if (lz77) {
      writeU32(writer, 224, [
        { value: 224 },
        { value: 512 },
        { value: 4_096 },
        { bits: 15, offset: 8 },
      ])
      writeU32(writer, 3, [
        { value: 3 },
        { value: 4 },
        { bits: 2, offset: 5 },
        { bits: 8, offset: 9 },
      ])
      writer.writeBits(0, 4)
    }
    if (contextMap.length === 1) {
      if (contextMap[0] !== 0) throw invalidJpegXlInput('single ANS context is invalid')
    } else if (frequencies.length <= 8) {
      const histogramBits = Math.ceil(Math.log2(frequencies.length))
      writer.writeBits(1, 1)
      writer.writeBits(histogramBits, 2)
      for (const histogram of contextMap) writer.writeBits(histogram, histogramBits)
    } else {
      writer.writeBits(0, 1)
      writer.writeBits(1, 1)
      const alphabet = Array.from({ length: 256 }, (_, index) => index)
      const encodedContextMap = copyJpegXlArray(memory, Uint8Array, contextMap, (histogram) => {
        const position = alphabet.indexOf(histogram)
        if (position < 0) throw invalidJpegXlInput('ANS context map is invalid')
        alphabet.splice(position, 1)
        alphabet.unshift(histogram)
        return position
      })
      const mapFrequencies = allocateJpegXlArray(memory, Uint32Array, 256)
      for (const histogram of encodedContextMap) {
        mapFrequencies[histogram] = (mapFrequencies[histogram] ?? 0) + 1
      }
      if (contextMap.length > 4096) {
        const singleContext = allocateJpegXlArray(memory, Uint8Array, 1)
        const mapEncoding = writeAnsCode(writer, singleContext, [mapFrequencies], {
          splitExponent: 8,
          msbInToken: 0,
          lsbInToken: 0,
        })
        const values = copyJpegXlArray(memory, Uint32Array, encodedContextMap)
        const contexts = allocateJpegXlArray(memory, Uint16Array, values.length)
        writeAnsValues(writer, values, contexts, values.length, mapEncoding)
      } else {
        const mapEncoding = writePrefixCode(writer, 1, mapFrequencies)
        for (const histogram of encodedContextMap) writeHybridUint(writer, histogram, mapEncoding)
      }
    }
    writer.writeBits(0, 1)
    writer.writeBits(3, 2)
    for (let histogram = 0; histogram < frequencies.length; histogram += 1) {
      const hybrid = histogramConfigs?.[histogram] ?? config
      writer.writeBits(hybrid.splitExponent, 4)
      if (hybrid.splitExponent !== 8) {
        writer.writeBits(hybrid.msbInToken, Math.ceil(Math.log2(hybrid.splitExponent + 1)))
        writer.writeBits(
          hybrid.lsbInToken,
          Math.ceil(Math.log2(hybrid.splitExponent - hybrid.msbInToken + 1)),
        )
      }
    }
    const normalized = frequencies.map((counts) => normalizedAnsFrequencies(counts, memory))
    const serialized = normalized.map((histogram) => writeAnsHistogram(writer, histogram))
    return Object.freeze({
      contextMap,
      config: Object.freeze({ ...config }),
      ...(histogramConfigs ? { histogramConfigs } : {}),
      histograms: Object.freeze(
        serialized.map((histogram) =>
          preparePayload
            ? ansHistogramEncoding(histogram, memory)
            : { frequencies: histogram, residuals: [] },
        ),
      ),
      payloadTables: preparePayload,
    })
  })
}

export const writeAnsValues = (
  writer: JpegXlBitWriter,
  values: Uint32Array,
  contexts: Uint16Array,
  count: number,
  encoding: Readonly<AnsEncoding>,
): void => {
  const memory = writer.memory
  withJpegXlMemory(memory, () => {
    if (count < 1 || count > values.length || count > contexts.length) {
      throw invalidJpegXlInput('ANS token count is invalid')
    }
    const packedValues = allocateJpegXlArray(memory, Uint32Array, count)
    if (encoding.histogramConfigs)
      for (let index = 0; index < count; index += 1) {
        const histogram = encoding.contextMap[contexts[index] ?? 0]
        const config = histogram === undefined ? undefined : encoding.histogramConfigs[histogram]
        if (!config) throw invalidJpegXlInput('ANS hybrid configuration is missing')
        packedValues[index] = encodeHybridUintPacked(values[index] ?? 0, config)
      }
    else
      for (let index = 0; index < count; index += 1) {
        packedValues[index] = encodeHybridUintPacked(values[index] ?? 0, encoding.config)
      }
    writeAnsPackedValues(writer, packedValues, contexts, count, encoding)
  })
}

export const writeAnsPackedValues = (
  writer: JpegXlBitWriter,
  packedValues: Uint32Array,
  contexts: Uint16Array,
  count: number,
  encoding: Readonly<AnsEncoding>,
  scratch?: Int32Array,
): void => {
  if (encoding.payloadTables === false)
    throw invalidJpegXlInput('ANS payload tables were not prepared')
  const memory = writer.memory
  withJpegXlMemory(memory, () => {
    const renormalizedWords = scratch ?? allocateJpegXlArray(memory, Int32Array, count)
    if (renormalizedWords.length < count) throw invalidJpegXlInput('ANS scratch is too small')
    renormalizedWords.fill(-1, 0, count)
    let state = 0x13_0000
    let requiredBits = writer.bitPosition + 32
    for (let index = count - 1; index >= 0; index -= 1) {
      const context = contexts[index]
      const histogramIndex = context === undefined ? undefined : encoding.contextMap[context]
      const histogram =
        histogramIndex === undefined ? undefined : encoding.histograms[histogramIndex]
      if (!histogram) throw invalidJpegXlInput('ANS token is incomplete')
      const token = (packedValues[index] ?? 0) & 255
      const frequency = histogram.frequencies[token] ?? 0
      const residuals = histogram.residuals[token]
      if (frequency === 0 || !residuals) throw invalidJpegXlInput('ANS token has zero frequency')
      if (state >= frequency * 1_048_576) {
        renormalizedWords[index] = state & 0xffff
        state = Math.floor(state / 65_536)
        requiredBits += 16
        if (requiredBits > writer.outputLimit * 8)
          throw limitExceeded('JPEG XL encoded output exceeds maxOutputBytes')
      }
      const offset = state % frequency
      const residual = residuals[offset]
      if (residual === undefined) throw invalidJpegXlInput('ANS residual is missing')
      state = 4_096 * Math.floor(state / frequency) + residual
    }
    writer.writeBits(state >>> 0, 32)
    for (let index = 0; index < count; index += 1) {
      const word = renormalizedWords[index]
      if (word !== undefined && word >= 0) writer.writeBits(word, 16)
      const packed = packedValues[index] ?? 0
      if (packed >= 256) writer.writeBits(packed >>> 13, (packed >>> 8) & 31)
    }
  })
}

export type ModularPixelFormat = 'gray8' | 'gray16' | 'rgb8' | 'rgb16' | 'rgba8' | 'rgba16'

const isRgb8 = (format: ModularPixelFormat): format is 'rgb8' | 'rgba8' =>
  format === 'rgb8' || format === 'rgba8'

const leftResidualFrequencies = (
  pixels: Uint8Array,
  imageWidth: number,
  originX: number,
  originY: number,
  width: number,
  height: number,
  format: ModularPixelFormat,
  memory?: JpegXlEncoderMemory,
): Uint32Array => {
  return withJpegXlMemory(memory, () => {
    const frequencies = allocateJpegXlArray(memory, Uint32Array, 512)
    const highDepth = format.endsWith('16')
    const channels = format.startsWith('gray') ? 1 : format.startsWith('rgba') ? 4 : 3
    const bytesPerSample = highDepth ? 2 : 1
    const bytesPerPixel = channels * bytesPerSample
    for (let channel = 0; channel < channels; channel += 1) {
      for (let y = 0; y < height; y += 1) {
        let left = 0
        for (let x = 0; x < width; x += 1) {
          const position =
            ((originY + y) * imageWidth + originX + x) * bytesPerPixel + channel * bytesPerSample
          const sample = highDepth
            ? (pixels[position] ?? 0) * 256 + (pixels[position + 1] ?? 0)
            : (pixels[position] ?? 0)
          if (x === 0 && y > 0) {
            const top =
              ((originY + y - 1) * imageWidth + originX + x) * bytesPerPixel +
              channel * bytesPerSample
            left = highDepth
              ? (pixels[top] ?? 0) * 256 + (pixels[top + 1] ?? 0)
              : (pixels[top] ?? 0)
          }
          const token = hybridToken(packSigned(sample - left))
          frequencies[token] = (frequencies[token] ?? 0) + 1
          left = sample
        }
      }
    }
    return frequencies
  })
}

const writeLeftResiduals = (
  writer: JpegXlBitWriter,
  pixels: Uint8Array,
  imageWidth: number,
  originX: number,
  originY: number,
  width: number,
  height: number,
  format: ModularPixelFormat,
  encoding: Readonly<PrefixEncoding>,
): void => {
  const highDepth = format.endsWith('16')
  const channels = format.startsWith('gray') ? 1 : format.startsWith('rgba') ? 4 : 3
  const bytesPerSample = highDepth ? 2 : 1
  const bytesPerPixel = channels * bytesPerSample
  for (let channel = 0; channel < channels; channel += 1) {
    for (let y = 0; y < height; y += 1) {
      let left = 0
      for (let x = 0; x < width; x += 1) {
        const position =
          ((originY + y) * imageWidth + originX + x) * bytesPerPixel + channel * bytesPerSample
        const sample = highDepth
          ? (pixels[position] ?? 0) * 256 + (pixels[position + 1] ?? 0)
          : (pixels[position] ?? 0)
        if (x === 0 && y > 0) {
          const top =
            ((originY + y - 1) * imageWidth + originX + x) * bytesPerPixel +
            channel * bytesPerSample
          left = highDepth ? (pixels[top] ?? 0) * 256 + (pixels[top + 1] ?? 0) : (pixels[top] ?? 0)
        }
        writeHybridUint(writer, packSigned(sample - left), encoding)
        left = sample
      }
    }
  }
}

interface ModularPlanes {
  readonly values: readonly Int32Array[]
  readonly widths: readonly number[]
  readonly heights: readonly number[]
}

interface ModularTransforms {
  readonly useRct: boolean
  readonly rctType?: number
  readonly scalarPalettes?: readonly number[]
  readonly indexRct?: boolean
  readonly palette?: Readonly<{
    readonly channelCount: 3 | 4
    readonly colorCount: number
    readonly deltaCount: number
    readonly predictor: number
  }>
  readonly squeeze?: readonly ModularSqueezeParameter[]
}

interface ModularSqueezeParameter {
  readonly horizontal: boolean
  readonly inPlace: true
  readonly beginChannel: number
  readonly channelCount: number
}

interface PreparedModularPlanes {
  readonly planes: ModularPlanes
  readonly transforms: ModularTransforms
}

const createModularPlanes = (
  pixels: Uint8Array,
  imageWidth: number,
  originX: number,
  originY: number,
  width: number,
  height: number,
  format: ModularPixelFormat,
  useRct: boolean,
  memory?: JpegXlEncoderMemory,
  sourceChannels?: 4,
): ModularPlanes => {
  return withJpegXlMemory(memory, () => {
    const highDepth = format.endsWith('16')
    const channels = format.startsWith('gray') ? 1 : format.startsWith('rgba') ? 4 : 3
    const bytesPerSample = highDepth ? 2 : 1
    const bytesPerPixel = (sourceChannels ?? channels) * bytesPerSample
    const values = Array.from({ length: channels }, () =>
      allocateJpegXlArray(memory, Int32Array, width * height),
    )
    for (let channel = 0; channel < channels; channel += 1) {
      const plane = values[channel]
      if (!plane) throw invalidJpegXlInput('Modular plane is unavailable')
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const position =
            ((originY + y) * imageWidth + originX + x) * bytesPerPixel + channel * bytesPerSample
          plane[y * width + x] = highDepth
            ? (pixels[position] ?? 0) * 256 + (pixels[position + 1] ?? 0)
            : (pixels[position] ?? 0)
        }
      }
    }
    if (useRct) applyModularRct(values)
    return Object.freeze({
      values: Object.freeze(values),
      widths: Object.freeze(Array.from({ length: channels }, () => width)),
      heights: Object.freeze(Array.from({ length: channels }, () => height)),
    })
  })
}

const palettePlanes = (
  planes: Readonly<ModularPlanes>,
  channelCount: 3 | 4,
  memory?: JpegXlEncoderMemory,
  maximumColors = 1024,
): PreparedModularPlanes | undefined => {
  return withJpegXlMemory(memory, () => {
    const first = planes.values[0]
    const width = planes.widths[0]
    const height = planes.heights[0]
    if (!first || width === undefined || height === undefined) return undefined
    const green = planes.values[1]
    const blue = planes.values[2]
    const alpha = planes.values[3]
    if (!green || !blue || (channelCount === 4 && !alpha))
      throw invalidJpegXlInput('Palette source channels are missing')
    if (
      green.length !== first.length ||
      blue.length !== first.length ||
      (channelCount === 4 && alpha?.length !== first.length)
    )
      throw invalidJpegXlInput('Palette source channel extents differ')
    const colors = allocateJpegXlArray(memory, Int32Array, maximumColors * 4)
    const lookup = allocateJpegXlArray(memory, Int32Array, 2048)
    lookup.fill(-1)
    const indices = allocateJpegXlArray(memory, Int32Array, first.length)
    let colorCount = 0
    for (let position = 0; position < first.length; position++) {
      const redSample = first[position] ?? 0
      const greenSample = green[position] ?? 0
      const blueSample = blue[position] ?? 0
      const alphaSample = channelCount === 4 ? (alpha?.[position] ?? 0) : 0
      let hash = Math.imul(redSample ^ 0x811c9dc5, 0x01000193)
      hash = Math.imul(hash ^ greenSample, 0x01000193)
      hash = Math.imul(hash ^ blueSample, 0x01000193)
      hash = Math.imul(hash ^ alphaSample, 0x01000193)
      let slot = (hash ^ (hash >>> 16)) & 2047
      let index = -1
      // Bound collision work even when caller-controlled colors share a hash bucket.
      for (let probe = 0; probe < 64; probe++) {
        const candidate = lookup[slot] ?? -1
        if (candidate < 0) {
          if (colorCount === maximumColors) return undefined
          index = colorCount++
          lookup[slot] = index
          colors[index * 4] = redSample
          colors[index * 4 + 1] = greenSample
          colors[index * 4 + 2] = blueSample
          colors[index * 4 + 3] = alphaSample
          break
        }
        const offset = candidate * 4
        if (
          colors[offset] === redSample &&
          colors[offset + 1] === greenSample &&
          colors[offset + 2] === blueSample &&
          colors[offset + 3] === alphaSample
        ) {
          index = candidate
          break
        }
        slot = (slot + 1) & 2047
      }
      if (index < 0) return undefined
      indices[position] = index
    }
    const palette = allocateJpegXlArray(memory, Int32Array, colorCount * channelCount)
    for (let channel = 0; channel < channelCount; channel++)
      for (let color = 0; color < colorCount; color++)
        palette[channel * colorCount + color] = colors[color * 4 + channel] ?? 0
    return Object.freeze({
      planes: Object.freeze({
        values: Object.freeze([palette, indices]),
        widths: Object.freeze([colorCount, width]),
        heights: Object.freeze([channelCount, height]),
      }),
      transforms: Object.freeze({
        useRct: false,
        palette: Object.freeze({
          channelCount,
          colorCount: colorCount,
          deltaCount: 0,
          predictor: 0,
        }),
      }),
    })
  })
}

type PaletteOrder = 'luma' | 'morton' | 'hue'

/** List source palette colors in coded order for one sort key. */
const paletteOrder = (
  prepared: Readonly<PreparedModularPlanes>,
  orderMode: PaletteOrder,
  memory?: JpegXlEncoderMemory,
): Uint16Array =>
  withJpegXlMemory(memory, () => {
    const sourcePalette = prepared.planes.values[0]
    const transform = prepared.transforms.palette
    if (!sourcePalette || !transform || transform.deltaCount !== 0)
      throw invalidJpegXlInput('regular palette is unavailable')
    const { colorCount } = transform
    const order = allocateJpegXlArray(memory, Uint16Array, colorCount)
    const keys = new Array<number>(colorCount)
    for (let color = 0; color < colorCount; color++) {
      order[color] = color
      const red = sourcePalette[color] ?? 0
      const green = sourcePalette[colorCount + color] ?? 0
      const blue = sourcePalette[colorCount * 2 + color] ?? 0
      const alpha = sourcePalette[colorCount * 3 + color] ?? 0
      if (orderMode === 'luma') {
        keys[color] =
          ((red * 3 + green * 6 + blue) * 256 + alpha) * 16_777_216 +
          ((red * 256 + green) * 256 + blue)
      } else if (orderMode === 'morton') {
        let key = 0
        for (let bit = 7; bit >= 0; bit--)
          key =
            key * 8 +
            (((red >>> bit) & 1) << 2) +
            (((green >>> bit) & 1) << 1) +
            ((blue >>> bit) & 1)
        keys[color] = key * 256 + alpha
      } else {
        const maximum = Math.max(red, green, blue)
        const minimum = Math.min(red, green, blue)
        const delta = maximum - minimum
        const hue =
          delta === 0
            ? -1
            : maximum === red
              ? ((green - blue) / delta + 6) % 6
              : maximum === green
                ? (blue - red) / delta + 2
                : (red - green) / delta + 4
        const saturation = maximum === 0 ? 0 : delta / maximum
        keys[color] = ((hue + 1) * 1_000_000 + saturation * 1_000 + maximum) * 256 + alpha
      }
    }
    order.sort((left, right) => (keys[left] ?? 0) - (keys[right] ?? 0) || left - right)
    return order
  })

/** True when an order keeps the first-seen color order or equals an order already searched. */
const repeatsPaletteOrder = (order: Uint16Array, searched: readonly Uint16Array[]): boolean => {
  let identity = true
  for (let color = 0; color < order.length && identity; color++) identity = order[color] === color
  if (identity) return true
  for (const earlier of searched) {
    let same = earlier.length === order.length
    for (let color = 0; color < order.length && same; color++)
      same = earlier[color] === order[color]
    if (same) return true
  }
  return false
}

/** Reorder an existing palette without changing any source color or alpha sample. */
const reorderPalettePlanes = (
  prepared: Readonly<PreparedModularPlanes>,
  order: Uint16Array,
  memory?: JpegXlEncoderMemory,
): PreparedModularPlanes =>
  withJpegXlMemory(memory, () => {
    const sourcePalette = prepared.planes.values[0]
    const sourceIndices = prepared.planes.values[1]
    const transform = prepared.transforms.palette
    if (!sourcePalette || !sourceIndices || !transform || transform.deltaCount !== 0)
      throw invalidJpegXlInput('regular palette is unavailable')
    const { colorCount, channelCount } = transform
    if (order.length !== colorCount) throw invalidJpegXlInput('palette order length differs')
    const inverse = allocateJpegXlArray(memory, Uint16Array, colorCount)
    for (let color = 0; color < colorCount; color++) inverse[order[color] ?? 0] = color
    const indices = allocateJpegXlArray(memory, Int32Array, sourceIndices.length)
    for (let position = 0; position < sourceIndices.length; position++)
      indices[position] = inverse[sourceIndices[position] ?? 0] ?? 0
    const palette = allocateJpegXlArray(memory, Int32Array, sourcePalette.length)
    for (let channel = 0; channel < channelCount; channel++)
      for (let color = 0; color < colorCount; color++)
        palette[channel * colorCount + color] =
          sourcePalette[channel * colorCount + (order[color] ?? 0)] ?? 0
    return Object.freeze({
      planes: Object.freeze({
        values: Object.freeze([palette, indices]),
        widths: prepared.planes.widths,
        heights: prepared.planes.heights,
      }),
      transforms: prepared.transforms,
    })
  })

const horizontalSqueeze = (
  input: Int32Array,
  width: number,
  height: number,
  memory?: JpegXlEncoderMemory,
): readonly [Int32Array, Int32Array] => {
  return withJpegXlMemory(memory, () => {
    const averageWidth = Math.ceil(width / 2)
    const residualWidth = Math.floor(width / 2)
    const average = allocateJpegXlArray(memory, Int32Array, averageWidth * height)
    const residual = allocateJpegXlArray(memory, Int32Array, residualWidth * height)
    for (let y = 0; y < height; y += 1) {
      const inputRow = y * width
      const averageRow = y * averageWidth
      const residualRow = y * residualWidth
      for (let x = 0; x < averageWidth; x += 1) {
        const first = input[inputRow + 2 * x] ?? 0
        if (x >= residualWidth) {
          average[averageRow + x] = first
        } else {
          const difference = first - (input[inputRow + 2 * x + 1] ?? 0)
          average[averageRow + x] = first - Math.trunc(difference / 2)
        }
      }
      for (let x = 0; x < residualWidth; x += 1) {
        const currentAverage = average[averageRow + x] ?? 0
        const nextAverage = average[averageRow + Math.min(x + 1, averageWidth - 1)] ?? 0
        const previous = x === 0 ? currentAverage : (input[inputRow + 2 * x - 1] ?? 0)
        residual[residualRow + x] =
          (input[inputRow + 2 * x] ?? 0) -
          (input[inputRow + 2 * x + 1] ?? 0) -
          smoothSqueezeTendency(previous, currentAverage, nextAverage)
      }
    }
    return Object.freeze([average, residual])
  })
}

const verticalSqueeze = (
  input: Int32Array,
  width: number,
  height: number,
  memory?: JpegXlEncoderMemory,
): readonly [Int32Array, Int32Array] => {
  return withJpegXlMemory(memory, () => {
    const averageHeight = Math.ceil(height / 2)
    const residualHeight = Math.floor(height / 2)
    const average = allocateJpegXlArray(memory, Int32Array, width * averageHeight)
    const residual = allocateJpegXlArray(memory, Int32Array, width * residualHeight)
    for (let y = 0; y < averageHeight; y += 1) {
      const firstRow = 2 * y * width
      const averageRow = y * width
      if (y >= residualHeight) {
        average.set(input.subarray(firstRow, firstRow + width), averageRow)
      } else {
        const secondRow = firstRow + width
        for (let x = 0; x < width; x += 1) {
          const first = input[firstRow + x] ?? 0
          const difference = first - (input[secondRow + x] ?? 0)
          average[averageRow + x] = first - Math.trunc(difference / 2)
        }
      }
    }
    for (let y = 0; y < residualHeight; y += 1) {
      const firstRow = 2 * y * width
      const secondRow = firstRow + width
      const averageRow = y * width
      const nextAverageRow = Math.min(y + 1, averageHeight - 1) * width
      const previousRow = y === 0 ? -1 : firstRow - width
      for (let x = 0; x < width; x += 1) {
        const currentAverage = average[averageRow + x] ?? 0
        const nextAverage = average[nextAverageRow + x] ?? 0
        const previous = previousRow < 0 ? currentAverage : (input[previousRow + x] ?? 0)
        residual[y * width + x] =
          (input[firstRow + x] ?? 0) -
          (input[secondRow + x] ?? 0) -
          smoothSqueezeTendency(previous, currentAverage, nextAverage)
      }
    }
    return Object.freeze([average, residual])
  })
}

const squeezePlanes = (
  input: Readonly<ModularPlanes>,
  originalChannelCount: number,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
): Readonly<{
  readonly planes: ModularPlanes
  readonly parameters: readonly ModularSqueezeParameter[]
}> => {
  return withJpegXlMemory(memory, () => {
    const values = [...input.values]
    const widths = [...input.widths]
    const heights = [...input.heights]
    const parameters: ModularSqueezeParameter[] = []
    const maximumSteps = effort === 5 ? 2 : 12
    for (let step = 0; step < maximumSteps; step += 1) {
      const width = widths[0] ?? 0
      const height = heights[0] ?? 0
      const horizontal = width >= height ? width > 8 : height <= 8 && width > 8
      if ((!horizontal && height <= 8) || (horizontal && width <= 8)) break
      const residualValues: Int32Array[] = []
      const residualWidths: number[] = []
      const residualHeights: number[] = []
      for (let channel = 0; channel < originalChannelCount; channel += 1) {
        const plane = values[channel]
        const planeWidth = widths[channel]
        const planeHeight = heights[channel]
        if (!plane || planeWidth === undefined || planeHeight === undefined) {
          throw invalidJpegXlInput('Squeeze source plane is missing')
        }
        const [average, residual] = horizontal
          ? horizontalSqueeze(plane, planeWidth, planeHeight, memory)
          : verticalSqueeze(plane, planeWidth, planeHeight, memory)
        values[channel] = average
        widths[channel] = horizontal ? Math.ceil(planeWidth / 2) : planeWidth
        heights[channel] = horizontal ? planeHeight : Math.ceil(planeHeight / 2)
        residualValues.push(residual)
        residualWidths.push(horizontal ? Math.floor(planeWidth / 2) : planeWidth)
        residualHeights.push(horizontal ? planeHeight : Math.floor(planeHeight / 2))
      }
      values.splice(originalChannelCount, 0, ...residualValues)
      widths.splice(originalChannelCount, 0, ...residualWidths)
      heights.splice(originalChannelCount, 0, ...residualHeights)
      parameters.push(
        Object.freeze({
          horizontal,
          inPlace: true,
          beginChannel: 0,
          channelCount: originalChannelCount,
        }),
      )
    }
    return Object.freeze({
      planes: Object.freeze({
        values: Object.freeze(values),
        widths: Object.freeze(widths),
        heights: Object.freeze(heights),
      }),
      parameters: Object.freeze(parameters),
    })
  })
}

const prepareSingleGroupPlanes = (
  raw: ModularPlanes,
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
  maximumPaletteColors = 1024,
  sourceChannels?: 4,
): PreparedModularPlanes => {
  return withJpegXlMemory(memory, () => {
    const channelCount = format.startsWith('rgba') ? 4 : format.startsWith('rgb') ? 3 : 1
    if (effort >= 5 && (channelCount === 3 || channelCount === 4)) {
      const palette = palettePlanes(raw, channelCount, memory, maximumPaletteColors)
      if (palette) return palette
      const deltaPalette = deltaPalettePlanes(raw, channelCount, memory)
      if (deltaPalette) return deltaPalette
    }
    if (effort >= 5 && width * height * channelCount <= 131_072) {
      const squeezed = squeezePlanes(raw, channelCount, effort, memory)
      return Object.freeze({
        planes: squeezed.planes,
        transforms: Object.freeze({
          useRct: false,
          squeeze: squeezed.parameters,
        }),
      })
    }
    let useRct = channelCount >= 3
    if (effort >= 3 && useRct) {
      const red = raw.values[0]
      const green = raw.values[1]
      const blue = raw.values[2]
      if (!red || !green || !blue) throw invalidJpegXlInput('correlation planes are missing')
      const step = Math.max(1, Math.floor(red.length / 4_096))
      let difference = 0
      let samples = 0
      for (let position = 0; position < red.length; position += step) {
        difference +=
          Math.abs((red[position] ?? 0) - (green[position] ?? 0)) +
          Math.abs((green[position] ?? 0) - (blue[position] ?? 0))
        samples += 1
      }
      const sampleScale = format.endsWith('16') ? 257 : 1
      useRct = difference / Math.max(1, samples) < 128 * sampleScale
    }
    // Effort one can transform its existing planes after source preparation is complete.
    // Preserve the original higher-effort preparation paths and every input sample.
    if (effort === 1 && useRct) applyModularRct(raw.values)
    const transformed =
      useRct && effort !== 1
        ? createModularPlanes(
            pixels,
            width,
            0,
            0,
            width,
            height,
            format,
            true,
            memory,
            sourceChannels,
          )
        : raw
    return Object.freeze({
      planes: transformed,
      transforms: Object.freeze({ useRct }),
    })
  })
}

const fixedPrediction = (
  predictor: number,
  left: number,
  top: number,
  topTop: number,
  topLeft: number,
  topRight: number,
  topRightRight: number,
  leftLeft: number,
  weightedPrediction = 0,
): number => {
  switch (predictor) {
    case 0:
      return 0
    case 1:
      return left
    case 2:
      return top
    case 3:
      return Math.trunc((left + top) / 2)
    case 4: {
      const candidate = left + top - topLeft
      return Math.abs(candidate - left) < Math.abs(candidate - top) ? left : top
    }
    case 5:
      return Math.max(Math.min(left, top), Math.min(Math.max(left, top), left + top - topLeft))
    case 6:
      return weightedPrediction
    case 7:
      return topRight
    case 8:
      return topLeft
    case 9:
      return leftLeft
    case 10:
      return Math.trunc((left + topLeft) / 2)
    case 11:
      return Math.trunc((topLeft + top) / 2)
    case 12:
      return Math.trunc((top + topRight) / 2)
    case 13:
      return Math.trunc(
        (6 * top - 2 * topTop + 7 * left + leftLeft + topRightRight + 3 * topRight + 8) / 16,
      )
    default:
      throw invalidInput(`JPEG XL fixed predictor ${predictor} is invalid`)
  }
}

const visitPlaneResiduals = (
  planes: Readonly<ModularPlanes>,
  predictors: readonly number[],
  visit: (packedResidual: number, channel: number) => void,
  memory?: JpegXlEncoderMemory,
): void => {
  withJpegXlMemory(memory, () => {
    for (let channel = 0; channel < planes.values.length; channel += 1) {
      const plane = planes.values[channel]
      const width = planes.widths[channel]
      const height = planes.heights[channel]
      const predictor = predictors[channel]
      if (!plane || width === undefined || height === undefined || predictor === undefined) {
        throw invalidJpegXlInput('predictor plane is missing')
      }
      const weightedPredictor =
        predictor === 6
          ? new JpegXlWeightedPredictor(width, defaultJpegXlWeightedPredictor, {
              predictions: new Float64Array(4),
              predictionErrors: Array.from({ length: 4 }, () =>
                allocateJpegXlArray(memory, Uint32Array, (width + 2) * 2),
              ),
              errors: allocateJpegXlArray(memory, Int32Array, (width + 2) * 2),
            })
          : undefined
      const weightedProperties = weightedPredictor
        ? allocateJpegXlArray(memory, Int32Array, 16)
        : undefined
      for (let y = 0; y < height; y += 1) {
        const row = y * width
        const previous = row - width
        const beforePrevious = previous - width
        for (let x = 0; x < width; x += 1) {
          const position = row + x
          const left = x > 0 ? (plane[position - 1] ?? 0) : y > 0 ? (plane[previous + x] ?? 0) : 0
          const top = y > 0 ? (plane[previous + x] ?? 0) : left
          const topLeft = x > 0 && y > 0 ? (plane[previous + x - 1] ?? 0) : left
          const topRight = x + 1 < width && y > 0 ? (plane[previous + x + 1] ?? 0) : top
          const topRightRight = x + 2 < width && y > 0 ? (plane[previous + x + 2] ?? 0) : topRight
          const topTop = y > 1 ? (plane[beforePrevious + x] ?? 0) : top
          const leftLeft = x > 1 ? (plane[position - 2] ?? 0) : left
          const weightedPrediction =
            weightedPredictor && weightedProperties
              ? weightedPredictor.predict(
                  x,
                  y,
                  width,
                  top,
                  left,
                  topRight,
                  topLeft,
                  topTop,
                  weightedProperties,
                )
              : 0
          const predicted = fixedPrediction(
            predictor,
            left,
            top,
            topTop,
            topLeft,
            topRight,
            topRightRight,
            leftLeft,
            weightedPrediction,
          )
          const sample = plane[position] ?? 0
          visit(packSigned(sample - predicted), channel)
          weightedPredictor?.update(sample, x, y)
        }
      }
    }
  })
}

function deltaPalettePlanes(
  planes: Readonly<ModularPlanes>,
  channelCount: 3 | 4,
  memory?: JpegXlEncoderMemory,
): PreparedModularPlanes | undefined {
  return withJpegXlMemory(memory, () => {
    const width = planes.widths[0]
    const height = planes.heights[0]
    const first = planes.values[0]
    if (width === undefined || height === undefined || !first) return undefined
    const residualPlanes = Array.from({ length: channelCount }, () =>
      allocateJpegXlArray(memory, Int32Array, first.length),
    )
    const positions = allocateJpegXlArray(memory, Uint32Array, channelCount)
    visitPlaneResiduals(
      planes,
      Array.from({ length: channelCount }, () => 5),
      (packedResidual, channel) => {
        const position = positions[channel] ?? 0
        const output = residualPlanes[channel]
        if (!output) throw invalidJpegXlInput('delta Palette residual plane is missing')
        output[position] = (packedResidual >>> 1) ^ -(packedResidual & 1)
        positions[channel] = position + 1
      },
      memory,
    )
    const deltas: number[][] = []
    const lookup = new Map<string, number>()
    const indices = allocateJpegXlArray(memory, Int32Array, first.length)
    for (let position = 0; position < first.length; position += 1) {
      let key = ''
      const delta: number[] = []
      for (let channel = 0; channel < channelCount; channel += 1) {
        const sample = residualPlanes[channel]?.[position]
        if (sample === undefined) throw invalidJpegXlInput('delta Palette sample is missing')
        delta.push(sample)
        key += `${sample},`
      }
      let index = lookup.get(key)
      if (index === undefined) {
        if (deltas.length === 256) return undefined
        index = deltas.length
        lookup.set(key, index)
        deltas.push(delta)
      }
      indices[position] = index
    }
    const palette = allocateJpegXlArray(memory, Int32Array, deltas.length * channelCount)
    for (let channel = 0; channel < channelCount; channel += 1) {
      for (let delta = 0; delta < deltas.length; delta += 1) {
        palette[channel * deltas.length + delta] = deltas[delta]?.[channel] ?? 0
      }
    }
    return Object.freeze({
      planes: Object.freeze({
        values: Object.freeze([palette, indices]),
        widths: Object.freeze([deltas.length, width]),
        heights: Object.freeze([channelCount, height]),
      }),
      transforms: Object.freeze({
        useRct: false,
        palette: Object.freeze({
          channelCount,
          colorCount: 0,
          deltaCount: deltas.length,
          predictor: 5,
        }),
      }),
    })
  })
}

const predictorCandidates = (effort: JpegXlLosslessEffort): readonly number[] =>
  effort === 1
    ? Object.freeze([1])
    : effort === 3
      ? Object.freeze([1, 2, 5])
      : effort === 5
        ? Object.freeze([1, 2, 3, 4, 5, 6, 13])
        : Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])

const modularSampleCount = (planes: Readonly<ModularPlanes>): number => {
  let count = 0
  for (const plane of planes.values) count += plane.length
  return count
}

const predictorCandidatesForPlanes = (
  planes: Readonly<ModularPlanes>,
  effort: JpegXlLosslessEffort,
): readonly number[] => {
  const candidates = predictorCandidates(effort)
  const sampleCount = modularSampleCount(planes)
  return sampleCount <= 32_768 ? candidates : candidates.filter((candidate) => candidate !== 6)
}

const bestSharedPredictor = (
  planes: Readonly<ModularPlanes>,
  candidates: readonly number[],
  memory?: JpegXlEncoderMemory,
): number => {
  let bestPredictor = candidates[0] ?? 1
  let bestScore = Number.POSITIVE_INFINITY
  const trial = new Array<number>(planes.values.length)
  for (const candidate of candidates) {
    let score = 0
    visitPlaneResiduals(
      planes,
      trial.fill(candidate),
      (residual) => {
        score += Math.log2(residual + 2)
      },
      memory,
    )
    if (score < bestScore) {
      bestScore = score
      bestPredictor = candidate
    }
  }
  return bestPredictor
}

const choosePredictors = (
  planes: Readonly<ModularPlanes>,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
): readonly number[] => {
  return withJpegXlMemory(memory, () => {
    // Effort one has exactly one allowed predictor; scoring cannot change it.
    if (effort === 1) return Object.freeze(new Array<number>(planes.values.length).fill(1))
    const candidates = predictorCandidatesForPlanes(planes, effort)
    const selected: number[] = []
    for (let channel = 0; channel < planes.values.length; channel += 1) {
      const plane = planes.values[channel]
      const width = planes.widths[channel]
      const height = planes.heights[channel]
      if (!plane || width === undefined || height === undefined) {
        throw invalidJpegXlInput('predictor search plane is missing')
      }
      selected.push(
        bestSharedPredictor(
          { values: [plane], widths: [width], heights: [height] },
          candidates,
          memory,
        ),
      )
    }
    return Object.freeze(selected)
  })
}

const chooseGroupPredictors = (
  planes: Readonly<ModularPlanes>,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
): readonly number[] => {
  const sampleCount = modularSampleCount(planes)
  if (sampleCount <= 32_768) return choosePredictors(planes, effort, memory)
  const candidates = predictorCandidatesForPlanes(planes, effort)
  const selected: number[] = []
  // Fixed predictors depend only on already known neighboring input samples.
  // Spread the search over each entire group, then encode every residual exactly.
  const budget = effort === 3 ? 4_096 : effort === 5 ? 8_192 : 16_384
  for (let channel = 0; channel < planes.values.length; channel++) {
    const plane = planes.values[channel]
    const width = planes.widths[channel]
    if (!plane || width === undefined) throw invalidJpegXlInput('group search plane is missing')
    const samples = Math.min(plane.length, budget)
    let bestPredictor = candidates[0] ?? 1
    let bestScore = Number.POSITIVE_INFINITY
    for (const candidate of candidates) {
      let score = 0
      for (let sample = 0; sample < samples; sample++) {
        const fraction = (Math.imul(sample + 1, 0x9e37_79b1) >>> 0) / 4_294_967_296
        const position =
          sample === 0
            ? 0
            : sample === samples - 1
              ? plane.length - 1
              : Math.floor(((sample + fraction) * plane.length) / samples)
        const y = Math.floor(position / width)
        const x = position - y * width
        const previous = position - width
        const left = x > 0 ? (plane[position - 1] ?? 0) : y > 0 ? (plane[previous] ?? 0) : 0
        const top = y > 0 ? (plane[previous] ?? 0) : left
        const topLeft = x > 0 && y > 0 ? (plane[previous - 1] ?? 0) : left
        const topRight = x + 1 < width && y > 0 ? (plane[previous + 1] ?? 0) : top
        const prediction = fixedPrediction(
          candidate,
          left,
          top,
          y > 1 ? (plane[previous - width] ?? 0) : top,
          topLeft,
          topRight,
          x + 2 < width && y > 0 ? (plane[previous + 2] ?? 0) : topRight,
          x > 1 ? (plane[position - 2] ?? 0) : left,
        )
        score += Math.log2(packSigned((plane[position] ?? 0) - prediction) + 2)
      }
      if (score < bestScore) {
        bestScore = score
        bestPredictor = candidate
      }
    }
    if (effort >= 5) {
      const height = planes.heights[channel]
      if (height === undefined) throw invalidJpegXlInput('group search height is missing')
      const bandHeight = Math.min(height, 16)
      const bands = height <= bandHeight ? 1 : effort >= 7 ? 4 : 2
      let weightedScore = 0
      let fixedScore = 0
      for (let band = 0; band < bands; band++) {
        const firstRow = bands === 1 ? 0 : Math.floor((band * (height - bandHeight)) / (bands - 1))
        const window = Object.freeze({
          values: Object.freeze([
            plane.subarray(firstRow * width, (firstRow + bandHeight) * width),
          ]),
          widths: Object.freeze([width]),
          heights: Object.freeze([bandHeight]),
        })
        // Warm the stateful predictor before scoring a band away from the top edge.
        const warmup = firstRow > 0 ? Math.min(4, bandHeight - 1) * width : 0
        let position = 0
        visitPlaneResiduals(
          window,
          [6],
          (residual) => {
            if (position++ >= warmup) weightedScore += Math.log2(residual + 2)
          },
          memory,
        )
        position = 0
        visitPlaneResiduals(
          window,
          [bestPredictor],
          (residual) => {
            if (position++ >= warmup) fixedScore += Math.log2(residual + 2)
          },
          memory,
        )
      }
      if (weightedScore < fixedScore) bestPredictor = 6
    }
    selected.push(bestPredictor)
  }
  return Object.freeze(selected)
}

interface ModularTreeSymbol {
  readonly propertyPlusOne: number
  readonly split?: number
  readonly channel?: number
  readonly bucket?: number
}

const modularTreeSymbols = (
  channels: number,
  gradientContexts = false,
): readonly ModularTreeSymbol[] => {
  if (
    !Number.isSafeInteger(channels) ||
    channels < 1 ||
    channels > 128 ||
    (gradientContexts && channels > 6)
  ) {
    throw invalidInput(`JPEG XL channel tree does not support ${channels} channels`)
  }
  const symbols: ModularTreeSymbol[] = []
  const pending: {
    readonly first: number
    readonly last: number
    readonly stage?: 1 | 2 | 3 | 4
  }[] = [{ first: 0, last: channels - 1 }]
  while (pending.length > 0) {
    const range = pending.shift()
    if (!range) throw invalidJpegXlInput('channel tree range is missing')
    if (range.first === range.last) {
      if (!gradientContexts || range.stage === 2 || range.stage === 3 || range.stage === 4) {
        symbols.push({
          propertyPlusOne: 0,
          channel: range.first,
          bucket: gradientContexts ? (range.stage ?? 2) - 2 : 0,
        })
      } else if (range.stage === 1) {
        // Property 10 is left minus top-left. Separate negative, zero and positive slopes.
        symbols.push({ propertyPlusOne: 11, split: -1 })
        pending.push({ ...range, stage: 3 }, { ...range, stage: 2 })
      } else {
        symbols.push({ propertyPlusOne: 11, split: 0 })
        pending.push({ ...range, stage: 4 }, { ...range, stage: 1 })
      }
      continue
    }
    const split = Math.floor((range.first + range.last) / 2)
    symbols.push({ propertyPlusOne: 1, split })
    pending.push({ first: split + 1, last: range.last }, { first: range.first, last: split })
  }
  return Object.freeze(symbols)
}

export const writeChannelTree = (
  writer: JpegXlBitWriter,
  predictors: readonly number[],
  gradientContexts = false,
  offsets?: Int32Array,
  multipliers?: readonly number[],
): Uint8Array => {
  const memory = writer.memory
  return withJpegXlMemory(memory, () => {
    const nodes = modularTreeSymbols(predictors.length, gradientContexts)
    const contextToChannel: number[] = []
    for (const node of nodes) {
      if (node.channel !== undefined)
        contextToChannel.push(
          gradientContexts ? node.channel * 3 + (node.bucket ?? 0) : node.channel,
        )
    }
    writeTreePrefix(writer, nodes, (node) => {
      const channel = node.channel
      if (channel === undefined) return [node.propertyPlusOne, packSigned(node.split ?? 0)]
      const predictor = predictors[channel]
      if (predictor === undefined) throw invalidJpegXlInput('channel predictor is missing')
      // With exponent zero the Modular leaf stores multiplier - 1.
      return [
        0,
        predictor,
        packSigned(offsets?.[channel] ?? 0),
        0,
        (multipliers?.[channel] ?? 1) - 1,
      ]
    })
    return copyJpegXlArray(memory, Uint8Array, contextToChannel)
  })
}

const defaultModularHybridConfiguration: HybridUintEncoding = {
  splitExponent: 4,
  msbInToken: 2,
  lsbInToken: 0,
}
const modularHybridConfigurations: readonly HybridUintEncoding[] = [
  defaultModularHybridConfiguration,
  { splitExponent: 2, msbInToken: 1, lsbInToken: 0 },
  { splitExponent: 3, msbInToken: 1, lsbInToken: 0 },
]

interface ModularEntropyPlan {
  readonly treeMultipliers?: readonly number[]
  readonly predictors: readonly number[]
  readonly treePredictors: readonly number[]
  readonly gradientContexts: boolean
  readonly leafToChannel: Uint8Array
  readonly entropyContextMap: Uint8Array
  readonly frequencies: readonly Uint32Array[]
  readonly packedValues: Uint32Array
  readonly contexts: Uint16Array
  readonly lz77: boolean
  readonly treeOffsets?: Int32Array
  readonly treeNodes?: readonly JpegXlModularNode[]
}

interface ModularResidualPlan {
  readonly predictors: readonly number[]
  readonly treePredictors: readonly number[]
  readonly gradientContexts: boolean
  readonly leafToChannel: Uint8Array
  readonly residuals: Uint32Array
  readonly residualContexts: Uint16Array
  readonly clustered: boolean
  readonly histogramCount: number
  readonly distanceMultiplier: number
  readonly treeOffsets?: Int32Array
  readonly treeNodes?: readonly JpegXlModularNode[]
}

interface SingleGroupPredictorSearch {
  readonly predictors: readonly number[]
  clusteredPredictor?: number
}

const buildResidualPlan = (
  planes: Readonly<ModularPlanes>,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
  selectedPredictors?: readonly number[],
  cachedSearch?: SingleGroupPredictorSearch,
): ModularResidualPlan => {
  return withJpegXlMemory(memory, () => {
    const clustered =
      selectedPredictors === undefined &&
      (planes.values.length > 8 ||
        (planes.values.length === 2 && planes.values.some((plane) => plane.length < 1_024)))
    let predictors =
      selectedPredictors ?? cachedSearch?.predictors ?? choosePredictors(planes, effort, memory)
    let treePredictors = predictors
    if (clustered) {
      const bestPredictor =
        cachedSearch?.clusteredPredictor ??
        bestSharedPredictor(planes, predictorCandidatesForPlanes(planes, effort), memory)
      if (cachedSearch) cachedSearch.clusteredPredictor = bestPredictor
      predictors = Object.freeze(new Array<number>(planes.values.length).fill(bestPredictor))
      treePredictors = Object.freeze([bestPredictor])
    }
    const leafWriter = new JpegXlBitWriter(memory)
    const leafToChannel = writeChannelTree(leafWriter, treePredictors)
    const channelContexts = allocateJpegXlArray(memory, Uint16Array, planes.values.length)
    for (let context = 0; context < leafToChannel.length; context += 1) {
      channelContexts[leafToChannel[context] ?? 0] = context
    }
    const originalCount = modularSampleCount(planes)
    const residuals = allocateJpegXlArray(memory, Uint32Array, originalCount)
    const residualContexts = allocateJpegXlArray(memory, Uint16Array, originalCount)
    let residualPosition = 0
    if (effort === 1 && predictors.every((predictor) => predictor === 1)) {
      for (let channel = 0; channel < planes.values.length; channel++) {
        const plane = planes.values[channel],
          width = planes.widths[channel],
          height = planes.heights[channel]
        if (!plane || width === undefined || height === undefined)
          throw invalidJpegXlInput('left residual plane is missing')
        const context = channelContexts[channel] ?? 0
        for (let y = 0; y < height; y++) {
          const row = y * width
          let left = y > 0 ? (plane[row - width] ?? 0) : 0
          for (let x = 0; x < width; x++) {
            const value = plane[row + x] ?? 0
            residuals[residualPosition] = packSigned(value - left)
            residualContexts[residualPosition++] = context
            left = value
          }
        }
      }
    } else {
      visitPlaneResiduals(
        planes,
        predictors,
        (packedResidual, channel) => {
          residuals[residualPosition] = packedResidual
          residualContexts[residualPosition] = channelContexts[channel] ?? 0
          residualPosition += 1
        },
        memory,
      )
    }
    return Object.freeze({
      predictors,
      treePredictors,
      gradientContexts: false,
      leafToChannel,
      residuals,
      residualContexts,
      clustered,
      histogramCount: clustered ? 1 : planes.values.length,
      distanceMultiplier: planes.widths.reduce((maximum, width) => Math.max(maximum, width), 0),
    })
  })
}

const learnedResidualPlan = (
  base: Readonly<ModularResidualPlan>,
  tree: NonNullable<ReturnType<typeof learnJpegXlModularTree>>,
): ModularResidualPlan => ({
  ...base,
  gradientContexts: false,
  treeNodes: tree.nodes,
  residuals: tree.residuals,
  residualContexts: tree.contexts,
  histogramCount: tree.histogramCount,
  leafToChannel: tree.histogramMap,
})

const gradientResidualPlan = (
  base: Readonly<ModularResidualPlan>,
  planes: Readonly<ModularPlanes>,
  memory?: JpegXlEncoderMemory,
): ModularResidualPlan => {
  const leafWriter = new JpegXlBitWriter(memory)
  const leafToChannel = writeChannelTree(leafWriter, base.treePredictors, true)
  const histogramCount = planes.values.length * 3
  const channelContexts = allocateJpegXlArray(memory, Uint16Array, histogramCount)
  for (let context = 0; context < leafToChannel.length; context++)
    channelContexts[leafToChannel[context] ?? 0] = context
  const residualContexts = allocateJpegXlArray(memory, Uint16Array, base.residuals.length)
  let position = 0
  for (let channel = 0; channel < planes.values.length; channel++) {
    const plane = planes.values[channel]
    const width = planes.widths[channel]
    const height = planes.heights[channel]
    if (!plane || width === undefined || height === undefined)
      throw invalidJpegXlInput('context plane is missing')
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = y * width + x
        const gradient =
          x > 0 && y > 0 ? (plane[offset - 1] ?? 0) - (plane[offset - width - 1] ?? 0) : 0
        const bucket = gradient > 0 ? 2 : gradient < 0 ? 0 : 1
        residualContexts[position++] = channelContexts[channel * 3 + bucket] ?? 0
      }
    }
  }
  return {
    ...base,
    gradientContexts: true,
    leafToChannel,
    residualContexts,
    histogramCount,
  }
}

const buildTokenPlan = (
  residualPlan: Readonly<ModularResidualPlan>,
  effort: JpegXlLosslessEffort,
  mode: 'literal' | 'lz77' | 'in-place' | 'fast-lz77',
  memory?: JpegXlEncoderMemory,
  config: Readonly<HybridUintEncoding> = defaultModularHybridConfiguration,
  maxLz77Entries = 262_144,
): ModularEntropyPlan => {
  return withJpegXlMemory(memory, () => {
    const {
      predictors,
      treePredictors,
      gradientContexts,
      leafToChannel,
      residuals,
      residualContexts,
      clustered,
      histogramCount,
      distanceMultiplier,
    } = residualPlan
    const originalCount = residuals.length
    const fastMatches = mode === 'fast-lz77'
    const useLz77 = (mode === 'lz77' || fastMatches) && effort >= 5 && originalCount >= 64
    // A three-token match can cost more than its literals. The one-pass color path
    // has no literal trial to fall back on, so use a more conservative threshold.
    const minimumMatch = fastMatches ? 8 : 3
    // Literal tokens replace one residual each. LZ77 needs the original match history.
    const packedValues =
      mode === 'in-place' ? residuals : allocateJpegXlArray(memory, Uint32Array, originalCount)
    const contexts = useLz77
      ? allocateJpegXlArray(memory, Uint16Array, packedValues.length)
      : residualContexts
    // Every match consumes at least three residuals and emits two tokens, so
    // token capacity never exceeds the original residual count.
    // All groups use a fixed-capacity match cache; collisions evict old history.
    const histories = effort >= 7 ? 4 : 1
    const capacity = useLz77
      ? Math.min(
          2 ** Math.ceil(Math.log2(originalCount * 2)),
          effort >= 7 ? maxLz77Entries : 65_536,
        )
      : 0
    const matchKeys = allocateJpegXlArray(memory, Uint32Array, capacity)
    const matchPositions = allocateJpegXlArray(memory, Int32Array, capacity * histories).fill(-1)
    const matchSlot = (hash: number): number => hash & (capacity - 1)
    const remember = (slot: number, hash: number, position: number): void => {
      const offset = slot * histories
      const sameKey = matchKeys[slot] === hash
      for (let history = histories - 1; history > 0; history -= 1)
        matchPositions[offset + history] = !sameKey
          ? -1
          : (matchPositions[offset + history - 1] ?? -1)
      matchKeys[slot] = hash
      matchPositions[offset] = position
    }
    const matchHash = (position: number): number =>
      (Math.imul(residuals[position] ?? 0, 0x1e35_a7bd) ^
        Math.imul(residuals[position + 1] ?? 0, 0x94d0_49bb) ^
        (residuals[position + 2] ?? 0)) >>>
      0
    let count = 0
    if (
      !useLz77 &&
      config.splitExponent === 4 &&
      config.msbInToken === 2 &&
      config.lsbInToken === 0
    ) {
      count = originalCount
      for (let position = 0; position < originalCount; position++) {
        const value = residuals[position] ?? 0
        if (value < 16) packedValues[position] = value
        else {
          const extra = 29 - Math.clz32(value)
          const token = 4 + extra * 4 + (value >>> extra)
          const bits = value & ((1 << extra) - 1)
          packedValues[position] = token + extra * 256 + bits * 8192
        }
      }
    } else {
      for (let position = 0; position < originalCount; ) {
        const value = residuals[position] ?? 0
        let matchPosition = -1
        let matchLength = 0
        if (useLz77 && position + 2 < originalCount) {
          const hash = matchHash(position)
          const slot = matchSlot(hash)
          for (let history = 0; history < histories; history += 1) {
            if (matchKeys[slot] !== hash) break
            const candidate = matchPositions[slot * histories + history] ?? -1
            if (candidate < 0 || position - candidate > 1_048_576) continue
            let candidateLength = 0
            // Long constant runs can cross channel planes. Split them before the
            // packed hybrid token's extra bits exceed its 32-bit storage bound.
            const maximumMatchLength = Math.min(originalCount - position, 1_048_576)
            while (
              candidateLength < maximumMatchLength &&
              (residuals[candidate + candidateLength] ?? 0) ===
                (residuals[position + candidateLength] ?? 0)
            ) {
              candidateLength += 1
            }
            if (candidateLength > matchLength) {
              matchLength = candidateLength
              matchPosition = candidate
              if (candidateLength === maximumMatchLength) break
            }
          }
          remember(matchSlot(hash), hash, position)
          if (matchLength < minimumMatch) matchPosition = -1
        }
        if (matchPosition >= 0) {
          const lengthPacked = encodeHybridUintPacked(matchLength - 3, {
            splitExponent: 0,
            msbInToken: 0,
            lsbInToken: 0,
          })
          packedValues[count] = (lengthPacked & ~255) | (224 + (lengthPacked & 255))
          contexts[count] = residualContexts[position] ?? 0
          count += 1
          const distance = position - matchPosition
          const distanceCode =
            distance === distanceMultiplier
              ? 0
              : distance === 1
                ? 1
                : distance === distanceMultiplier + 1
                  ? 2
                  : distance === distanceMultiplier - 1
                    ? 3
                    : distance === distanceMultiplier * 2
                      ? 4
                      : distance === 2
                        ? 5
                        : distance + 119
          packedValues[count] = encodeHybridUintPacked(distanceCode, config)
          contexts[count] = leafToChannel.length
          count += 1
          const matchEnd = position + matchLength
          position += 1
          while (position < matchEnd) {
            if (position + 2 < originalCount) {
              const hash = matchHash(position)
              remember(matchSlot(hash), hash, position)
            }
            position += 1
          }
          continue
        }
        packedValues[count] = encodeHybridUintPacked(value, config)
        contexts[count] = residualContexts[position] ?? 0
        count += 1
        position += 1
      }
    }
    const frequencies = Array.from({ length: histogramCount }, () =>
      allocateJpegXlArray(memory, Uint32Array, 256),
    )
    const entropyContextMap = allocateJpegXlArray(
      memory,
      Uint8Array,
      leafToChannel.length + (useLz77 ? 1 : 0),
    )
    for (let context = 0; context < leafToChannel.length; context += 1) {
      entropyContextMap[context] = clustered ? 0 : (leafToChannel[context] ?? 0)
    }
    // Separate match distances from color residuals on large groups.
    if (useLz77 && fastMatches) {
      entropyContextMap[leafToChannel.length] = histogramCount
      frequencies.push(allocateJpegXlArray(memory, Uint32Array, 256))
    }
    for (let position = 0; position < count; position += 1) {
      const context = contexts[position] ?? 0
      const histogram = frequencies[entropyContextMap[context] ?? 0]
      if (!histogram) throw invalidJpegXlInput('Modular histogram is missing')
      const token = (packedValues[position] ?? 0) & 255
      histogram[token] = (histogram[token] ?? 0) + 1
    }
    return Object.freeze({
      predictors,
      treePredictors,
      gradientContexts,
      leafToChannel,
      entropyContextMap,
      frequencies: Object.freeze(frequencies),
      packedValues:
        count === packedValues.length
          ? packedValues
          : copyJpegXlArray(memory, Uint32Array, packedValues.subarray(0, count)),
      contexts:
        count === contexts.length
          ? contexts
          : copyJpegXlArray(memory, Uint16Array, contexts.subarray(0, count)),
      lz77: useLz77,
      ...(residualPlan.treeOffsets ? { treeOffsets: residualPlan.treeOffsets } : {}),
      ...(residualPlan.treeNodes ? { treeNodes: residualPlan.treeNodes } : {}),
    })
  })
}

const buildEntropyPlan = (
  planes: Readonly<ModularPlanes>,
  effort: JpegXlLosslessEffort,
  allowLz77 = true,
  memory?: JpegXlEncoderMemory,
  gradientContexts = false,
  cachedSearch?: SingleGroupPredictorSearch,
): ModularEntropyPlan =>
  withJpegXlMemory(memory, () => {
    const base = buildResidualPlan(
      planes,
      effort,
      memory,
      gradientContexts
        ? (cachedSearch?.predictors ?? choosePredictors(planes, effort, memory))
        : undefined,
      cachedSearch,
    )
    const residualPlan =
      gradientContexts && !base.clustered ? gradientResidualPlan(base, planes, memory) : base
    return buildTokenPlan(residualPlan, effort, allowLz77 ? 'lz77' : 'in-place', memory)
  })

const writeAnsPixels = (
  writer: JpegXlBitWriter,
  plan: Readonly<ModularEntropyPlan>,
  encoding: Readonly<AnsEncoding>,
): void => {
  const memory = writer.memory
  withJpegXlMemory(memory, () => {
    writeAnsPackedValues(
      writer,
      plan.packedValues,
      plan.contexts,
      plan.packedValues.length,
      encoding,
    )
  })
}

const writeModularRct = (writer: JpegXlBitWriter, beginChannel: number, type = 6): void => {
  writeU32(writer, 0, jpegXlZeroToThreeDistribution)
  writeU32(writer, beginChannel, jpegXlModularChannelDistribution)
  writeU32(writer, type, [
    { value: 6 },
    { bits: 2, offset: 0 },
    { bits: 4, offset: 2 },
    { bits: 6, offset: 10 },
  ])
}

const writeModularPalette = (
  writer: JpegXlBitWriter,
  beginChannel: number,
  palette: Readonly<{
    channelCount: number
    colorCount: number
    deltaCount: number
    predictor: number
  }>,
): void => {
  writeU32(writer, 1, jpegXlZeroToThreeDistribution)
  writeU32(writer, beginChannel, jpegXlModularChannelDistribution)
  writeU32(writer, palette.channelCount, [
    { value: 1 },
    { value: 3 },
    { value: 4 },
    { bits: 13, offset: 1 },
  ])
  writeU32(writer, palette.colorCount, [
    { bits: 8, offset: 0 },
    { bits: 10, offset: 256 },
    { bits: 12, offset: 1_280 },
    { bits: 16, offset: 5_376 },
  ])
  writeU32(writer, palette.deltaCount, [
    { value: 0 },
    { bits: 8, offset: 1 },
    { bits: 10, offset: 257 },
    { bits: 16, offset: 1_281 },
  ])
  writer.writeBits(palette.predictor, 4)
}

export const writeModularHeader = (
  writer: JpegXlBitWriter,
  useGlobalTree: boolean,
  transforms: Readonly<ModularTransforms> = Object.freeze({ useRct: false }),
): void => {
  writer.writeBits(useGlobalTree ? 1 : 0, 1)
  writer.writeBits(1, 1)
  const transformCount =
    (transforms.useRct ? 1 : 0) +
    (transforms.scalarPalettes?.length ?? 0) +
    (transforms.indexRct ? 1 : 0) +
    (transforms.palette ? 1 : 0) +
    (transforms.squeeze && transforms.squeeze.length > 0 ? 1 : 0)
  writeU32(writer, transformCount, [
    { value: 0 },
    { value: 1 },
    { bits: 4, offset: 2 },
    { bits: 8, offset: 18 },
  ])
  if (transforms.useRct) writeModularRct(writer, 0, transforms.rctType ?? 6)
  if (transforms.palette) writeModularPalette(writer, 0, transforms.palette)
  if (transforms.scalarPalettes) {
    for (let channel = 0; channel < transforms.scalarPalettes.length; channel++)
      writeModularPalette(writer, channel * 2, {
        channelCount: 1,
        colorCount: transforms.scalarPalettes[channel] ?? 0,
        deltaCount: 0,
        predictor: 0,
      })
  }
  if (transforms.indexRct) writeModularRct(writer, 3)
  if (transforms.squeeze && transforms.squeeze.length > 0) {
    writeU32(writer, 2, jpegXlZeroToThreeDistribution)
    writeU32(writer, transforms.squeeze.length, [
      { value: 0 },
      { bits: 4, offset: 1 },
      { bits: 6, offset: 9 },
      { bits: 8, offset: 41 },
    ])
    for (const parameter of transforms.squeeze) {
      writer.writeBits(parameter.horizontal ? 1 : 0, 1)
      writer.writeBits(1, 1)
      writeU32(writer, parameter.beginChannel, jpegXlModularChannelDistribution)
      writeU32(writer, parameter.channelCount, [
        { value: 1 },
        { value: 2 },
        { value: 3 },
        { bits: 4, offset: 4 },
      ])
    }
  }
}

const encodeFastSingleGroupSection = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  memory?: JpegXlEncoderMemory,
  sizeFloor?: Uint8Array,
): Uint8Array => {
  return withJpegXlMemory(memory, () => {
    const writer = new JpegXlBitWriter(memory)
    writer.writeBits(1, 1)
    writer.writeBits(0, 1)
    writeModularHeader(writer, false)
    writeModularTree(writer)
    const frequencies = leftResidualFrequencies(pixels, width, 0, 0, width, height, format, memory)
    const encoding = writePrefixCode(writer, 1, frequencies)
    if (sizeFloor) {
      let bits = writer.bitPosition
      for (let token = 0; token < frequencies.length; token++) {
        bits +=
          (frequencies[token] ?? 0) *
          ((encoding.lengths[token] ?? 0) + (token >= 256 ? token - 248 : 0))
      }
      // Strictly larger payloads lose; equal byte lengths retain the original prefix tie.
      if (bits > sizeFloor.length * 8) return sizeFloor
    }
    writeLeftResiduals(writer, pixels, width, 0, 0, width, height, format, encoding)
    return writer.finish()
  })
}

const writeModularGlobalHeader = (
  writer: JpegXlBitWriter,
  frequencies: Uint32Array,
  useRct = false,
) => {
  writer.writeBits(1, 1)
  writer.writeBits(1, 1)
  writeModularTree(writer)
  const encoding = writePrefixCode(writer, 1, frequencies)
  writeModularHeader(writer, true, { useRct })
  return encoding
}

const encodeFastFrameSections = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  memory?: JpegXlEncoderMemory,
): readonly Uint8Array[] => {
  return withJpegXlMemory(memory, () => {
    const groupDimension = 1_024
    const groupsAcross = Math.ceil(width / groupDimension)
    const groupsDown = Math.ceil(height / groupDimension)
    const frequencies = allocateJpegXlArray(memory, Uint32Array, 512)
    for (let groupY = 0; groupY < groupsDown; groupY += 1) {
      for (let groupX = 0; groupX < groupsAcross; groupX += 1) {
        const originX = groupX * groupDimension
        const originY = groupY * groupDimension
        const groupFrequencies = leftResidualFrequencies(
          pixels,
          width,
          originX,
          originY,
          Math.min(groupDimension, width - originX),
          Math.min(groupDimension, height - originY),
          format,
          memory,
        )
        for (let token = 0; token < frequencies.length; token += 1) {
          frequencies[token] = (frequencies[token] ?? 0) + (groupFrequencies[token] ?? 0)
        }
      }
    }
    const globalWriter = new JpegXlBitWriter(memory)
    const encoding = writeModularGlobalHeader(globalWriter, frequencies)
    const dcGroupDimension = groupDimension * 8
    const dcGroupCount = Math.ceil(width / dcGroupDimension) * Math.ceil(height / dcGroupDimension)
    const sections: Uint8Array[] = [
      globalWriter.finish(),
      allocateJpegXlArray(memory, Uint8Array, 0),
    ]
    for (let index = 0; index < dcGroupCount; index += 1)
      sections.push(allocateJpegXlArray(memory, Uint8Array, 0))
    let sectionBytes = jpegXlPartsByteLength(sections)
    for (let groupY = 0; groupY < groupsDown; groupY += 1) {
      for (let groupX = 0; groupX < groupsAcross; groupX += 1) {
        const originX = groupX * groupDimension
        const originY = groupY * groupDimension
        const groupWidth = Math.min(groupDimension, width - originX)
        const groupHeight = Math.min(groupDimension, height - originY)
        const writer = new JpegXlBitWriter(
          memory,
          (memory?.outputLimit ?? 134_217_728) - sectionBytes,
        )
        writeModularHeader(writer, true)
        writeLeftResiduals(
          writer,
          pixels,
          width,
          originX,
          originY,
          groupWidth,
          groupHeight,
          format,
          encoding,
        )
        const section = writer.finish()
        sections.push(section)
        sectionBytes += section.length
      }
    }
    return Object.freeze(sections)
  })
}

const fastPlanePrediction = (
  predictor: number,
  left: number,
  top: number,
  topLeft: number,
): number =>
  predictor === 1
    ? left
    : predictor === 2
      ? top
      : Math.max(Math.min(left, top), Math.min(Math.max(left, top), left + top - topLeft))

const encodeChannelPrefixGroup = (
  planes: Readonly<ModularPlanes>,
  useRct: boolean,
  memory?: JpegXlEncoderMemory,
): {
  bytes: Uint8Array
  plan: ModularResidualPlan
} => {
  return withJpegXlMemory(memory, () => {
    const predictors = [...chooseGroupPredictors(planes, 3, memory)]
    const offsets = allocateJpegXlArray(memory, Int32Array, planes.values.length)
    // The prefix, literal ANS and LZ77 trials all use the same predictions.
    const residuals = allocateJpegXlArray(memory, Uint32Array, modularSampleCount(planes))
    const frequencies: Uint32Array[] = []
    let position = 0
    for (let channel = 0; channel < planes.values.length; channel++) {
      const plane = planes.values[channel]
      const width = planes.widths[channel]
      const height = planes.heights[channel]
      const predictor = predictors[channel]
      if (!plane || width === undefined || height === undefined || predictor === undefined)
        throw invalidJpegXlInput('prefix group plane is missing')
      const counts = allocateJpegXlArray(memory, Uint32Array, 512)
      const first = plane[0] ?? 0
      let constant = true
      for (let y = 0; y < height; y++) {
        const row = y * width
        const previous = row - width
        let left = y > 0 ? (plane[previous] ?? 0) : 0
        for (let x = 0; x < width; x++) {
          const sample = plane[row + x] ?? 0
          const top = y > 0 ? (plane[previous + x] ?? 0) : left
          const topLeft = x > 0 && y > 0 ? (plane[previous + x - 1] ?? 0) : left
          const residual = packSigned(sample - fastPlanePrediction(predictor, left, top, topLeft))
          residuals[position++] = residual
          const token = hybridToken(residual)
          counts[token] = (counts[token] ?? 0) + 1
          if (sample !== first) constant = false
          left = sample
        }
      }
      if (constant) {
        // A leaf offset makes every residual zero, including the first sample.
        // Merely giving a constant alpha plane its own histogram still costs a bit per pixel.
        predictors[channel] = 0
        offsets[channel] = first
        residuals[position - plane.length] = 0
        counts.fill(0)
        counts[0] = plane.length
      }
      frequencies.push(counts)
    }
    const writer = new JpegXlBitWriter(memory)
    writeModularHeader(writer, false, { useRct })
    const contexts = writeChannelTree(writer, predictors, false, offsets)
    const encodings = writeChannelPrefixCode(writer, contexts, frequencies)
    const residualContexts = allocateJpegXlArray(memory, Uint16Array, residuals.length)
    position = 0
    for (let channel = 0; channel < planes.values.length; channel++) {
      const plane = planes.values[channel]
      const encoding = encodings[channel]
      if (!plane || !encoding) throw invalidJpegXlInput('prefix group encoding is missing')
      const end = position + plane.length
      residualContexts.fill(contexts.indexOf(channel), position, end)
      if (predictors[channel] !== 0)
        for (; position < end; position++)
          writeHybridUint(writer, residuals[position] ?? 0, encoding)
      position = end
    }
    return {
      bytes: writer.finish(),
      plan: {
        predictors,
        treePredictors: predictors,
        treeOffsets: offsets,
        gradientContexts: false,
        leafToChannel: contexts,
        residuals,
        residualContexts,
        clustered: false,
        histogramCount: planes.values.length,
        distanceMultiplier: planes.widths[0] ?? 0,
      },
    }
  })
}

const encodeFastChannelGroup = (
  planes: Readonly<ModularPlanes>,
  useRct: boolean,
  outputLimit: number,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
): Promise<Uint8Array> =>
  withJpegXlMemoryAsync(memory, async () => {
    const { bytes, plan } = encodeChannelPrefixGroup(planes, useRct, memory)
    await checkpoint?.()
    const transforms = { useRct }
    const ans = encodeAdaptiveGroup(plan, 1, false, outputLimit, memory, transforms)
    await checkpoint?.()
    // One match history gives repeated residuals a bounded alternative to literal coding.
    const lz = encodeAdaptiveGroup(plan, 5, true, outputLimit, memory, transforms)
    let selected = ans.length < bytes.length ? ans : bytes
    if (lz.length < selected.length) selected = lz
    return selected
  })

// At least 131,072 pixels amortize the gradient histograms and sampled RCT search.
// Use the largest actual tile to keep narrow strips on the small-group policy.
const hasLargeTile = (width: number, height: number): boolean =>
  Math.min(width, 1024) * Math.min(height, 1024) >= 131_072

// Fuse prediction and the signed left-minus-top-left context from gradientResidualPlan.
// There is no intermediate channel-context image and no second pass over the planes.
const fastGradientPlan = (
  planes: Readonly<ModularPlanes>,
  memory?: JpegXlEncoderMemory,
): ModularResidualPlan => {
  const predictors = chooseGroupPredictors(planes, 3, memory)
  const leafToChannel = writeChannelTree(new JpegXlBitWriter(memory), predictors, true)
  const residuals = allocateJpegXlArray(memory, Uint32Array, modularSampleCount(planes))
  const residualContexts = allocateJpegXlArray(memory, Uint16Array, residuals.length)
  let position = 0
  for (let channel = 0; channel < planes.values.length; channel++) {
    const plane = planes.values[channel]
    const width = planes.widths[channel]
    const height = planes.heights[channel]
    const predictor = predictors[channel]
    if (!plane || width === undefined || height === undefined || predictor === undefined)
      throw invalidJpegXlInput('fast gradient plane is missing')
    const negative = leafToChannel.indexOf(channel * 3)
    const flat = leafToChannel.indexOf(channel * 3 + 1)
    const positive = leafToChannel.indexOf(channel * 3 + 2)
    for (let y = 0; y < height; y++) {
      const row = y * width
      let left = y > 0 ? (plane[row - width] ?? 0) : 0
      let topLeft = left
      for (let x = 0; x < width; x++) {
        const value = plane[row + x] ?? 0
        const top = y > 0 ? (plane[row - width + x] ?? 0) : left
        const previous = y > 0 ? topLeft : left
        residuals[position] = packSigned(
          value - fastPlanePrediction(predictor, left, top, previous),
        )
        residualContexts[position++] =
          left === previous ? flat : left > previous ? positive : negative
        topLeft = top
        left = value
      }
    }
  }
  return {
    predictors,
    treePredictors: predictors,
    gradientContexts: true,
    leafToChannel,
    residuals,
    residualContexts,
    clustered: false,
    histogramCount: leafToChannel.length,
    distanceMultiplier: planes.widths[0] ?? 0,
  }
}

export const encodeFastModularTile = (
  width: number,
  height: number,
  pixels: Uint8Array,
  format: ModularPixelFormat,
  limit: number,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
  sourceWidth = width,
  originX = 0,
  originY = 0,
  singleGroup = false,
): Promise<Uint8Array> =>
  withJpegXlMemoryAsync(memory, async () => {
    const planes = createModularPlanes(
      pixels,
      sourceWidth,
      originX,
      originY,
      width,
      height,
      format,
      false,
      memory,
    )
    if (isRgb8(format) && hasLargeTile(width, height)) {
      const rctType = chooseJpegXlModularRct(
        pixels,
        width,
        height,
        format,
        6,
        memory,
        originX,
        originY,
        sourceWidth,
        1024,
      )
      if (rctType !== 0) applyModularRct(planes.values, 0, rctType)
      const plan = fastGradientPlan(planes, memory)
      for (const plane of planes.values) memory?.release(plane)
      const repeated = hasRepeatedColorResiduals(plan.residuals, planes.values.length)
      await checkpoint?.()
      const tokens = buildTokenPlan(plan, 5, repeated ? 'fast-lz77' : 'in-place', memory)
      if (repeated) {
        memory?.release(plan.residuals)
        memory?.release(plan.residualContexts)
      }
      return serializeModularAnsGroup(
        tokens,
        limit,
        memory,
        { useRct: rctType !== 0, rctType },
        defaultModularHybridConfiguration,
        singleGroup,
      )
    }
    const raw = await encodeFastChannelGroup(planes, false, limit, memory, checkpoint)
    if (planes.values.length < 3) return raw
    applyModularRct(planes.values)
    const rct = await encodeFastChannelGroup(planes, true, limit, memory, checkpoint)
    return rct.length < raw.length ? rct : raw
  })

const encodeChannelPrefixFrameSections = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
  groupDimension = 1024,
  workers?: JpegXlTileWorkers,
): Promise<readonly Uint8Array[]> => {
  return withJpegXlMemoryAsync(memory, async () => {
    const globalWriter = new JpegXlBitWriter(memory)
    writeModularGlobalHeader(globalWriter, copyJpegXlArray(memory, Uint32Array, [1]))
    const sections: Uint8Array[] = [
      globalWriter.finish(),
      allocateJpegXlArray(memory, Uint8Array, 0),
    ]
    const dcDimension = groupDimension * 8
    const dcGroups = Math.ceil(width / dcDimension) * Math.ceil(height / dcDimension)
    for (let group = 0; group < dcGroups; group++)
      sections.push(allocateJpegXlArray(memory, Uint8Array, 0))
    const across = Math.ceil(width / groupDimension)
    const groups = across * Math.ceil(height / groupDimension)
    const local = (index: number, limit: number) => {
      const x = (index % across) * groupDimension
      const y = Math.floor(index / across) * groupDimension
      return encodeFastModularTile(
        Math.min(groupDimension, width - x),
        Math.min(groupDimension, height - y),
        pixels,
        format,
        limit,
        memory,
        checkpoint,
        width,
        x,
        y,
      )
    }
    for (let index = 0; index < groups; ) {
      await checkpoint?.()
      const limit = resolveJpegXlLimits().maxCodestreamBytes - jpegXlPartsByteLength(sections)
      if (workers) {
        const batch = await workers.batch(
          pixels,
          format,
          groupDimension,
          index,
          groups - index,
          limit,
          () => local(index, limit),
        )
        sections.push(...batch)
        index += batch.length
      } else {
        sections.push(await local(index, limit))
        index++
      }
    }
    return Object.freeze(sections)
  })
}

const hasRepeatedColorResiduals = (residuals: Uint32Array, channels: number): boolean => {
  const count = residuals.length / channels
  if (count <= 32_768) return true
  const colorChannels = channels === 4 ? 3 : channels
  // Above 32,768 pixels, the bounded sample count is always 2,048.
  const samples = 2048
  let repeated = 0
  for (let sample = 0; sample < samples; sample++) {
    const position = Math.floor((sample * (count - 2)) / samples)
    let same = true
    for (let channel = 0; channel < colorChannels; channel++) {
      const at = channel * count + position
      if (residuals[at] !== residuals[at + 1] || residuals[at] !== residuals[at + 2]) {
        same = false
        break
      }
    }
    if (same) repeated++
  }
  return repeated >= 512
}

const encodeSingleGroupSection = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
  maximumPaletteColors = 1024,
  sourceChannels?: 4,
  budgetBytes?: number,
): Promise<Uint8Array> => {
  return withJpegXlMemoryAsync(memory, async () => {
    const candidateLimit = resolveJpegXlLimits().maxCodestreamBytes
    // The lossy exact-palette check only asks whether this stream fits its budget.
    // On the measured corpus a learned tree shrinks its fixed-context input by at
    // most 2.9 times, so a learned search starting above 4 times the budget cannot
    // change that answer and is skipped. Without a budget every search runs.
    const beyondBudget = (bytes: number): boolean =>
      budgetBytes !== undefined && bytes > budgetBytes * 4
    const smallestCandidate = (): number =>
      candidates.reduce((smallest, candidate) => Math.min(smallest, candidate.length), Infinity)
    const predictorSearches = new WeakMap<
      Readonly<PreparedModularPlanes>,
      SingleGroupPredictorSearch
    >()
    let effortOneResiduals: Readonly<ModularResidualPlan> | undefined
    let effortOneRepeated = false
    const encodePrepared = (
      prepared: Readonly<PreparedModularPlanes>,
      allowLz77: boolean,
      gradientContexts = false,
      outputLimit = candidateLimit,
    ): Uint8Array => {
      return withJpegXlMemory(memory, () => {
        let search = predictorSearches.get(prepared)
        if (!search) {
          search = {
            predictors: choosePredictors(prepared.planes, effort, memory),
          }
          predictorSearches.set(prepared, search)
        }
        const plan = effortOneResiduals
          ? buildTokenPlan(effortOneResiduals, 5, allowLz77 ? 'lz77' : 'literal', memory)
          : buildEntropyPlan(prepared.planes, effort, allowLz77, memory, gradientContexts, search)
        return serializeModularAnsGroup(
          plan,
          outputLimit,
          memory,
          prepared.transforms,
          defaultModularHybridConfiguration,
          true,
        )
      })
    }
    const encodeSpatial = (
      planes: Readonly<ModularPlanes>,
      transforms: Readonly<ModularTransforms>,
      searches: JpegXlLosslessEffort = 3,
    ) =>
      encodeAdaptiveGroup(
        buildResidualPlan(planes, 1, memory, chooseGroupPredictors(planes, searches, memory)),
        7,
        true,
        candidateLimit,
        memory,
        transforms,
        defaultModularHybridConfiguration,
        true,
      )
    const rawPlanes = () =>
      createModularPlanes(pixels, width, 0, 0, width, height, format, false, memory, sourceChannels)
    const { prepared, multipliers } = withJpegXlMemory(memory, () => {
      const raw = rawPlanes()
      // The preparation below may transform the raw planes in place.
      const multipliers =
        maximumPaletteColors === 1024 ? channelMultipliers(raw, format, effort) : undefined
      const prepared = prepareSingleGroupPlanes(
        raw,
        pixels,
        width,
        height,
        format,
        effort,
        memory,
        maximumPaletteColors,
        sourceChannels,
      )
      return { prepared, multipliers }
    })
    if (effort !== 1) await checkpoint?.()
    const candidates: Uint8Array[] = []
    let spatial = false
    try {
      const initial = withJpegXlMemory(memory, () => {
        if (effort === 1) effortOneResiduals = buildResidualPlan(prepared.planes, effort, memory)
        let repeated: Uint8Array | undefined
        if (
          effort === 1 &&
          effortOneResiduals &&
          effortOneResiduals.residuals.length >= 64 &&
          hasRepeatedColorResiduals(effortOneResiduals.residuals, prepared.planes.values.length)
        ) {
          try {
            repeated = encodePrepared(prepared, true)
          } catch (error) {
            rethrowJpegXlNonLimitError(error)
          }
        }
        let bytes: Uint8Array
        try {
          bytes = encodePrepared(prepared, false, false, repeated?.length ?? candidateLimit)
        } catch (error) {
          if (
            !repeated ||
            !isLimitExceeded(error) ||
            error.message !== 'JPEG XL encoded output exceeds maxOutputBytes'
          )
            throw error
          bytes = repeated
        }
        if (repeated && repeated.length < bytes.length) bytes = repeated
        return {
          bytes,
          residuals: effortOneResiduals,
          repeated: repeated !== undefined,
        }
      })
      candidates.push(initial.bytes)
      effortOneRepeated = initial.repeated
    } catch (error) {
      if (effort !== 1 || !effortOneResiduals || !isLimitExceeded(error)) throw error
      // The failed scope has already released the optional cache; preserve the former stream.
      effortOneResiduals = undefined
      candidates.push(encodePrepared(prepared, false))
    }
    if (
      effort >= 5 ||
      (effortOneResiduals &&
        effortOneResiduals.residuals.length >= 64 &&
        hasRepeatedColorResiduals(effortOneResiduals.residuals, prepared.planes.values.length))
    ) {
      if (effort !== 1) await checkpoint?.()
      try {
        if (!effortOneRepeated) candidates.push(encodePrepared(prepared, true))
        if (effort === 1) {
          candidates.push(
            withJpegXlMemory(memory, () => encodeSpatial(prepared.planes, prepared.transforms)),
          )
          spatial = true
        }
      } catch (error) {
        if (effort !== 1 || !isLimitExceeded(error)) throw error
      }
    }
    if (effort >= 5 && !prepared.transforms.squeeze && prepared.planes.values.length <= 4) {
      await checkpoint?.()
      candidates.push(encodePrepared(prepared, false, true))
      await checkpoint?.()
      candidates.push(encodePrepared(prepared, true, true))
    }
    const learnedEligible =
      effort >= 7 &&
      prepared.planes.values.length <= 4 &&
      !prepared.transforms.squeeze &&
      !prepared.transforms.scalarPalettes
    if (learnedEligible && !beyondBudget(smallestCandidate())) {
      await checkpoint?.()
      try {
        const learned = await encodeGroupCandidate(
          prepared,
          effort,
          candidateLimit,
          memory,
          checkpoint,
          true,
        )
        if (prepared.transforms.palette) {
          const smallest = candidates.reduce((smallest, candidate) =>
            candidate.length < smallest.length ? candidate : smallest,
          )
          if (learned.bytes.length < smallest.length) {
            memory?.release(smallest)
            candidates[candidates.indexOf(smallest)] = learned.bytes
          } else memory?.release(learned.bytes)
        } else candidates.push(learned.bytes)
      } catch (error) {
        if (!prepared.transforms.palette || !isLimitExceeded(error)) throw error
      }
    }
    if (
      (spatial || learnedEligible) &&
      !prepared.transforms.palette &&
      format !== 'gray8' &&
      format !== 'gray16' &&
      !beyondBudget(smallestCandidate())
    ) {
      const current = prepared.transforms.useRct ? 6 : 0
      try {
        const type = chooseJpegXlModularRct(
          pixels,
          width,
          height,
          format,
          current,
          memory,
          0,
          0,
          width,
          4096,
          sourceChannels,
        )
        if (type !== current) {
          await checkpoint?.()
          const alternative = await withJpegXlMemoryAsync(memory, async () => {
            const transforms = { useRct: type !== 0, rctType: type }
            const planes = createModularPlanes(
              pixels,
              width,
              0,
              0,
              width,
              height,
              format,
              false,
              memory,
              sourceChannels,
            )
            if (type !== 0) applyModularRct(planes.values, 0, type)
            if (effort === 1) return encodeSpatial(planes, transforms, 5)
            return (
              await encodeGroupCandidate(
                { planes, transforms },
                effort,
                candidateLimit,
                memory,
                checkpoint,
                true,
              )
            ).bytes
          })
          candidates.push(alternative)
        }
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
    }
    if (prepared.transforms.squeeze) {
      const channelCount = format.startsWith('rgba') ? 4 : format.startsWith('rgb') ? 3 : 1
      const rawBase = Object.freeze({
        planes: createModularPlanes(
          pixels,
          width,
          0,
          0,
          width,
          height,
          format,
          false,
          memory,
          sourceChannels,
        ),
        transforms: Object.freeze({ useRct: false }),
      })
      await checkpoint?.()
      candidates.push(encodePrepared(rawBase, false))
      await checkpoint?.()
      candidates.push(encodePrepared(rawBase, true))
      if (channelCount >= 3) {
        const rctBase = Object.freeze({
          planes: createModularPlanes(
            pixels,
            width,
            0,
            0,
            width,
            height,
            format,
            true,
            memory,
            sourceChannels,
          ),
          transforms: Object.freeze({ useRct: true }),
        })
        await checkpoint?.()
        candidates.push(encodePrepared(rctBase, false))
        await checkpoint?.()
        candidates.push(encodePrepared(rctBase, true))
      }
    }
    if (
      effort >= 7 &&
      isRgb8(format) &&
      width * height <= 1_048_576 &&
      prepared.transforms.palette?.deltaCount === 0
    ) {
      // Actual encoded bytes choose the order; the original palette remains a size floor.
      // RGB and RGBA input search the same orders, so opaque layouts compress alike.
      // The search is optional: a working-limit refusal keeps the complete earlier candidates.
      // An order equal to the first-seen order or to an earlier order would repeat a finished
      // search with identical bytes, so only new orders are encoded.
      const searched: Uint16Array[] = []
      for (const mode of ['luma', 'morton', 'hue'] as const) {
        await checkpoint?.()
        let candidate: Uint8Array
        try {
          const order = paletteOrder(prepared, mode, memory)
          if (repeatsPaletteOrder(order, searched)) continue
          searched.push(order)
          candidate = await withJpegXlMemoryAsync(memory, async () => {
            const ordered = reorderPalettePlanes(prepared, order, memory)
            const variants = [encodePrepared(ordered, false), encodePrepared(ordered, true)]
            await checkpoint?.()
            variants.push(encodePrepared(ordered, false, true))
            await checkpoint?.()
            variants.push(encodePrepared(ordered, true, true))
            await checkpoint?.()
            const floor = variants.reduce((smallest, value) =>
              value.length < smallest.length ? value : smallest,
            )
            if (!beyondBudget(floor.length))
              try {
                const extra = await withJpegXlMemoryAsync(memory, async () => {
                  const candidate = await encodeGroupCandidate(
                    ordered,
                    effort,
                    candidateLimit,
                    memory,
                    checkpoint,
                    true,
                  )
                  if (candidate.bytes.length >= floor.length) return undefined
                  return candidate.bytes
                })
                if (extra) variants.push(extra)
              } catch (error) {
                rethrowJpegXlNonLimitError(error)
              }
            return variants.reduce((smallest, variant) =>
              variant.length < smallest.length ? variant : smallest,
            )
          })
        } catch (error) {
          rethrowJpegXlNonLimitError(error)
          continue
        }
        candidates.push(candidate)
      }
    }
    // The 256-color search repeats the whole learned search. On the measured opaque images it
    // never won and took up to half of the effort-7 time; with varying alpha it saved 63%.
    // Effort 7 skips it for opaque samples.
    if (
      (prepared.transforms.palette?.colorCount ?? 0) > 256 &&
      (effort !== 7 ||
        format === 'rgba16' ||
        (format === 'rgba8' && sourceChannels === undefined && !hasOpaque8BitAlpha(pixels)))
    ) {
      await checkpoint?.()
      // Keep the former 256-color decision as a size floor for the expanded candidate.
      candidates.push(
        await encodeSingleGroupSection(
          pixels,
          width,
          height,
          format,
          effort,
          memory,
          checkpoint,
          256,
          sourceChannels,
          budgetBytes,
        ),
      )
    }
    if (multipliers) {
      await checkpoint?.()
      const reuse =
        !prepared.transforms.useRct && !prepared.transforms.squeeze && !prepared.transforms.palette
      const candidate = tryMultiplierGroup(
        reuse ? () => prepared.planes : rawPlanes,
        multipliers,
        { useRct: false },
        smallestCandidate(),
        true,
        memory,
      )
      if (candidate) candidates.push(candidate.bytes)
    }
    return candidates.reduce((smallest, candidate) =>
      candidate.length < smallest.length ? candidate : smallest,
    )
  })
}

const chooseMultiGroupRct = (
  pixels: Uint8Array,
  format: ModularPixelFormat,
  sourceChannels?: 4,
): boolean => {
  if (format.startsWith('gray')) return false
  const channels = format.startsWith('rgba') ? 4 : 3
  const high = format.endsWith('16')
  const sampleBytes = high ? 2 : 1
  const stride = (sourceChannels ?? channels) * sampleBytes
  const count = pixels.length / stride
  const step = Math.max(1, Math.floor(count / 4_096))
  let difference = 0
  let samples = 0
  for (let index = 0; index < count; index += step) {
    const offset = index * stride
    const red = high
      ? (pixels[offset] ?? 0) * 256 + (pixels[offset + 1] ?? 0)
      : (pixels[offset] ?? 0)
    const green = high
      ? (pixels[offset + 2] ?? 0) * 256 + (pixels[offset + 3] ?? 0)
      : (pixels[offset + 1] ?? 0)
    const blue = high
      ? (pixels[offset + 4] ?? 0) * 256 + (pixels[offset + 5] ?? 0)
      : (pixels[offset + 2] ?? 0)
    difference += Math.abs(red - green) + Math.abs(green - blue)
    samples++
  }
  return difference / Math.max(1, samples) < 128 * (high ? 257 : 1)
}

const serializeModularAnsGroup = (
  plan: Readonly<ModularEntropyPlan>,
  outputLimit: number,
  memory: JpegXlEncoderMemory | undefined,
  transforms: Readonly<ModularTransforms>,
  config: Readonly<HybridUintEncoding>,
  singleGroup: boolean,
  bitLength?: { value: number },
): Uint8Array =>
  withJpegXlMemory(memory, () => {
    const writer = new JpegXlBitWriter(memory, outputLimit)
    if (singleGroup) {
      writer.writeBits(1, 1)
      writer.writeBits(0, 1)
    }
    writeModularHeader(writer, false, transforms)
    if (plan.treeNodes) writeLearnedTree(writer, plan.treeNodes)
    else
      writeChannelTree(
        writer,
        plan.treePredictors,
        plan.gradientContexts,
        plan.treeOffsets,
        plan.treeMultipliers,
      )
    const encoding = writeAnsCode(
      writer,
      plan.entropyContextMap,
      plan.frequencies,
      config,
      plan.lz77,
    )
    writeAnsPixels(writer, plan, encoding)
    if (bitLength) bitLength.value = writer.bitPosition
    return writer.finish()
  })

const encodeAdaptiveGroup = (
  residualPlan: Readonly<ModularResidualPlan>,
  effort: JpegXlLosslessEffort,
  allowLz77: boolean,
  outputLimit: number,
  memory?: JpegXlEncoderMemory,
  transforms: Readonly<ModularTransforms> = { useRct: false },
  config: Readonly<HybridUintEncoding> = defaultModularHybridConfiguration,
  singleGroup = false,
  maxLz77Entries = 262_144,
): Uint8Array =>
  withJpegXlMemory(memory, () => {
    const plan = buildTokenPlan(
      residualPlan,
      effort,
      allowLz77 ? 'lz77' : 'literal',
      memory,
      config,
      maxLz77Entries,
    )
    return serializeModularAnsGroup(plan, outputLimit, memory, transforms, config, singleGroup)
  })

/** Candidate for the separate VarDCT alpha plane, retaining the former complete-bit cost. */
export const encodeRepeatedJpegXlAlphaGroup = (
  values: Int32Array,
  width: number,
  height: number,
  originalBits: number,
  config: Readonly<HybridUintEncoding>,
  memory: JpegXlEncoderMemory | undefined,
  outputLimit: number,
  paletteSearch = true,
): Readonly<{ bytes: Uint8Array; bitLength: number }> | undefined =>
  withJpegXlMemory(memory, () => {
    const planes = { values: [values], widths: [width], heights: [height] }
    let selected: Readonly<{ bytes: Uint8Array; bitLength: number }> | undefined
    let smallestBits = originalBits
    for (const predictor of [5, 1]) {
      try {
        const alternative = withJpegXlMemory(memory, () => {
          const base = buildResidualPlan(planes, 7, memory, [predictor])
          let chosen: Readonly<{ bytes: Uint8Array; bitLength: number }> | undefined
          let bits = smallestBits
          for (const gradientContexts of [false, true]) {
            const candidate = withJpegXlMemory(memory, () => {
              const residuals = gradientContexts ? gradientResidualPlan(base, planes, memory) : base
              const plan = buildTokenPlan(residuals, 7, 'lz77', memory, config)
              const bitLength = { value: 0 }
              const bytes = serializeModularAnsGroup(
                plan,
                outputLimit,
                memory,
                { useRct: false },
                config,
                false,
                bitLength,
              )
              return { bytes, bitLength: bitLength.value }
            })
            if (candidate.bitLength < bits) {
              chosen = candidate
              bits = candidate.bitLength
            }
          }
          return chosen
        })
        if (alternative) {
          selected = alternative
          smallestBits = alternative.bitLength
        }
      } catch (error) {
        // The extra predictor must not discard the qualified gradient candidate.
        if (predictor === 5 || !isLimitExceeded(error)) throw error
      }
    }
    if (!paletteSearch) return selected
    try {
      const alternative = withJpegXlMemory(memory, () => {
        for (const value of values) if (value < 0 || value > 65535) return undefined
        const prepared = scalarPalettePlanes(planes, memory, 16)
        if (!prepared) return undefined
        const predictors = [1, 5]
        const base = buildResidualPlan(prepared.planes, 7, memory, predictors)
        const tree = learnJpegXlModularTree(
          prepared.planes.values,
          prepared.planes.widths,
          predictors,
          base.residuals,
          memory,
          65536,
          0.25,
        )
        if (!tree) return undefined
        const residuals = learnedResidualPlan(base, tree)
        const bitLength = { value: 0 }
        const bytes = encodeHistogramHybridGroup(
          residuals,
          outputLimit,
          memory,
          prepared.transforms,
          false,
          bitLength,
        )
        return bitLength.value < smallestBits ? { bytes, bitLength: bitLength.value } : undefined
      })
      if (alternative) {
        if (selected) memory?.release(selected.bytes)
        selected = alternative
      }
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
    }
    return selected
  })

export const prepareJpegXlAlphaGroup = (
  values: Int32Array,
  width: number,
  height: number,
  memory?: JpegXlEncoderMemory,
  train = true,
) =>
  withJpegXlMemory(memory, () => {
    for (const value of values) if (value < 0 || value > 65535) return undefined
    const prepared = scalarPalettePlanes(
      { values: [values], widths: [width], heights: [height] },
      memory,
      16,
    )
    if (!prepared) return undefined
    const predictors = [1, 5]
    const base = buildResidualPlan(prepared.planes, 7, memory, predictors)
    const tree = train
      ? learnJpegXlModularTree(
          prepared.planes.values,
          prepared.planes.widths,
          predictors,
          base.residuals,
          memory,
          65536,
          0.25,
        )
      : undefined
    return {
      plan: tree ? learnedResidualPlan(base, tree) : base,
      transforms: prepared.transforms,
      planes: prepared.planes,
    }
  })

function encodeHistogramHybridGroup(
  plan: Readonly<ModularResidualPlan>,
  outputLimit: number,
  memory: JpegXlEncoderMemory | undefined,
  transforms: Readonly<ModularTransforms>,
  singleGroup: boolean,
  bitLength?: { value: number },
): Uint8Array
function encodeHistogramHybridGroup(
  plan: Readonly<ModularResidualPlan>,
  outputLimit: number,
  memory: JpegXlEncoderMemory | undefined,
  transforms: Readonly<ModularTransforms>,
  singleGroup: boolean,
  bitLength: { value: number },
  maximumBits: number,
): Uint8Array | undefined
function encodeHistogramHybridGroup(
  plan: Readonly<ModularResidualPlan>,
  outputLimit: number,
  memory: JpegXlEncoderMemory | undefined,
  transforms: Readonly<ModularTransforms>,
  singleGroup: boolean,
  bitLength?: { value: number },
  maximumBits = Number.POSITIVE_INFINITY,
): Uint8Array | undefined {
  return withJpegXlMemory(memory, () => {
    if (!plan.treeNodes || plan.clustered)
      throw invalidJpegXlInput('histogram hybrid search requires a learned tree')
    const configurations: readonly HybridUintEncoding[] = [
      ...modularHybridConfigurations,
      { splitExponent: 2, msbInToken: 0, lsbInToken: 1 },
      { splitExponent: 4, msbInToken: 1, lsbInToken: 2 },
      { splitExponent: 0, msbInToken: 0, lsbInToken: 0 },
    ]
    const bestCosts = allocateJpegXlArray(memory, Float64Array, plan.histogramCount).fill(
      Number.POSITIVE_INFINITY,
    )
    const choices = allocateJpegXlArray(memory, Uint8Array, plan.histogramCount)
    for (let mode = 0; mode < configurations.length; mode++) {
      const config = configurations[mode]
      if (!config) throw invalidJpegXlInput('histogram hybrid candidate is missing')
      withJpegXlMemory(memory, () => {
        const counts = allocateJpegXlArray(memory, Uint32Array, plan.histogramCount * 256)
        const extraBits = allocateJpegXlArray(memory, Float64Array, plan.histogramCount)
        for (let position = 0; position < plan.residuals.length; position++) {
          const histogram = plan.leafToChannel[plan.residualContexts[position] ?? 0] ?? 0
          const packed = encodeHybridUintPacked(plan.residuals[position] ?? 0, config)
          const at = histogram * 256 + (packed & 255)
          counts[at] = (counts[at] ?? 0) + 1
          extraBits[histogram] = (extraBits[histogram] ?? 0) + ((packed >>> 8) & 31)
        }
        for (let histogram = 0; histogram < plan.histogramCount; histogram++) {
          withJpegXlMemory(memory, () => {
            const frequencies = counts.subarray(histogram * 256, (histogram + 1) * 256)
            const writer = new JpegXlBitWriter(memory)
            const serialized = writeAnsHistogram(
              writer,
              normalizedAnsFrequencies(frequencies, memory),
            )
            let cost =
              writer.finish().length * 8 +
              4 +
              Math.ceil(Math.log2(config.splitExponent + 1)) +
              Math.ceil(Math.log2(config.splitExponent - config.msbInToken + 1)) +
              (extraBits[histogram] ?? 0)
            for (let token = 0; token < frequencies.length; token++) {
              const count = frequencies[token] ?? 0
              if (count) cost += count * (12 - Math.log2(serialized[token] ?? 0))
            }
            if (cost < (bestCosts[histogram] ?? Number.POSITIVE_INFINITY)) {
              bestCosts[histogram] = cost
              choices[histogram] = mode
            }
          })
        }
      })
    }
    const histogramConfigs: HybridUintEncoding[] = []
    const frequencies: Uint32Array[] = []
    for (let histogram = 0; histogram < plan.histogramCount; histogram++) {
      const config = configurations[choices[histogram] ?? 0]
      if (!config) throw invalidJpegXlInput('selected histogram hybrid is missing')
      histogramConfigs.push(config)
      frequencies.push(allocateJpegXlArray(memory, Uint32Array, 256))
    }
    const packedValues = allocateJpegXlArray(memory, Uint32Array, plan.residuals.length)
    for (let position = 0; position < plan.residuals.length; position++) {
      const histogram = plan.leafToChannel[plan.residualContexts[position] ?? 0] ?? 0
      const config = histogramConfigs[histogram]
      const counts = frequencies[histogram]
      if (!config || !counts) throw invalidJpegXlInput('selected histogram is missing')
      const packed = encodeHybridUintPacked(plan.residuals[position] ?? 0, config)
      packedValues[position] = packed
      const token = packed & 255
      counts[token] = (counts[token] ?? 0) + 1
    }
    const writer = new JpegXlBitWriter(memory, outputLimit)
    if (singleGroup) {
      writer.writeBits(1, 1)
      writer.writeBits(0, 1)
    }
    writeModularHeader(writer, false, transforms)
    writeLearnedTree(writer, plan.treeNodes)
    const encoding = writeAnsCode(
      writer,
      plan.leafToChannel,
      frequencies,
      defaultModularHybridConfiguration,
      false,
      histogramConfigs,
    )
    if (Number.isFinite(maximumBits)) {
      // The serialized tree and histograms are exact; only the ANS payload is estimated.
      // Keep one renormalization word of margin before writing this optional payload.
      let estimatedBits = writer.bitPosition + 32 + 16
      for (let histogram = 0; histogram < frequencies.length; histogram++) {
        const counts = frequencies[histogram]
        const serialized = encoding.histograms[histogram]?.frequencies
        if (!counts || !serialized) throw invalidJpegXlInput('estimated histogram is missing')
        for (let token = 0; token < counts.length; token++) {
          const count = counts[token] ?? 0
          if (count) estimatedBits += count * (12 - Math.log2(serialized[token] ?? 0))
        }
      }
      for (let position = 0; position < packedValues.length; position++)
        estimatedBits += ((packedValues[position] ?? 0) >>> 8) & 31
      if (estimatedBits >= maximumBits) return undefined
    }
    writeAnsPackedValues(writer, packedValues, plan.residualContexts, packedValues.length, encoding)
    if (bitLength) bitLength.value = writer.bitPosition
    return writer.finish()
  })
}

/** Fit a learned DC tree and only keep its payload when it saves bits. */
const encodeForwardDcGroup = (
  planes: Readonly<ModularPlanes>,
  originalBits: number,
  memory: JpegXlEncoderMemory | undefined,
  outputLimit: number,
  maxSamples: number,
  splitOverhead: number,
): Readonly<{ bytes: Uint8Array; bitLength: number }> | undefined =>
  withJpegXlMemory(memory, () => {
    const base = buildResidualPlan(planes, 7, memory)
    const tree = learnJpegXlModularTree(
      planes.values,
      planes.widths,
      base.predictors,
      base.residuals,
      memory,
      maxSamples,
      splitOverhead,
    )
    if (!tree) return undefined
    const bitLength = { value: 0 }
    const bytes = encodeHistogramHybridGroup(
      learnedResidualPlan(base, tree),
      outputLimit,
      memory,
      { useRct: false },
      false,
      bitLength,
      originalBits,
    )
    return bytes && bitLength.value < originalBits
      ? { bytes, bitLength: bitLength.value }
      : undefined
  })

export const encodeForwardModularMetadataGroup = (
  planes: Readonly<ModularPlanes>,
  originalBits: number,
  memory: JpegXlEncoderMemory | undefined,
  outputLimit: number,
) => encodeForwardDcGroup(planes, originalBits, memory, outputLimit, 4096, 1)

export const encodeForwardModularColorGroup = (
  planes: Readonly<ModularPlanes>,
  originalBits: number,
  memory: JpegXlEncoderMemory | undefined,
  outputLimit: number,
) => encodeForwardDcGroup(planes, originalBits, memory, outputLimit, 65536, 0.25)

// Count and emit exactly the same symbols for channel and learned trees.
const writeTreePrefix = <T>(
  writer: JpegXlBitWriter,
  nodes: readonly T[],
  symbols: (node: T) => readonly number[],
): void => {
  withJpegXlMemory(writer.memory, () => {
    const frequencies = allocateJpegXlArray(writer.memory, Uint32Array, 512)
    for (const node of nodes) {
      for (const symbol of symbols(node)) {
        const token = hybridToken(symbol)
        frequencies[token] = (frequencies[token] ?? 0) + 1
      }
    }
    const encoding = writePrefixCode(writer, 6, frequencies)
    for (const node of nodes)
      for (const symbol of symbols(node)) writeHybridUint(writer, symbol, encoding)
  })
}

const writeLearnedTreePrefix = (
  writer: JpegXlBitWriter,
  nodes: readonly JpegXlModularNode[],
): void =>
  writeTreePrefix(writer, nodes, (node) =>
    node.kind === 'leaf'
      ? [0, node.predictor, 0, 0, 0]
      : [node.property + 1, packSigned(node.split)],
  )

export const writeLearnedTree = (
  writer: JpegXlBitWriter,
  nodes: readonly JpegXlModularNode[],
): void => {
  for (const node of nodes)
    if (
      node.kind === 'branch' &&
      (!Number.isSafeInteger(node.split) || !Number.isSafeInteger(node.property))
    )
      throw invalidJpegXlInput('tree branch fields must be integers')
  if (nodes.length < 16) {
    writeLearnedTreePrefix(writer, nodes)
    return
  }
  try {
    withJpegXlMemory(writer.memory, () => {
      const baseline = new JpegXlBitWriter(writer.memory, writer.outputLimit)
      writeLearnedTreePrefix(baseline, nodes)
      const baselineBits = baseline.bitPosition
      let bits = baselineBits,
        bytes = baseline.finish()
      let count = nodes.length * 2
      for (const node of nodes) if (node.kind === 'leaf') count += 3
      const values = allocateJpegXlArray(writer.memory, Uint32Array, count)
      const contexts = allocateJpegXlArray(writer.memory, Uint16Array, count)
      let position = 0
      for (const node of nodes) {
        contexts[position] = 1
        values[position++] = node.kind === 'leaf' ? 0 : node.property + 1
        if (node.kind === 'leaf') {
          contexts[position] = 2
          values[position++] = node.predictor
          contexts[position] = 3
          values[position++] = 0
          contexts[position] = 4
          values[position++] = 0
          contexts[position] = 5
          values[position++] = 0
        } else {
          contexts[position] = 0
          values[position++] = packSigned(node.split)
        }
      }
      if (position !== count) throw invalidInput('Tree entropy symbol count changed')
      for (let trialVariant = 1; trialVariant <= 3; trialVariant++) {
        const candidate = withJpegXlMemory(writer.memory, () => {
          const map = allocateJpegXlArray(writer.memory, Uint8Array, 6)
          if (trialVariant !== 1) map.set([0, 1, 2, 3, 3, 3])
          const frequencies = Array.from({ length: trialVariant === 1 ? 1 : 4 }, () =>
            allocateJpegXlArray(writer.memory, Uint32Array, 256),
          )
          const config = { splitExponent: 4, msbInToken: 2, lsbInToken: 0 }
          const configs =
            trialVariant === 3
              ? [
                  { splitExponent: 0, msbInToken: 0, lsbInToken: 0 },
                  { splitExponent: 5, msbInToken: 0, lsbInToken: 0 },
                  { splitExponent: 4, msbInToken: 0, lsbInToken: 0 },
                  { splitExponent: 0, msbInToken: 0, lsbInToken: 0 },
                ]
              : undefined
          for (let index = 0; index < count; index++) {
            const histogramId = map[contexts[index] ?? 0] ?? 0
            const histogram = frequencies[histogramId]
            if (!histogram) throw invalidInput('Tree entropy histogram missing')
            const packed = encodeHybridUintPacked(
              values[index] ?? 0,
              configs?.[histogramId] ?? config,
            )
            if (packed > 0xffff_ffff) return undefined
            const token = packed & 255
            histogram[token] = (histogram[token] ?? 0) + 1
          }
          const trial = new JpegXlBitWriter(writer.memory, writer.outputLimit)
          const encoding = writeAnsCode(trial, map, frequencies, config, false, configs)
          writeAnsValues(trial, values, contexts, count, encoding)
          const trialBits = trial.bitPosition
          return trialBits < bits ? { bytes: trial.finish(), bits: trialBits } : undefined
        })
        if (candidate) {
          writer.memory?.release(bytes)
          bytes = candidate.bytes
          bits = candidate.bits
        }
      }
      // The writer reserves the full append before touching bits. Any optional
      // LIMIT unwinds all staged buffers before the direct legacy fallback.
      writer.writeEncodedBits(bytes, bits)
    })
  } catch (error) {
    rethrowJpegXlNonLimitError(error)
    writeLearnedTreePrefix(writer, nodes)
  }
}

interface EncodedModularCandidate {
  readonly contextModel: 'channel' | 'gradient' | 'learned'
  readonly bytes: Uint8Array
  readonly predictors: readonly number[]
  readonly transforms: Readonly<ModularTransforms>
  readonly lz77: boolean
  readonly plainBytes: number
  readonly lz77Bytes?: number
}

// A nonconstant plane on a coarser integer grid can code its prediction
// errors in grid units. Ordinary full-range data usually reaches gcd 1
// in the first few samples. A single off-grid value rules out that factor.
const channelMultipliers = (
  planes: ModularPlanes,
  format: ModularPixelFormat,
  effort: JpegXlLosslessEffort,
): readonly number[] | undefined => {
  // The extra encode trades speed for size. Skip even the divisor scan at fast efforts.
  if (effort < 5 || !format.endsWith('16')) return undefined
  const factors: number[] = []
  let useful = false
  for (const plane of planes.values) {
    let gcd = 0
    let varies = false
    for (let i = 0; i < plane.length && gcd !== 1; i++) {
      const value = plane[i] ?? 0
      if (value !== plane[0]) varies = true
      let next = Math.abs(value)
      while (next !== 0) {
        const remainder = gcd % next
        gcd = next
        next = remainder
      }
    }
    const factor = varies && gcd > 1 ? gcd : 1
    if (factor > 1) useful = true
    factors.push(factor)
  }
  return useful ? factors : undefined
}

const tryMultiplierGroup = (
  getPlanes: () => ModularPlanes,
  multipliers: readonly number[],
  transforms: Readonly<ModularTransforms>,
  bestBytes: number,
  singleGroup: boolean,
  memory?: JpegXlEncoderMemory,
): EncodedModularCandidate | undefined => {
  try {
    return withJpegXlMemory(memory, () => {
      const planes = getPlanes()
      // Effort 3 picks left, top or clamped gradient. Each preserves
      // divisibility, including the zero prediction at the first sample.
      const predictors = chooseGroupPredictors(planes, 3, memory)
      const plan = buildResidualPlan(planes, 3, memory, predictors)
      let pos = 0
      for (let channel = 0; channel < planes.values.length; channel++) {
        const end = pos + (planes.values[channel]?.length ?? 0)
        const factor = multipliers[channel] ?? 1
        if (factor > 1) {
          for (; pos < end; pos++) {
            const packed = plan.residuals[pos] ?? 0
            const signed = (packed & 1) === 0 ? packed / 2 : -(packed + 1) / 2
            const quotient = signed / factor
            if (!Number.isInteger(quotient)) return undefined
            plan.residuals[pos] = packSigned(quotient)
          }
        }
        pos = end
      }
      const tokens = buildTokenPlan(plan, 3, 'in-place', memory)
      const bytes = serializeModularAnsGroup(
        { ...tokens, treeMultipliers: multipliers },
        bestBytes,
        memory,
        transforms,
        defaultModularHybridConfiguration,
        singleGroup,
      )
      if (bytes.length >= bestBytes) return undefined
      return {
        bytes,
        transforms,
        predictors,
        contextModel: 'channel',
        lz77: false,
        plainBytes: bytes.length,
      }
    })
  } catch (error) {
    // A larger trial or insufficient scratch space leaves the baseline intact.
    rethrowJpegXlNonLimitError(error)
    return undefined
  }
}

const encodeGroupCandidate = (
  prepared: Readonly<PreparedModularPlanes>,
  effort: JpegXlLosslessEffort,
  limit: number,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
  singleGroup = false,
  learnedFloorBytes = Number.POSITIVE_INFINITY,
  paletteSearch: 'select' | 'baseline' | 'learned' = 'select',
  maxTrainingSamples = 65536,
  expandedTraining = true,
  splitOverhead = 1,
): Promise<EncodedModularCandidate> =>
  withJpegXlMemoryAsync(memory, async () => {
    const { planes, transforms } = prepared
    if (
      expandedTraining &&
      effort >= 7 &&
      planes.values.length <= 4 &&
      !transforms.squeeze &&
      !transforms.scalarPalettes &&
      planes.values.some((plane) => plane.length > maxTrainingSamples)
    ) {
      const train = (samples: number) =>
        encodeGroupCandidate(
          prepared,
          effort,
          limit,
          memory,
          checkpoint,
          singleGroup,
          learnedFloorBytes,
          paletteSearch,
          samples,
          false,
          splitOverhead,
        )
      // Effort 7 trains on four times the samples first. When that keeps a learned tree it
      // was the smaller of effort 9's two passes on the measured images, so the default
      // samples are tried only when it does not. A working-limit refusal releases its
      // scratch and trains on the default samples.
      if (effort === 7) {
        let expanded: EncodedModularCandidate | undefined
        try {
          expanded = await withJpegXlMemoryAsync(memory, () => train(maxTrainingSamples * 4))
          if (expanded.contextModel === 'learned') return expanded
        } catch (error) {
          rethrowJpegXlNonLimitError(error)
        }
        const baseline = await train(maxTrainingSamples)
        if (!expanded || baseline.bytes.length <= expanded.bytes.length) {
          if (expanded) memory?.release(expanded.bytes)
          return baseline
        }
        memory?.release(baseline.bytes)
        return expanded
      }
      // Effort 9 trains on the default samples, then retries on four times as many.
      const baseline = await train(maxTrainingSamples)
      if (baseline.bytes.length * 256 < modularSampleCount(planes)) return baseline
      try {
        const expanded = await withJpegXlMemoryAsync(memory, async () => {
          const candidate = await train(maxTrainingSamples * 4)
          return candidate.bytes.length < baseline.bytes.length ? candidate : undefined
        })
        if (expanded) {
          memory?.release(baseline.bytes)
          return expanded
        }
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
      return baseline
    }
    if (effort >= 7 && transforms.palette && paletteSearch === 'select') {
      // The learned search tries the baseline contexts before it trains a tree, so it is
      // never larger. A working-limit refusal releases its scratch and keeps the baseline.
      const search = (mode: 'baseline' | 'learned') =>
        encodeGroupCandidate(
          prepared,
          effort,
          limit,
          memory,
          checkpoint,
          singleGroup,
          learnedFloorBytes,
          mode,
          maxTrainingSamples,
          expandedTraining,
          splitOverhead,
        )
      try {
        return await search('learned')
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
      return search('baseline')
    }
    const encode = (
      plan: Readonly<ModularResidualPlan>,
      allowLz77: boolean,
      config: Readonly<HybridUintEncoding> = defaultModularHybridConfiguration,
    ): Uint8Array =>
      encodeAdaptiveGroup(
        plan,
        effort,
        allowLz77,
        limit,
        memory,
        transforms,
        config,
        singleGroup,
        // Smaller patch groups bound repeated learner and match-cache scratch.
        maxTrainingSamples === 16384 ? 32768 : 262_144,
      )
    const predictors = chooseGroupPredictors(planes, effort, memory)
    let selectedPlan = buildResidualPlan(planes, effort, memory, predictors)
    const encodePair = async (
      plan: Readonly<ModularResidualPlan>,
      contextModel: 'channel' | 'gradient' | 'learned',
    ) => {
      const plain = encode(plan, false)
      let lz77: Uint8Array | undefined
      if (effort >= 5) {
        await checkpoint?.()
        lz77 = encode(plan, true)
      }
      return Object.freeze({
        plan,
        bytes: lz77 && lz77.length < plain.length ? lz77 : plain,
        contextModel,
        predictors,
        transforms,
        lz77:
          lz77 !== undefined &&
          lz77.length < plain.length &&
          (contextModel === 'learned' || plan.residuals.length >= 64),
        plainBytes: plain.length,
        ...(lz77 ? { lz77Bytes: lz77.length } : {}),
      })
    }
    let selected: EncodedModularCandidate = await encodePair(selectedPlan, 'channel')
    if (
      effort >= 5 &&
      (planes.values.length <= 4 || transforms.scalarPalettes !== undefined) &&
      !transforms.squeeze
    ) {
      await checkpoint?.()
      const contextual = await withJpegXlMemoryAsync(memory, async () => {
        const plan = gradientResidualPlan(selectedPlan, planes, memory)
        const candidate = await encodePair(plan, 'gradient')
        // Losing contexts and output close here instead of escaping to the group.
        return candidate.bytes.length < selected.bytes.length ? candidate : undefined
      })
      if (contextual) {
        const previousPlan = selectedPlan
        const previousBytes = selected.bytes
        selected = contextual
        selectedPlan = contextual.plan
        memory?.release(previousBytes)
        memory?.release(previousPlan.residualContexts)
        memory?.release(previousPlan.leafToChannel)
      }
    }
    if (effort >= 7) {
      if (
        planes.values.length <= 4 &&
        // A near-zero raw stream, or a smaller palette below half a bit per residual,
        // already handles repeats without an expensive learned raw model.
        selected.bytes.length * 256 >= selectedPlan.residuals.length &&
        (learnedFloorBytes >= selected.bytes.length ||
          learnedFloorBytes * 16 >= selectedPlan.residuals.length) &&
        (!transforms.palette || paletteSearch === 'learned') &&
        !transforms.scalarPalettes &&
        !transforms.squeeze
      ) {
        await checkpoint?.()
        const learned = await withJpegXlMemoryAsync(memory, async () => {
          const tree = learnJpegXlModularTree(
            planes.values,
            planes.widths,
            predictors,
            selectedPlan.residuals,
            memory,
            maxTrainingSamples,
            splitOverhead,
          )
          if (!tree) return undefined
          const plan = learnedResidualPlan(selectedPlan, tree)
          const candidate = await encodePair(plan, 'learned')
          return candidate.bytes.length < selected.bytes.length ? candidate : undefined
        })
        if (learned) {
          const previousPlan = selectedPlan
          const previousBytes = selected.bytes
          selected = learned
          selectedPlan = learned.plan
          memory?.release(previousBytes)
          memory?.release(previousPlan.residuals)
          memory?.release(previousPlan.residualContexts)
          memory?.release(previousPlan.leafToChannel)
        }
      }
      // The other hybrid integer splits save a few bytes on small groups. On large groups each
      // costs another full encode and saved at most 3 bytes on the measured images. Effort 9
      // always tries them.
      const hybridCount =
        effort === 9 || selectedPlan.residuals.length <= 65_536
          ? modularHybridConfigurations.length
          : 1
      for (let index = 1; index < hybridCount; index++) {
        const config = modularHybridConfigurations[index]
        if (!config) throw invalidJpegXlInput('Modular hybrid configuration is missing')
        await checkpoint?.()
        const candidate = encode(selectedPlan, selected.lz77, config)
        if (candidate.length < selected.bytes.length) {
          memory?.release(selected.bytes)
          selected = { ...selected, bytes: candidate }
        } else memory?.release(candidate)
      }
      if (selectedPlan.treeNodes && !selected.lz77) {
        await checkpoint?.()
        try {
          const candidate = encodeHistogramHybridGroup(
            selectedPlan,
            limit,
            memory,
            transforms,
            singleGroup,
          )
          if (candidate.length < selected.bytes.length) {
            memory?.release(selected.bytes)
            selected = { ...selected, bytes: candidate }
          } else memory?.release(candidate)
        } catch (error) {
          rethrowJpegXlNonLimitError(error)
        }
      }
    }
    // Residual plans are scratch for selecting bytes and must not escape the group.
    return Object.freeze({ ...selected, plan: undefined })
  })

const hasSparse16BitChannels = (pixels: Uint8Array, memory?: JpegXlEncoderMemory): boolean =>
  withJpegXlMemory(memory, () => {
    const seen = allocateJpegXlArray(memory, Uint8Array, 65_536)
    const counts = allocateJpegXlArray(memory, Uint32Array, 3)
    const minimum = allocateJpegXlArray(memory, Uint32Array, 3)
    const maximum = allocateJpegXlArray(memory, Uint32Array, 3)
    minimum.fill(65_535)
    for (let offset = 0; offset < pixels.length; offset += 6) {
      for (let channel = 0; channel < 3; channel++) {
        const position = offset + channel * 2
        const value = (pixels[position] ?? 0) * 256 + (pixels[position + 1] ?? 0)
        const bit = 1 << channel
        if (((seen[value] ?? 0) & bit) !== 0) continue
        seen[value] = (seen[value] ?? 0) | bit
        const count = (counts[channel] ?? 0) + 1
        if (count > 4_096) return false
        counts[channel] = count
        minimum[channel] = Math.min(minimum[channel] ?? 0, value)
        maximum[channel] = Math.max(maximum[channel] ?? 0, value)
      }
    }
    let extent = 0,
      count = 0
    for (let channel = 0; channel < 3; channel++) {
      extent += (maximum[channel] ?? 0) - (minimum[channel] ?? 0)
      count += counts[channel] ?? 0
    }
    return extent > count * 2
  })

const scalarPalettePlanes = (
  planes: ModularPlanes,
  memory?: JpegXlEncoderMemory,
  maximumColors = 4_096,
): PreparedModularPlanes | undefined => {
  const palettes: Int32Array[] = []
  const indices: Int32Array[] = []
  const counts: number[] = []
  for (const plane of planes.values) {
    const lookup = allocateJpegXlArray(memory, Int32Array, 65_536)
    lookup.fill(-1)
    let count = 0
    for (let i = 0; i < plane.length; i++) {
      const sample = plane[i] ?? 0
      if (lookup[sample] === -1) {
        lookup[sample] = 0
        if (++count > maximumColors) return undefined
      }
    }
    const palette = allocateJpegXlArray(memory, Int32Array, count)
    let index = 0
    for (let sample = 0; sample < lookup.length; sample++) {
      if (lookup[sample] !== -1) {
        palette[index] = sample
        lookup[sample] = index++
      }
    }
    const values = allocateJpegXlArray(memory, Int32Array, plane.length)
    for (let i = 0; i < plane.length; i++) values[i] = lookup[plane[i] ?? 0] ?? 0
    palettes.unshift(palette)
    indices.push(values)
    counts.push(count)
    memory?.release(lookup)
  }
  return {
    planes: {
      values: [...palettes, ...indices],
      widths: [...palettes.map((p) => p.length), ...planes.widths],
      heights: [...palettes.map(() => 1), ...planes.heights],
    },
    transforms: { useRct: false, scalarPalettes: counts },
  }
}

const encodeAdaptiveFrameSections = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
  evidence?: ModularGroupSearchEvidence[],
  groupDimension = 1_024,
  maxTrainingSamples = 65536,
  localColor = false,
  rctSamples = 4096,
  splitOverhead = 1,
  sourceChannels?: 4,
): Promise<readonly Uint8Array[]> =>
  withJpegXlMemoryAsync(memory, async () => {
    const useRct = !localColor && chooseMultiGroupRct(pixels, format, sourceChannels)
    const scalarSearch = format === 'rgb16' && effort >= 7 && hasSparse16BitChannels(pixels, memory)
    const globalWriter = new JpegXlBitWriter(memory)
    const frequencies = allocateJpegXlArray(memory, Uint32Array, 512)
    frequencies[0] = 1
    writeModularGlobalHeader(globalWriter, frequencies, useRct && !scalarSearch)
    const dcGroupCount =
      Math.ceil(width / (groupDimension * 8)) * Math.ceil(height / (groupDimension * 8))
    const sections: Uint8Array[] = [
      globalWriter.finish(),
      allocateJpegXlArray(memory, Uint8Array, 0),
    ]
    for (let index = 0; index < dcGroupCount; index++)
      sections.push(allocateJpegXlArray(memory, Uint8Array, 0))
    let sectionBytes = sections[0]?.length ?? 0
    for (let y = 0; y < height; y += groupDimension) {
      for (let x = 0; x < width; x += groupDimension) {
        await checkpoint?.()
        const section = await withJpegXlMemoryAsync(memory, async () => {
          const planes = createModularPlanes(
            pixels,
            width,
            x,
            y,
            Math.min(groupDimension, width - x),
            Math.min(groupDimension, height - y),
            format,
            useRct,
            memory,
            sourceChannels,
          )
          const rctType =
            localColor && isRgb8(format)
              ? chooseJpegXlModularRct(
                  pixels,
                  Math.min(groupDimension, width - x),
                  Math.min(groupDimension, height - y),
                  format,
                  6,
                  memory,
                  x,
                  y,
                  width,
                  rctSamples,
                  sourceChannels,
                )
              : 6
          if (localColor && rctType !== 0) applyModularRct(planes.values, 0, rctType)
          const transforms = {
            useRct: localColor ? rctType !== 0 : useRct && scalarSearch,
            rctType,
          }
          const limit = resolveJpegXlLimits().maxCodestreamBytes - sectionBytes
          const channelCount = planes.values.length
          let paletteCandidate: EncodedModularCandidate | undefined
          if (effort >= 5 && (channelCount === 3 || channelCount === 4)) {
            await checkpoint?.()
            paletteCandidate = await withJpegXlMemoryAsync(memory, async () => {
              const prepared =
                palettePlanes(planes, channelCount, memory) ??
                deltaPalettePlanes(planes, channelCount, memory)
              return prepared
                ? encodeGroupCandidate(
                    {
                      ...prepared,
                      transforms: { ...prepared.transforms, ...transforms },
                    },
                    effort,
                    limit,
                    memory,
                    checkpoint,
                    false,
                    undefined,
                    'select',
                    maxTrainingSamples,
                    true,
                    splitOverhead,
                  )
                : undefined
            })
          }
          let selected = await encodeGroupCandidate(
            { planes, transforms: transforms },
            effort,
            limit,
            memory,
            checkpoint,
            false,
            paletteCandidate?.bytes.length,
            'select',
            maxTrainingSamples,
            true,
            splitOverhead,
          )
          const multipliers = channelMultipliers(planes, format, effort)
          if (multipliers) {
            await checkpoint?.()
            const candidate = tryMultiplierGroup(
              () => planes,
              multipliers,
              transforms,
              selected.bytes.length,
              false,
              memory,
            )
            if (candidate) {
              memory?.release(selected.bytes)
              selected = candidate
            }
          }
          const candidates: {
            tool: 'raw' | 'palette' | 'delta-palette' | 'squeeze' | 'scalar-palette'
            bytes: number
          }[] = [{ tool: 'raw', bytes: selected.bytes.length }]
          if (paletteCandidate) {
            const candidate = paletteCandidate
            candidates.push({
              tool:
                (candidate.transforms.palette?.deltaCount ?? 0) > 0 ? 'delta-palette' : 'palette',
              bytes: candidate.bytes.length,
            })
            if (candidate.bytes.length < selected.bytes.length) {
              memory?.release(selected.bytes)
              selected = candidate
            } else memory?.release(candidate.bytes)
          }
          if (scalarSearch) {
            const candidate = await withJpegXlMemoryAsync(memory, async () => {
              const prepared = withJpegXlMemory(memory, () => {
                const original = createModularPlanes(
                  pixels,
                  width,
                  x,
                  y,
                  Math.min(groupDimension, width - x),
                  Math.min(groupDimension, height - y),
                  format,
                  false,
                  memory,
                  sourceChannels,
                )
                return scalarPalettePlanes(original, memory)
              })
              if (!prepared) return undefined
              const plain = await encodeGroupCandidate(prepared, effort, limit, memory, checkpoint)
              await checkpoint?.()
              applyModularRct(prepared.planes.values, 3)
              const transformed = await encodeGroupCandidate(
                {
                  planes: prepared.planes,
                  transforms: { ...prepared.transforms, indexRct: true },
                },
                effort,
                limit,
                memory,
                checkpoint,
              )
              const result = transformed.bytes.length < plain.bytes.length ? transformed : plain
              memory?.release(result === plain ? transformed.bytes : plain.bytes)
              return result
            })
            if (candidate) {
              candidates.push({
                tool: 'scalar-palette',
                bytes: candidate.bytes.length,
              })
              if (candidate.bytes.length < selected.bytes.length) {
                memory?.release(selected.bytes)
                selected = candidate
              } else memory?.release(candidate.bytes)
            }
          }
          let squeezeProbe:
            | Readonly<{
                rawBytes: number
                squeezeBytes: number
                selected: boolean
              }>
            | undefined
          if (effort >= 5 && (planes.values[0]?.length ?? 0) > 16384) {
            squeezeProbe = await withJpegXlMemoryAsync(memory, async () => {
              const width = Math.min(128, planes.widths[0] ?? 0)
              const height = Math.min(32, planes.heights[0] ?? 0)
              const values = planes.values.map((source, channel) => {
                const sourceWidth = planes.widths[channel] ?? 0
                const sourceHeight = planes.heights[channel] ?? 0
                const originX = Math.floor((sourceWidth - width) / 2)
                const originY = Math.floor((sourceHeight - height) / 2)
                const values = allocateJpegXlArray(memory, Int32Array, width * height)
                for (let y = 0; y < height; y++) {
                  const start = (originY + y) * sourceWidth + originX
                  values.set(source.subarray(start, start + width), y * width)
                }
                return values
              })
              const sample: ModularPlanes = {
                values,
                widths: values.map(() => width),
                heights: values.map(() => height),
              }
              const raw = await encodeGroupCandidate(
                { planes: sample, transforms: transforms },
                3,
                limit,
                memory,
                checkpoint,
              )
              const squeezed = squeezePlanes(sample, channelCount, effort, memory)
              const encoded = await encodeGroupCandidate(
                {
                  planes: squeezed.planes,
                  transforms: { ...transforms, squeeze: squeezed.parameters },
                },
                3,
                limit,
                memory,
                checkpoint,
              )
              return Object.freeze({
                rawBytes: raw.bytes.length,
                squeezeBytes: encoded.bytes.length,
                selected: encoded.bytes.length < raw.bytes.length * 0.98,
              })
            })
          }
          if (effort >= 5 && (squeezeProbe === undefined || squeezeProbe.selected)) {
            await checkpoint?.()
            const candidate = await withJpegXlMemoryAsync(memory, async () => {
              const squeezed = squeezePlanes(planes, channelCount, effort, memory)
              if (squeezed.parameters.length === 0) return undefined
              return encodeGroupCandidate(
                {
                  planes: squeezed.planes,
                  transforms: { ...transforms, squeeze: squeezed.parameters },
                },
                effort,
                limit,
                memory,
                checkpoint,
              )
            })
            if (candidate) {
              candidates.push({
                tool: 'squeeze',
                bytes: candidate.bytes.length,
              })
              if (candidate.bytes.length < selected.bytes.length) {
                memory?.release(selected.bytes)
                selected = candidate
              } else memory?.release(candidate.bytes)
            }
          }
          evidence?.push(
            Object.freeze({
              x,
              y,
              width: Math.min(groupDimension, width - x),
              height: Math.min(groupDimension, height - y),
              effort,
              rct: selected.transforms.scalarPalettes
                ? selected.transforms.indexRct === true
                : localColor
                  ? rctType !== 0
                  : useRct,
              predictors: selected.predictors,
              entropy: 'ans',
              contextModel: selected.contextModel,
              lz77: selected.lz77,
              plainBytes: selected.plainBytes,
              ...(selected.lz77Bytes === undefined ? {} : { lz77Bytes: selected.lz77Bytes }),
              selectedBytes: selected.bytes.length,
              palette: selected.transforms.palette
                ? selected.transforms.palette.deltaCount > 0
                  ? 'delta'
                  : 'ordinary'
                : selected.transforms.scalarPalettes
                  ? 'scalar'
                  : 'none',
              squeeze: selected.transforms.squeeze !== undefined,
              ...(squeezeProbe ? { squeezeProbe } : {}),
              candidates: Object.freeze(candidates.map((candidate) => Object.freeze(candidate))),
            }),
          )
          return selected.bytes
        })
        sections.push(section)
        sectionBytes += section.length
      }
    }
    return Object.freeze(sections)
  })

const encodeFrameSections = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  effort: JpegXlLosslessEffort,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
  evidence?: ModularGroupSearchEvidence[],
  sourceChannels?: 4,
  budgetBytes?: number,
  workers?: JpegXlTileWorkers,
): Promise<readonly Uint8Array[]> => {
  return withJpegXlMemoryAsync(memory, async () => {
    const groupDimension = 1_024
    const groupsAcross = Math.ceil(width / groupDimension)
    const groupsDown = Math.ceil(height / groupDimension)
    const groupCount = groupsAcross * groupsDown
    if (effort === 1) {
      const fastColor = isRgb8(format) && hasLargeTile(width, height)
      if (groupCount !== 1) {
        const fast = fastColor
          ? undefined
          : encodeFastFrameSections(pixels, width, height, format, memory)
        const channelPrefix = await encodeChannelPrefixFrameSections(
          pixels,
          width,
          height,
          format,
          memory,
          checkpoint,
          groupDimension,
          workers,
        )
        if (!fast) return channelPrefix
        const fastBytes = frameSectionBytes(fast)
        const channelBytes = frameSectionBytes(channelPrefix)
        return channelBytes < fastBytes ? channelPrefix : fast
      }
      if (fastColor) {
        const section = await encodeFastModularTile(
          width,
          height,
          pixels,
          format,
          resolveJpegXlLimits().maxCodestreamBytes,
          memory,
          checkpoint,
          width,
          0,
          0,
          true,
        )
        return Object.freeze([section])
      }
      const ans = await encodeSingleGroupSection(
        pixels,
        width,
        height,
        format,
        effort,
        memory,
        checkpoint,
      )
      return Object.freeze([
        encodeFastSingleGroupSection(pixels, width, height, format, memory, ans),
      ])
    }
    if (groupCount === 1) {
      return Object.freeze([
        await encodeSingleGroupSection(
          pixels,
          width,
          height,
          format,
          effort,
          memory,
          checkpoint,
          1024,
          sourceChannels,
          budgetBytes,
        ),
      ])
    }
    return encodeAdaptiveFrameSections(
      pixels,
      width,
      height,
      format,
      effort,
      memory,
      checkpoint,
      evidence,
      1024,
      65536,
      false,
      4096,
      1,
      sourceChannels,
    )
  })
}

const frameSectionBytes = (sections: readonly Uint8Array[]): number => {
  let payloadBytes = 0
  let tableBits = 0
  for (const section of sections) {
    payloadBytes += section.length
    tableBits +=
      section.length < 1024 ? 12 : section.length < 17408 ? 16 : section.length < 4211712 ? 24 : 32
  }
  return payloadBytes + Math.ceil(tableBits / 8)
}

const concatenate = (parts: readonly Uint8Array[], memory?: JpegXlEncoderMemory): Uint8Array => {
  return withJpegXlMemory(memory, () => {
    const length = jpegXlPartsByteLength(parts)
    const output = allocateJpegXlArray(memory, Uint8Array, length)
    let offset = 0
    for (const part of parts) {
      output.set(part, offset)
      offset += part.length
    }
    return output
  })
}

const ascii = (value: string, memory?: JpegXlEncoderMemory): Uint8Array =>
  copyJpegXlArray(memory, Uint8Array, value, (character) => character.charCodeAt(0))
const uint32 = (value: number, memory?: JpegXlEncoderMemory): Uint8Array =>
  copyJpegXlArray(memory, Uint8Array, [
    (value >>> 24) & 255,
    (value >>> 16) & 255,
    (value >>> 8) & 255,
    value & 255,
  ])

const boxHeader = (
  type: string,
  payloadBytes: number,
  memory?: JpegXlEncoderMemory,
): Uint8Array => {
  return withJpegXlMemory(memory, () => {
    const size = payloadBytes + 8
    if (size > 0xffff_ffff) throw limitExceeded(`JPEG XL ${type} box exceeds 32-bit size`)
    return concatenate([uint32(size, memory), ascii(type, memory)], memory)
  })
}

const containerPrefix = (
  codestreamBytes: number | undefined,
  level: 5 | 10,
  memory?: JpegXlEncoderMemory,
): Uint8Array =>
  withJpegXlMemory(memory, () =>
    concatenate(
      [
        copyJpegXlArray(
          memory,
          Uint8Array,
          [0, 0, 0, 12, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a],
        ),
        boxHeader('ftyp', 12, memory),
        ascii('jxl ', memory),
        uint32(0, memory),
        ascii('jxl ', memory),
        ...(level === 10
          ? [boxHeader('jxll', 1, memory), copyJpegXlArray(memory, Uint8Array, [10])]
          : []),
        codestreamBytes === undefined
          ? concatenate([uint32(0, memory), ascii('jxlc', memory)], memory)
          : boxHeader('jxlc', codestreamBytes, memory),
      ],
      memory,
    ),
  )

export const encodedJpegXlMetadataBoxes = (
  request: EncodeRequest,
  container: boolean,
  memory?: JpegXlEncoderMemory,
): readonly Uint8Array[] => {
  return withJpegXlMemory(memory, () => {
    const metadata = request.metadata
    if (!metadata) return Object.freeze([])
    if (metadata.icc) {
      throw unsupportedOperation('JPEG XL ICC profiles must be encoded in the codestream')
    }
    const gain = metadata[encodedGainMap]
    if (!metadata.exif && !metadata.xmp && !metadata.jumbf && !gain) return Object.freeze([])
    if (!container) {
      throw unsupportedOperation('JPEG XL metadata requires container output')
    }
    const inputBytes =
      (metadata.exif?.byteLength ?? 0) +
      (metadata.xmp?.byteLength ?? 0) +
      (metadata.jumbf?.byteLength ?? 0) +
      (metadata.exif ? 12 : 0) +
      (metadata.xmp ? 8 : 0) +
      (metadata.jumbf ? 8 : 0)
    if (inputBytes > resolveJpegXlLimits().maxMetadataBytes) {
      throw limitExceeded('JPEG XL preserved metadata exceeds maxMetadataBytes')
    }
    const boxes: Uint8Array[] = []
    if (metadata.exif) {
      const littleEndian = metadata.exif[0] === 0x49 && metadata.exif[1] === 0x49
      const bigEndian = metadata.exif[0] === 0x4d && metadata.exif[1] === 0x4d
      const magic = littleEndian
        ? (metadata.exif[2] ?? 0) + (metadata.exif[3] ?? 0) * 256
        : (metadata.exif[2] ?? 0) * 256 + (metadata.exif[3] ?? 0)
      if (metadata.exif.byteLength < 8 || (!littleEndian && !bigEndian) || magic !== 42) {
        throw invalidJpegXlInput('Exif metadata requires a valid TIFF header')
      }
      normalizeExifOrientation(
        metadata.exif,
        allocateJpegXlArray(memory, Uint8Array, metadata.exif.byteLength),
      )
      const orientation = exifOrientation(metadata.exif)
      if (orientation !== undefined && orientation !== 1) {
        throw unsupportedOperation(
          'JPEG XL Exif orientation must be normalized; use the codestream orientation option',
        )
      }
      const payload = concatenate(
        [copyJpegXlArray(memory, Uint8Array, [0, 0, 0, 0]), metadata.exif],
        memory,
      )
      boxes.push(concatenate([boxHeader('Exif', payload.length, memory), payload], memory))
    }
    if (metadata.xmp) {
      boxes.push(
        concatenate([boxHeader('xml ', metadata.xmp.byteLength, memory), metadata.xmp], memory),
      )
    }
    if (metadata.jumbf) {
      boxes.push(
        concatenate([boxHeader('jumb', metadata.jumbf.byteLength, memory), metadata.jumbf], memory),
      )
    }
    const metadataBytes = jpegXlPartsByteLength(boxes)
    if (metadataBytes > resolveJpegXlLimits().maxMetadataBytes) {
      throw limitExceeded('JPEG XL preserved metadata exceeds maxMetadataBytes')
    }
    if (gain) {
      boxes.push(
        boxHeader('jhgm', gain.header.length + gain.codestream.length, memory),
        gain.header,
        gain.codestream,
      )
    }
    return Object.freeze(boxes)
  })
}

/** Encodes an ICC profile as JPEG XL ICC stream commands within the codestream limits. */
export const jpegXlIccStreamCommands = (
  profile: Uint8Array,
  limits: Readonly<JpegXlLimits>,
): Uint8Array => {
  const commands = encodeJpegXlIccCommands(profile, limits.maxIccBytes)
  if (commands.length > limits.maxIccCompressedBytes)
    throw limitExceeded('JPEG XL literal ICC representation exceeds maxIccCompressedBytes')
  return commands
}

/** Writes ICC stream commands after the image metadata, with one prefix code for all 41 contexts. */
export const writeJpegXlIccStream = (writer: JpegXlBitWriter, commands: Uint8Array): void => {
  writeU64(writer, commands.length)
  const counts = new Uint32Array(256)
  for (const byte of commands) counts[byte] = (counts[byte] ?? 0) + 1
  const encoding = writePrefixCode(writer, 41, counts)
  for (const byte of commands) writeHybridUint(writer, byte, encoding)
}

const writeImageHeader = (
  writer: JpegXlBitWriter,
  width: number,
  height: number,
  format: ModularPixelFormat,
  options: Readonly<ResolvedJpegXlEncodeOptions>,
  xybEncoded = false,
  animation?: Readonly<JpegXlAnimationHeader>,
): void => {
  const hasAlpha = format.startsWith('rgba')
  writer.writeBits(0xff, 8)
  writer.writeBits(0x0a, 8)
  writer.writeBits(0, 1)
  writeDimension(writer, height)
  writer.writeBits(0, 3)
  writeDimension(writer, width)
  writer.writeBits(0, 1)
  const tone = options.toneMapping
  const defaultTone =
    tone.intensityTarget === 255 &&
    tone.minNits === 0 &&
    !tone.relativeToMaxDisplay &&
    tone.linearBelow === 0
  const extraFields =
    options.orientation !== 1 ||
    options.intrinsicSize !== undefined ||
    !defaultTone ||
    animation !== undefined
  writer.writeBits(extraFields ? 1 : 0, 1)
  if (extraFields) {
    writer.writeBits(options.orientation - 1, 3)
    writer.writeBits(options.intrinsicSize === undefined ? 0 : 1, 1)
    if (options.intrinsicSize) {
      writer.writeBits(0, 1)
      writeDimension(writer, options.intrinsicSize.height)
      writer.writeBits(0, 3)
      writeDimension(writer, options.intrinsicSize.width)
    }
    writer.writeBits(0, 1)
    writer.writeBits(animation ? 1 : 0, 1)
    if (animation) {
      writeU32(writer, animation.ticksPerSecondNumerator, jpegXlAnimationNumeratorDistribution)
      writeU32(writer, animation.ticksPerSecondDenominator, jpegXlAnimationDenominatorDistribution)
      writeU32(writer, animation.loops, jpegXlAnimationLoopsDistribution)
      writer.writeBits(animation.haveTimecodes ? 1 : 0, 1)
    }
  }
  writeBitDepth(writer, options.sampleBitDepth)
  writer.writeBits(1, 1)
  writeU32(writer, hasAlpha ? 1 : 0, jpegXlExtraChannelCountDistribution)
  if (hasAlpha) {
    if (options.alphaBitDepth !== 8) {
      writer.writeBits(0, 1)
      writeU32(writer, 0, [
        { value: 0 },
        { value: 1 },
        { bits: 4, offset: 2 },
        { bits: 6, offset: 18 },
      ])
      writeBitDepth(writer, options.alphaBitDepth ?? options.sampleBitDepth)
      writeU32(writer, 0, jpegXlAlphaDimensionShiftDistribution)
      writeName(writer)
      writer.writeBits(options.colorSemantics.alpha === 'premultiplied' ? 1 : 0, 1)
    } else {
      if (options.colorSemantics.alpha === 'straight') writer.writeBits(1, 1)
      else {
        writer.writeBits(0, 1)
        writeEnum(writer, 0)
        writeBitDepth(writer, 8)
        writeU32(writer, 0, jpegXlAlphaDimensionShiftDistribution)
        writeName(writer)
        writer.writeBits(1, 1)
      }
    }
  }
  writer.writeBits(xybEncoded ? 1 : 0, 1)
  if (options.iccCommands) {
    // ColorEncoding with want_icc: only the gray or RGB color space precedes the ICC stream.
    writer.writeBits(0, 1)
    writer.writeBits(1, 1)
    writeEnum(writer, format.startsWith('gray') ? 1 : 0)
  } else writeColorEncoding(writer, options.colorSemantics)
  if (extraFields) {
    writer.writeBits(defaultTone ? 1 : 0, 1)
    if (!defaultTone) {
      writePositiveF16(writer, tone.intensityTarget)
      writePositiveF16(writer, tone.minNits)
      writer.writeBits(tone.relativeToMaxDisplay ? 1 : 0, 1)
      writePositiveF16(writer, tone.linearBelow)
    }
  }
  writeZeroU64(writer)
  writer.writeBits(1, 1)
  if (options.iccCommands) writeJpegXlIccStream(writer, options.iccCommands)
  writer.alignToByte()
}

export const encodeJpegXlAnimationImageHeader = (
  request: Readonly<EncodeRequest>,
  animation: Readonly<JpegXlAnimationHeader>,
): Readonly<{ header: Uint8Array; codestreamLevel: 5 | 10 }> => {
  if (!supportedFormat(request.pixelFormat) || !request.colorSemantics)
    throw unsupportedOperation('JPEG XL sequence input requires integer color samples')
  validateColorSemantics(request)
  const options = resolveJpegXlEncodeOptions(
    request.options,
    request.pixelFormat,
    request.colorSemantics,
    request.width,
    request.height,
  )
  const writer = new JpegXlBitWriter()
  writeImageHeader(
    writer,
    request.width,
    request.height,
    request.pixelFormat,
    options,
    options.mode === 'lossy',
    animation,
  )
  return Object.freeze({
    header: writer.finish(),
    codestreamLevel: options.codestreamLevel,
  })
}

export const jpegXlStreamingContainerPrefix = (level: 10): Uint8Array =>
  containerPrefix(undefined, level)

interface EncodedJpegXlCodestream {
  readonly header: Uint8Array
  readonly sections: readonly Uint8Array[]
  readonly byteLength: number
  readonly colorBits?: number
}

// Estimate visible RGB coding with clamped-gradient residuals and two rows.
// Alpha and image/container headers never enter this common color estimate.
export const estimateJpegXlModularColorBits = (
  pixels: Uint8Array,
  width: number,
  channels: 3 | 4,
  memory?: JpegXlEncoderMemory,
): number =>
  withJpegXlMemory(memory, () => {
    if (
      !Number.isSafeInteger(width) ||
      width < 1 ||
      pixels.length < width * channels ||
      pixels.length % (width * channels) !== 0
    )
      throw invalidJpegXlInput('opaque color estimate extent is invalid')
    const frequencies = allocateJpegXlArray(memory, Uint32Array, 3 * 1021)
    const rows = allocateJpegXlArray(memory, Int16Array, 2 * width * 3)
    const height = pixels.length / (width * channels)
    for (let y = 0; y < height; y++) {
      const current = (y & 1) * width * 3,
        previous = ((y & 1) ^ 1) * width * 3
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * channels,
          row = x * 3
        const green = pixels[at + 1] ?? 0
        rows[current + row] = pixels[at] ?? 0
        rows[current + row + 1] = green
        rows[current + row + 2] = pixels[at + 2] ?? 0
        for (let c = 0; c < 3; c++) {
          const left =
            x > 0 ? (rows[current + row + c - 3] ?? 0) : y > 0 ? (rows[previous + row + c] ?? 0) : 0
          const top = y > 0 ? (rows[previous + row + c] ?? 0) : left
          const topLeft = x > 0 && y > 0 ? (rows[previous + row + c - 3] ?? 0) : left
          const prediction = Math.max(
            Math.min(left, top),
            Math.min(Math.max(left, top), left + top - topLeft),
          )
          const symbol = c * 1021 + 510 + (rows[current + row + c] ?? 0) - prediction
          frequencies[symbol] = (frequencies[symbol] ?? 0) + 1
        }
      }
    }
    const count = width * height
    let bits = 0
    for (let c = 0; c < 3; c++) {
      let occupied = 0
      for (let symbol = 0; symbol < 1021; symbol++) {
        const frequency = frequencies[c * 1021 + symbol] ?? 0
        if (frequency === 0) continue
        occupied++
        bits += frequency * Math.log2(count / frequency)
      }
      // Ten bits identify a residual; twelve bits describe its normalized count.
      bits += occupied * (10 + 12)
    }
    return bits
  })

const patchColorBits = (
  groups: readonly DocumentPatchGroup[],
  memory: JpegXlEncoderMemory,
): number =>
  withJpegXlMemory(
    memory,
    () => writeDocumentPatchFeatures(new Uint8Array(0), groups, memory, 0).length * 8,
  )

const quantizeFlatPalette = (
  pixels: Uint8Array,
  width: number,
  distance: number,
  memory: JpegXlEncoderMemory,
  channels: 3 | 4 = 4,
): Uint8Array | undefined => {
  if (distance < 2 || width < 2 || pixels.length < width * channels * 2) return undefined
  const keys = allocateJpegXlArray(memory, Uint32Array, 4096)
  const mapped = allocateJpegXlArray(memory, Uint32Array, 4096)
  const flags = allocateJpegXlArray(memory, Uint8Array, 4096)
  try {
    const stride = width * channels,
      step = distance * 8,
      lowerStep = Math.floor(step),
      fraction = step - lowerStep,
      strength = Math.min(1, Math.max(0, distance - 2))
    let count = 0,
      hasFlatColor = false
    for (let offset = 0; offset < pixels.length; offset += channels) {
      if (channels === 4 && pixels[offset + 3] !== 255) return undefined
      const color =
        ((pixels[offset] ?? 0) << 16) | ((pixels[offset + 1] ?? 0) << 8) | (pixels[offset + 2] ?? 0)
      let slot = (Math.imul(color ^ (color >>> 16), 0x9e3779b1) >>> 0) & 4095
      while (flags[slot] && keys[slot] !== color) slot = (slot + 1) & 4095
      if (!flags[slot]) {
        keys[slot] = color
        flags[slot] = 1
        if (++count > 2048) return undefined
      }
      if (offset < pixels.length - stride && offset % stride < stride - channels) {
        let flat = true
        for (let channel = 0; channel < channels; channel++) {
          const value = pixels[offset + channel]
          if (
            value !== pixels[offset + channels + channel] ||
            value !== pixels[offset + stride + channel] ||
            value !== pixels[offset + stride + channels + channel]
          ) {
            flat = false
            break
          }
        }
        if (flat) {
          flags[slot] = 3
          hasFlatColor = true
        }
      }
    }
    // A color-count admission alone does not make textured artwork a flat palette.
    if (!hasFlatColor) return undefined
    let changed = false
    for (let slot = 0; slot < flags.length; slot++)
      if (flags[slot]) {
        const color = keys[slot] ?? 0,
          green = (color >>> 8) & 255
        // Interpolate fixed integer grids before projection, rather than switching
        // the entire palette when a distance-dependent nearest grid changes.
        const lowerTarget = Math.min(
          255,
          Math.floor((green + lowerStep / 2) / lowerStep) * lowerStep,
        )
        const upperStep = lowerStep + 1
        const upperTarget = Math.min(
          255,
          Math.floor((green + upperStep / 2) / upperStep) * upperStep,
        )
        const delta =
          flags[slot] === 3
            ? 0
            : (lowerTarget + (upperTarget - lowerTarget) * fraction - green) * strength
        const red = Math.round(Math.max(0, Math.min(255, (color >>> 16) + delta)))
        const nextGreen = Math.round(Math.max(0, Math.min(255, green + delta)))
        const blue = Math.round(Math.max(0, Math.min(255, (color & 255) + delta)))
        const next = (red << 16) | (nextGreen << 8) | blue
        mapped[slot] = next
        if (next !== color) changed = true
      }
    if (!changed) return undefined
    const output = allocateJpegXlArray(memory, Uint8Array, pixels.length)
    for (let offset = 0; offset < pixels.length; offset += channels) {
      const color =
        ((pixels[offset] ?? 0) << 16) | ((pixels[offset + 1] ?? 0) << 8) | (pixels[offset + 2] ?? 0)
      let slot = (Math.imul(color ^ (color >>> 16), 0x9e3779b1) >>> 0) & 4095
      while (keys[slot] !== color) slot = (slot + 1) & 4095
      const next = mapped[slot] ?? 0
      output[offset] = next >>> 16
      output[offset + 1] = next >>> 8
      output[offset + 2] = next
      if (channels === 4) output[offset + 3] = pixels[offset + 3] ?? 255
    }
    return output
  } finally {
    memory.release(flags)
    memory.release(mapped)
    memory.release(keys)
  }
}

export const hasOpaque8BitAlpha = (pixels: Uint8Array): boolean => {
  for (let offset = 3; offset < pixels.length; offset += 4) if (pixels[offset] !== 255) return false
  return true
}

/** True when at least a quarter of the complete 8x8 blocks have one exact RGB color. */
export const hasManyFlatBlocks = (
  pixels: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4,
): boolean => {
  const blocksWide = Math.floor(width / 8),
    blocksHigh = Math.floor(height / 8)
  let flat = 0
  for (let by = 0; by < blocksHigh; by++)
    for (let bx = 0; bx < blocksWide; bx++) {
      const first = (by * 8 * width + bx * 8) * channels
      const red = pixels[first],
        green = pixels[first + 1],
        blue = pixels[first + 2]
      let constant = true
      for (let y = 0; y < 8 && constant; y++) {
        let at = ((by * 8 + y) * width + bx * 8) * channels
        for (let x = 0; x < 8; x++, at += channels)
          if (pixels[at] !== red || pixels[at + 1] !== green || pixels[at + 2] !== blue) {
            constant = false
            break
          }
      }
      if (constant) flat++
    }
  return flat > 0 && flat * 4 >= blocksWide * blocksHigh
}

// Keep a Modular candidate for artwork with a bounded visible-color palette.
export const hasSmallVisiblePalette = (
  pixels: Uint8Array,
  memory?: JpegXlEncoderMemory,
  channels: 3 | 4 = 4,
): boolean => {
  const colors = allocateJpegXlArray(memory, Uint32Array, 4_096)
  let occupied: Uint8Array | undefined
  try {
    occupied = allocateJpegXlArray(memory, Uint8Array, 4_096)
    let count = 0
    for (let offset = 0; offset < pixels.length; offset += channels) {
      const alpha = channels === 3 ? 255 : (pixels[offset + 3] ?? 0)
      if (alpha === 0) continue
      const color =
        (((pixels[offset] ?? 0) << 24) |
          ((pixels[offset + 1] ?? 0) << 16) |
          ((pixels[offset + 2] ?? 0) << 8) |
          alpha) >>>
        0
      let slot = (Math.imul(color ^ (color >>> 16), 0x9e3779b1) >>> 0) & 4_095
      while (occupied[slot] !== 0 && colors[slot] !== color) slot = (slot + 1) & 4_095
      if (occupied[slot] === 0) {
        occupied[slot] = 1
        colors[slot] = color
        if (++count > 2_048) return false
      }
    }
    return true
  } finally {
    if (occupied) memory?.release(occupied)
    memory?.release(colors)
  }
}

// Limit the extra effort-7 search to large white-background documents.
export const isLargeDocumentModularCandidate = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  options: Readonly<
    Pick<
      ResolvedJpegXlEncodeOptions,
      'effort' | 'distance' | 'progressive' | 'sampleBitDepth' | 'colorSemantics'
    >
  >,
): boolean => {
  const channels = format === 'rgba8' ? 4 : 3
  if (
    (format !== 'rgb8' && format !== 'rgba8') ||
    pixels.length !== width * height * channels ||
    width * height < 8_000_000 ||
    options.effort < 7 ||
    options.distance < 2 ||
    options.progressive ||
    options.sampleBitDepth !== 8 ||
    options.colorSemantics.primaries !== 'srgb' ||
    options.colorSemantics.transfer.kind !== 'srgb'
  )
    return false
  if (channels === 4 && !hasOpaque8BitAlpha(pixels)) return false
  const sampleStride = channels * 64
  let white = 0
  let sampled = 0
  for (let offset = 0; offset < pixels.length; offset += sampleStride) {
    sampled++
    if (
      (pixels[offset] ?? 0) >= 248 &&
      (pixels[offset + 1] ?? 0) >= 248 &&
      (pixels[offset + 2] ?? 0) >= 248
    )
      white++
  }
  return white * 5 >= sampled * 4
}

interface DocumentPatch {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface DocumentPatchGroup {
  readonly source: DocumentPatch
  readonly placements: readonly DocumentPatch[]
  atlasX: number
  atlasY: number
}

/** Only repeated, byte-identical small components on a pale page can enter the atlas. */
const findDocumentPatches = (
  pixels: Uint8Array,
  width: number,
  height: number,
  memory: JpegXlEncoderMemory,
  channels: 3 | 4 = 3,
  compareAlpha = true,
): DocumentPatchGroup[] => {
  const count = width * height
  const visited = allocateJpegXlArray(memory, Uint8Array, count)
  const stack = allocateJpegXlArray(memory, Int32Array, count)
  const byShape = new Map<string, DocumentPatch[]>()
  const foreground = (index: number): boolean => {
    const offset = index * channels
    return (
      (pixels[offset] ?? 255) < 245 ||
      (pixels[offset + 1] ?? 255) < 245 ||
      (pixels[offset + 2] ?? 255) < 245
    )
  }
  let componentCount = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x
      if (visited[start] || !foreground(start)) continue
      if (++componentCount > 20_000) {
        memory.release(stack)
        memory.release(visited)
        return []
      }
      visited[start] = 1
      stack[0] = start
      let stackSize = 1
      let minX = x,
        maxX = x,
        minY = y,
        maxY = y,
        darkPixels = 0
      while (stackSize > 0) {
        const position = stack[--stackSize] ?? 0
        const atX = position % width,
          atY = (position / width) | 0
        darkPixels++
        if (atX < minX) minX = atX
        if (atX > maxX) maxX = atX
        if (atY < minY) minY = atY
        if (atY > maxY) maxY = atY
        for (let dy = -1; dy <= 1; dy++) {
          const nextY = atY + dy
          if (nextY < 0 || nextY >= height) continue
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue
            const nextX = atX + dx
            if (nextX < 0 || nextX >= width) continue
            const next = nextY * width + nextX
            if (visited[next] || !foreground(next)) continue
            visited[next] = 1
            stack[stackSize++] = next
          }
        }
      }
      const patchWidth = maxX - minX + 1,
        patchHeight = maxY - minY + 1
      if (patchWidth > 64 || patchHeight > 64 || patchWidth * patchHeight < 20 || darkPixels < 8)
        continue
      const key = `${patchWidth}:${patchHeight}`
      const patches = byShape.get(key) ?? []
      patches.push({
        x: minX,
        y: minY,
        width: patchWidth,
        height: patchHeight,
      })
      byShape.set(key, patches)
    }
  }
  memory.release(stack)
  memory.release(visited)
  const same = (left: DocumentPatch, right: DocumentPatch): boolean => {
    for (let y = 0; y < left.height; y++) {
      for (let x = 0; x < left.width; x++) {
        const a = ((left.y + y) * width + left.x + x) * channels
        const b = ((right.y + y) * width + right.x + x) * channels
        if (
          pixels[a] !== pixels[b] ||
          pixels[a + 1] !== pixels[b + 1] ||
          pixels[a + 2] !== pixels[b + 2] ||
          (channels === 4 && compareAlpha && pixels[a + 3] !== pixels[b + 3])
        )
          return false
      }
    }
    return true
  }
  const groups: DocumentPatchGroup[] = []
  for (const patches of byShape.values()) {
    const byHash = new Map<number, DocumentPatch[]>()
    for (const patch of patches) {
      let hash = 2_166_136_261
      for (let y = 0; y < patch.height; y++) {
        for (let x = 0; x < patch.width; x++) {
          const offset = ((patch.y + y) * width + patch.x + x) * channels
          hash = Math.imul(hash ^ (pixels[offset] ?? 0), 16_777_619)
          hash = Math.imul(hash ^ (pixels[offset + 1] ?? 0), 16_777_619)
          hash = Math.imul(hash ^ (pixels[offset + 2] ?? 0), 16_777_619)
          if (channels === 4 && compareAlpha)
            hash = Math.imul(hash ^ (pixels[offset + 3] ?? 0), 16_777_619)
        }
      }
      const bucket = byHash.get(hash) ?? []
      bucket.push(patch)
      byHash.set(hash, bucket)
    }
    for (const bucket of byHash.values()) {
      if (bucket.length < 2) continue
      const distinct: DocumentPatch[][] = []
      for (const patch of bucket) {
        let group = distinct.find((candidate) => {
          const first = candidate[0]
          return first !== undefined && same(first, patch)
        })
        if (!group) {
          group = []
          distinct.push(group)
        }
        group.push(patch)
      }
      for (const placements of distinct) {
        const source = placements[0]
        if (placements.length < 2 || !source) continue
        groups.push({
          source,
          placements,
          atlasX: 0,
          atlasY: 0,
        })
      }
    }
  }
  return groups
}

export const writeDocumentPatchFeatures = (
  section: Uint8Array,
  groups: readonly DocumentPatchGroup[],
  memory: JpegXlEncoderMemory,
  extraChannels: 0 | 1 = 0,
): Uint8Array => {
  return withJpegXlMemory(memory, () => {
    const placements = groups.reduce((sum, group) => sum + group.placements.length, 0)
    const values = allocateJpegXlArray(
      memory,
      Uint32Array,
      1 + groups.length * 6 + placements * (3 + extraChannels),
    )
    let count = 0
    values[count++] = groups.length
    const signed = (value: number): number => (value < 0 ? -2 * value - 1 : 2 * value)
    for (const group of groups) {
      values[count++] = 3
      values[count++] = group.atlasX
      values[count++] = group.atlasY
      values[count++] = group.source.width - 1
      values[count++] = group.source.height - 1
      values[count++] = group.placements.length - 1
      let previousX = 0,
        previousY = 0
      for (let index = 0; index < group.placements.length; index++) {
        const patch = group.placements[index]
        if (!patch) throw invalidJpegXlInput('patch placement is missing')
        values[count++] = index === 0 ? patch.x : signed(patch.x - previousX)
        values[count++] = index === 0 ? patch.y : signed(patch.y - previousY)
        values[count++] = 1 // Replace all three color channels from the reference.
        if (extraChannels === 1) values[count++] = 1 // Preserve the exact alpha sample too.
        previousX = patch.x
        previousY = patch.y
      }
    }
    if (count !== values.length) throw invalidJpegXlInput('document patch token count is invalid')
    const baseline = withJpegXlMemory(memory, () => {
      const frequencies = allocateJpegXlArray(memory, Uint32Array, 512)
      for (let index = 0; index < count; index++) {
        const token = hybridToken(values[index] ?? 0)
        frequencies[token] = (frequencies[token] ?? 0) + 1
      }
      const writer = new JpegXlBitWriter(memory)
      const encoding = writePrefixCode(writer, 10, frequencies)
      for (let index = 0; index < count; index++)
        writeHybridUint(writer, values[index] ?? 0, encoding)
      const bits = writer.bitPosition
      memory.release(frequencies)
      memory.release(encoding.keys)
      memory.release(encoding.lengths)
      return { bytes: writer.finish(), bits }
    })
    let selected = baseline
    try {
      selected = withJpegXlMemory(memory, () => {
        const contexts = allocateJpegXlArray(memory, Uint8Array, count)
        let at = 1
        for (const group of groups) {
          contexts[at++] = 1
          contexts[at++] = 3
          contexts[at++] = 3
          contexts[at++] = 2
          contexts[at++] = 2
          contexts[at++] = 7
          for (let index = 0; index < group.placements.length; index++) {
            contexts[at++] = index === 0 ? 4 : 6
            contexts[at++] = index === 0 ? 4 : 6
            contexts[at++] = 5
            if (extraChannels === 1) contexts[at++] = 5
          }
        }
        if (at !== count) throw invalidJpegXlInput('document patch context count is invalid')
        const contextMap = copyJpegXlArray(memory, Uint8Array, [0, 1, 3, 0, 0, 2, 0, 0, 1, 1])
        const frequencies = Array.from({ length: 4 }, () =>
          allocateJpegXlArray(memory, Uint32Array, 512),
        )
        for (let index = 0; index < count; index++) {
          const counts = frequencies[contextMap[contexts[index] ?? 0] ?? 0]
          if (!counts) throw invalidJpegXlInput('document patch histogram is missing')
          const token = hybridToken(values[index] ?? 0)
          counts[token] = (counts[token] ?? 0) + 1
        }
        const numeric = frequencies[0],
          sizes = frequencies[3]
        if (!numeric || !sizes) throw invalidJpegXlInput('document patch field models are missing')
        let best = baseline
        for (const models of [4, 3]) {
          if (models === 3) {
            contextMap[2] = 0
            for (let token = 0; token < 512; token++)
              numeric[token] = (numeric[token] ?? 0) + (sizes[token] ?? 0)
          }
          const candidate = withJpegXlMemory(memory, () => {
            const writer = new JpegXlBitWriter(memory)
            const encodings = writeChannelPrefixCode(
              writer,
              contextMap,
              frequencies.slice(0, models),
            )
            for (let index = 0; index < count; index++) {
              const encoding = encodings[contextMap[contexts[index] ?? 0] ?? 0]
              if (!encoding) throw invalidJpegXlInput('document patch prefix code is missing')
              writeHybridUint(writer, values[index] ?? 0, encoding)
            }
            const bits = writer.bitPosition
            for (const encoding of encodings) {
              memory.release(encoding.keys)
              memory.release(encoding.lengths)
            }
            return { bytes: writer.finish(), bits }
          })
          if (candidate.bits < best.bits) {
            if (best !== baseline) memory.release(best.bytes)
            best = candidate
          } else memory.release(candidate.bytes)
        }
        return best
      })
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
    }
    memory.release(values)
    const writer = new JpegXlBitWriter(memory)
    writer.writeEncodedBits(selected.bytes, selected.bits)
    for (const byte of section) writer.writeBits(byte, 8)
    return writer.finish()
  })
}

const writeModularFrameHeader = (
  writer: JpegXlBitWriter,
  reference: boolean,
  width: number,
  height: number,
  sections: readonly Uint8Array[],
  hasAlpha = false,
  groupShift = 3,
  patches = false,
): void => {
  writer.writeBits(0, 1)
  writeU32(writer, reference ? 2 : 0, jpegXlZeroToThreeDistribution)
  writer.writeBits(1, 1) // Modular.
  if (reference || !patches) writeZeroU64(writer)
  else {
    writer.writeBits(1, 2)
    writer.writeBits(1, 4) // Patch dictionary frame flag, value 2.
  }
  writer.writeBits(0, 1) // RGB, without an XYB color transform.
  writeU32(writer, 1, jpegXlUpsamplingDistribution)
  if (hasAlpha) writeU32(writer, 1, jpegXlUpsamplingDistribution)
  writer.writeBits(groupShift, 2) // Modular group dimension.
  if (!reference)
    writeU32(writer, 1, [{ value: 1 }, { value: 2 }, { value: 3 }, { bits: 3, offset: 4 }])
  writer.writeBits(reference ? 1 : 0, 1)
  if (reference) {
    writeU32(writer, width, jpegXlFrameSizeDistribution)
    writeU32(writer, height, jpegXlFrameSizeDistribution)
    writeU32(writer, 3, jpegXlZeroToThreeDistribution)
    writer.writeBits(1, 1) // Patch reference is stored before color transform.
  } else {
    writeU32(writer, 0, jpegXlBlendModeDistribution)
    if (hasAlpha) writeU32(writer, 0, jpegXlBlendModeDistribution)
    writer.writeBits(1, 1) // Final displayed frame.
  }
  writeName(writer)
  writer.writeBits(0, 1) // Custom loop filter.
  writer.writeBits(0, 1) // No Gaborish.
  writer.writeBits(0, 2) // No EPF.
  writeZeroU64(writer)
  writeZeroU64(writer)
  writer.writeBits(0, 1) // Default section order.
  writer.alignToByte()
  for (const section of sections) writeU32(writer, section.length, jpegXlSectionSizeDistribution)
  writer.alignToByte()
}

const writeDocumentFrameHeader = (
  reference: boolean,
  width: number,
  height: number,
  sections: readonly Uint8Array[],
  memory: JpegXlEncoderMemory,
  hasAlpha = false,
  groupShift = 3,
): Uint8Array => {
  const writer = new JpegXlBitWriter(memory)
  writeModularFrameHeader(writer, reference, width, height, sections, hasAlpha, groupShift, true)
  return writer.finish()
}

const countPatchAtlas = (groups: readonly DocumentPatchGroup[]) => {
  let placements = 0,
    covered = 0,
    atlasPixels = 0
  for (const group of groups) {
    placements += group.placements.length
    covered += group.source.width * group.source.height * group.placements.length
    atlasPixels += group.source.width * group.source.height
  }
  return { placements, covered, atlasPixels }
}

const layoutPatchAtlas = (groups: DocumentPatchGroup[], atlasPixels: number) => {
  groups.sort(
    (left, right) =>
      right.source.height - left.source.height || right.source.width - left.source.width,
  )
  const atlasWidth = Math.min(1_024, Math.max(64, Math.ceil(Math.sqrt(atlasPixels * 1.4))))
  let shelfX = 0,
    shelfY = 0,
    shelfHeight = 0
  for (const group of groups) {
    const patch = group.source
    if (shelfX + patch.width > atlasWidth) {
      shelfY += shelfHeight
      shelfX = 0
      shelfHeight = 0
    }
    group.atlasX = shelfX
    group.atlasY = shelfY
    shelfX += patch.width
    shelfHeight = Math.max(shelfHeight, patch.height)
  }
  const atlasHeight = shelfY + shelfHeight
  return { atlasWidth, atlasHeight }
}

export const encodeJpegXlDocumentPatchCandidate = async (
  pixels: Uint8Array,
  width: number,
  height: number,
  options: Readonly<ResolvedJpegXlEncodeOptions>,
  memory: JpegXlEncoderMemory,
  checkpoint: () => Promise<void>,
  format: 'rgb8' | 'rgba8' = 'rgb8',
  finder: 'document' | 'flat' = 'document',
  allowSmallGroups = false,
  localColorSamples = 0,
  opaqueColor = false,
  sourceChannels?: 4,
): Promise<EncodedJpegXlCodestream | undefined> => {
  if (sourceChannels !== undefined && format !== 'rgb8')
    throw invalidJpegXlInput('RGB document projection requires RGB8 output')
  const channels = format === 'rgba8' ? 4 : 3
  const sourceStride = sourceChannels ?? channels
  const compareAlpha = format === 'rgba8' && !opaqueColor
  const groups =
    finder === 'flat'
      ? findFlatScreenshotPatches(pixels, width, height, memory, sourceStride, compareAlpha)
      : findDocumentPatches(pixels, width, height, memory, sourceStride, compareAlpha)
  const { placements, covered, atlasPixels } = countPatchAtlas(groups)
  if (
    groups.length === 0 ||
    groups.length > 1_024 ||
    placements < (options.mode === 'lossless' ? 40 : 500) ||
    covered < width * height * (finder === 'flat' ? 0.005 : 0.05) ||
    atlasPixels > (finder === 'flat' ? 262_144 : 1_000_000)
  )
    return undefined
  const { atlasWidth, atlasHeight } = layoutPatchAtlas(groups, atlasPixels)
  if (atlasHeight > 1_024) return undefined
  const atlas = allocateJpegXlArray(memory, Uint8Array, atlasWidth * atlasHeight * channels)
  const display =
    sourceChannels === undefined
      ? copyJpegXlArray(memory, Uint8Array, pixels)
      : allocateJpegXlArray(memory, Uint8Array, width * height * channels)
  if (sourceChannels !== undefined)
    for (
      let source = 0, target = 0;
      source < pixels.length;
      source += sourceStride, target += channels
    ) {
      display[target] = pixels[source] ?? 0
      display[target + 1] = pixels[source + 1] ?? 0
      display[target + 2] = pixels[source + 2] ?? 0
    }
  atlas.fill(255)
  for (const group of groups) {
    const source = group.source
    for (let y = 0; y < source.height; y++) {
      const from = ((source.y + y) * width + source.x) * sourceStride
      const to = ((group.atlasY + y) * atlasWidth + group.atlasX) * channels
      if (sourceChannels === undefined)
        atlas.set(pixels.subarray(from, from + source.width * channels), to)
      else
        for (let x = 0; x < source.width; x++) {
          const input = from + x * sourceStride
          const output = to + x * channels
          atlas[output] = pixels[input] ?? 0
          atlas[output + 1] = pixels[input + 1] ?? 0
          atlas[output + 2] = pixels[input + 2] ?? 0
        }
    }
    for (const patch of group.placements) {
      if (finder === 'document')
        for (let y = 0; y < patch.height; y++) {
          const start = ((patch.y + y) * width + patch.x) * channels
          display.fill(255, start, start + patch.width * channels)
        }
      else {
        const background =
          (Math.max(0, patch.y - 1) * width + Math.max(0, patch.x - 1)) * sourceStride
        for (let y = 0; y < patch.height; y++)
          for (let x = 0; x < patch.width; x++) {
            const at = ((patch.y + y) * width + patch.x + x) * channels
            for (let channel = 0; channel < channels; channel++)
              display[at + channel] = pixels[background + channel] ?? 0
          }
      }
    }
  }
  if (options.mode === 'lossy')
    for (let index = 0; index < display.length; index++)
      display[index] = Math.min(255, ((display[index] ?? 0) + 2) & ~3)
  await checkpoint()
  const referenceSections = await encodeFrameSections(
    atlas,
    atlasWidth,
    atlasHeight,
    format,
    options.mode === 'lossless' ? options.effort : 3,
    memory,
    checkpoint,
  )
  const smallGroups =
    allowSmallGroups &&
    options.mode === 'lossless' &&
    options.effort >= 7 &&
    finder === 'flat' &&
    Math.max(width, height) > 1_024 &&
    Math.ceil(width / 256) * Math.ceil(height / 256) <= 64
  const displaySections = smallGroups
    ? await encodeAdaptiveFrameSections(
        display,
        width,
        height,
        format,
        7,
        memory,
        checkpoint,
        undefined,
        256,
        16384,
        localColorSamples > 0,
        localColorSamples || 4096,
        localColorSamples > 0 ? 0.5 : 1,
      )
    : await encodeFrameSections(display, width, height, format, options.effort, memory, checkpoint)
  const firstDisplaySection = displaySections[0]
  if (!firstDisplaySection) throw invalidJpegXlInput('document display section is missing')
  const patchedSection = writeDocumentPatchFeatures(
    firstDisplaySection,
    groups,
    memory,
    channels === 4 ? 1 : 0,
  )
  const patchedDisplaySections = [patchedSection, ...displaySections.slice(1)]
  const imageWriter = new JpegXlBitWriter(memory)
  writeImageHeader(imageWriter, width, height, format, options, false)
  const imageHeader = imageWriter.finish()
  const referenceHeader = writeDocumentFrameHeader(
    true,
    atlasWidth,
    atlasHeight,
    referenceSections,
    memory,
    channels === 4,
  )
  const displayHeader = writeDocumentFrameHeader(
    false,
    width,
    height,
    patchedDisplaySections,
    memory,
    channels === 4,
    smallGroups ? 1 : 3,
  )
  const header = concatenate([imageHeader, referenceHeader], memory)
  const sections = [...referenceSections, displayHeader, ...patchedDisplaySections]
  const byteLength = header.length + jpegXlPartsByteLength(sections)
  return {
    header,
    sections,
    byteLength,
    ...(opaqueColor
      ? {
          colorBits:
            estimateJpegXlModularColorBits(atlas, atlasWidth, channels, memory) +
            estimateJpegXlModularColorBits(display, width, channels, memory) +
            patchColorBits(groups, memory),
        }
      : {}),
  }
}

const encodeJpegXlScreenshotPatchCandidate = async (
  pixels: Uint8Array,
  width: number,
  height: number,
  options: Readonly<ResolvedJpegXlEncodeOptions>,
  imageHeader: Uint8Array,
  memory: JpegXlEncoderMemory,
  checkpoint: () => Promise<void>,
  limits: Readonly<ImageLimits>,
  format: 'rgb8' | 'rgba8' = 'rgb8',
): Promise<EncodedJpegXlCodestream | undefined> => {
  const channels = format === 'rgba8' ? 4 : 3
  if (!hasFlatScreenshotBackground(pixels, width, height, channels)) return undefined
  const groups = findFlatScreenshotPatches(pixels, width, height, memory, channels, false)
  const { placements, covered, atlasPixels } = countPatchAtlas(groups)
  if (
    groups.length === 0 ||
    groups.length > 1_024 ||
    placements < 40 ||
    covered * 200 < width * height ||
    atlasPixels > 262_144
  )
    return undefined
  const { atlasWidth, atlasHeight } = layoutPatchAtlas(groups, atlasPixels)
  if (atlasHeight > 1_024) return undefined
  const atlas = allocateJpegXlArray(memory, Uint8Array, atlasWidth * atlasHeight * channels)
  const display = copyJpegXlArray(memory, Uint8Array, pixels)
  atlas.fill(255)
  for (const group of groups) {
    const source = group.source
    for (let y = 0; y < source.height; y++) {
      const from = ((source.y + y) * width + source.x) * channels
      const to = ((group.atlasY + y) * atlasWidth + group.atlasX) * channels
      atlas.set(pixels.subarray(from, from + source.width * channels), to)
    }
    for (const patch of group.placements) {
      const backgroundX = Math.max(0, patch.x - 1),
        backgroundY = Math.max(0, patch.y - 1),
        background = (backgroundY * width + backgroundX) * channels
      const red = pixels[background] ?? 0,
        green = pixels[background + 1] ?? 0,
        blue = pixels[background + 2] ?? 0
      for (let y = 0; y < patch.height; y++) {
        for (let x = 0; x < patch.width; x++) {
          const at = ((patch.y + y) * width + patch.x + x) * channels
          display[at] = red
          display[at + 1] = green
          display[at + 2] = blue
          if (channels === 4) display[at + 3] = 255
        }
      }
    }
  }
  const forwardColor = {
    ...options.colorSemantics,
    storageBytes: 1,
    intensityTarget: options.toneMapping.intensityTarget,
    ...(options.alphaBitDepth === undefined ? {} : { alphaBitDepth: options.alphaBitDepth }),
  } as const
  await checkpoint()
  const reference = await encodeJpegXlVarDct8Async(
    atlas,
    atlasWidth,
    atlasHeight,
    1,
    memory,
    checkpoint,
    channels,
    3,
    imageHeader,
    8,
    false,
    forwardColor,
    limits,
    { reference: true },
  )
  const displayed = await encodeJpegXlVarDct8Async(
    display,
    width,
    height,
    options.distance,
    memory,
    checkpoint,
    channels,
    options.effort,
    new Uint8Array(0),
    8,
    false,
    forwardColor,
    limits,
    {
      patchGlobalSection: (section) =>
        writeDocumentPatchFeatures(section, groups, memory, channels === 4 ? 1 : 0),
    },
  )
  const header = reference[0]
  if (!header) throw invalidJpegXlInput('screenshot reference header is missing')
  const sections = [...reference.slice(1), ...displayed]
  return {
    header,
    sections,
    byteLength: header.length + jpegXlPartsByteLength(sections),
    colorBits:
      jpegXlVarDctColorBits(reference) +
      jpegXlVarDctColorBits(displayed) +
      patchColorBits(groups, memory),
  }
}

const encodeLossyCodestream = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: ModularPixelFormat,
  options: Readonly<ResolvedJpegXlEncodeOptions>,
  memory: JpegXlEncoderMemory,
  checkpoint: () => Promise<void>,
  limits: Readonly<ImageLimits>,
  parallel?: EncodeRequest,
): Promise<EncodedJpegXlCodestream> =>
  withJpegXlMemoryAsync(memory, async () => {
    const writer = new JpegXlBitWriter(memory)
    writeImageHeader(writer, width, height, format, options, true)
    const imageHeader = writer.finish()
    const forwardChannels = format.startsWith('gray') ? 1 : format.startsWith('rgba') ? 4 : 3
    const sdrColor =
      options.effort >= 7 &&
      options.sampleBitDepth === 8 &&
      options.colorSemantics.primaries === 'srgb' &&
      options.colorSemantics.transfer.kind === 'srgb'
    const opaqueSdrColor =
      (format === 'rgb8' ||
        (format === 'rgba8' && options.alphaBitDepth === 8 && hasOpaque8BitAlpha(pixels))) &&
      sdrColor
    const colorFormat = format === 'rgba8' ? 'rgba8' : 'rgb8'
    const colorStride = colorFormat === 'rgba8' ? 4 : 3
    const forwardColor = {
      ...options.colorSemantics,
      storageBytes: format.endsWith('16') ? 2 : 1,
      intensityTarget: options.toneMapping.intensityTarget,
      ...(options.alphaBitDepth === undefined ? {} : { alphaBitDepth: options.alphaBitDepth }),
    } as const
    const encodeForward = (frame?: Readonly<JpegXlForwardFrameOptions>) =>
      encodeJpegXlVarDct8Async(
        pixels,
        width,
        height,
        options.distance,
        memory,
        checkpoint,
        forwardChannels,
        options.effort,
        imageHeader,
        options.sampleBitDepth,
        options.progressive,
        forwardColor,
        limits,
        parallel ? { ...frame, parallel } : frame,
      )
    // Opaque 8-bit sRGB photos use the libjxl-derived transform and quantization decisions.
    // Artwork, screenshots and documents with many flat blocks keep the established encoder.
    const libjxlPolicy =
      opaqueSdrColor &&
      !options.progressive &&
      !hasManyFlatBlocks(pixels, width, height, colorStride)
    const parts = await encodeForward(libjxlPolicy ? { libjxlPolicy } : undefined)
    const header = parts[0]
    if (!header) throw invalidJpegXlInput('forward header is missing')
    const primary = {
      header,
      sections: parts.slice(1),
      byteLength: jpegXlPartsByteLength(parts),
    }
    let selected: EncodedJpegXlCodestream = {
      ...primary,
      colorBits: jpegXlVarDctColorBits(parts),
    }
    const cost = (candidate: EncodedJpegXlCodestream): number => {
      if (!opaqueSdrColor) return candidate.byteLength * 8
      if (candidate.colorBits === undefined)
        throw invalidJpegXlInput('opaque color cost is missing')
      return candidate.colorBits
    }
    if (
      (opaqueSdrColor || format === 'rgba8') &&
      sdrColor &&
      !options.progressive &&
      (format === 'rgb8' || options.alphaBitDepth === 8)
    ) {
      // An exact palette must save 5% against the established lossy stream. The libjxl
      // policy writes leaner lossy streams, so there an exact palette wins at equal cost.
      const exactMargin = libjxlPolicy ? 20 : 19
      let smallPalette = false
      try {
        const modular = await withJpegXlMemoryAsync(memory, async () => {
          await checkpoint()
          if (!hasSmallVisiblePalette(pixels, memory, colorStride)) return undefined
          smallPalette = true
          let normalized: Uint8Array | undefined
          if (format === 'rgba8') {
            for (let offset = 0; offset < pixels.length; offset += 4) {
              if (
                pixels[offset + 3] === 0 &&
                ((pixels[offset] ?? 0) | (pixels[offset + 1] ?? 0) | (pixels[offset + 2] ?? 0)) !==
                  0
              ) {
                normalized = allocateJpegXlArray(memory, Uint8Array, pixels.length)
                normalized.set(pixels)
                break
              }
            }
          }
          if (normalized)
            for (let offset = 0; offset < normalized.length; offset += 4)
              if (normalized[offset + 3] === 0) normalized.fill(0, offset, offset + 3)
          // An opaque exact palette wins only at or below this many bytes; the lossless
          // search skips learned trees that cannot reach it.
          const exactBudgetBytes = Math.floor((cost(selected) * exactMargin) / 160)
          if (opaqueSdrColor && format === 'rgba8') {
            // Both opaque layouts compare the same actual RGB lossless stream. Read its
            // color planes through the RGBA stride instead of staging a full RGB bitmap.
            // Only the scalar cost escapes the probe before any RGBA encoding.
            const colorBits = await withJpegXlMemoryAsync(memory, async () => {
              const canonical = await encodeCodestream(
                pixels,
                width,
                height,
                'rgb8',
                { ...options, mode: 'lossless' },
                memory,
                checkpoint,
                undefined,
                false,
                false,
                4,
                exactBudgetBytes,
              )
              return canonical.byteLength * 8
            })
            if (!(colorBits * 20 <= cost(selected) * exactMargin)) return undefined
            const candidate = await encodeCodestream(
              pixels,
              width,
              height,
              format,
              { ...options, mode: 'lossless' },
              memory,
              checkpoint,
            )
            return { ...candidate, colorBits }
          }
          const candidate = await encodeCodestream(
            normalized ?? pixels,
            width,
            height,
            format,
            { ...options, mode: 'lossless' },
            memory,
            checkpoint,
            undefined,
            false,
            false,
            undefined,
            opaqueSdrColor ? exactBudgetBytes : undefined,
          )
          const measured = opaqueSdrColor
            ? { ...candidate, colorBits: candidate.byteLength * 8 }
            : candidate
          // Translucent visible palettes must retain exact colors: a smaller DC
          // payload can lower the lossy stream below the palette without removing
          // its color error. Allocation refusal still keeps the completed fallback.
          return !opaqueSdrColor || cost(measured) * 20 <= cost(selected) * exactMargin
            ? measured
            : undefined
        })
        // Both layouts retain their original alpha samples.
        if (modular) {
          // Accepted exact palettes end lossy competition at every image size.
          return modular
        }
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
      if (smallPalette && options.distance >= 2) {
        try {
          const quantized = await withJpegXlMemoryAsync(memory, async () => {
            await checkpoint()
            const normalized = quantizeFlatPalette(
              pixels,
              width,
              options.distance,
              memory,
              colorStride,
            )
            if (!normalized) return undefined
            const colorBits = opaqueSdrColor
              ? estimateJpegXlModularColorBits(normalized, width, colorStride, memory)
              : undefined
            if (colorBits !== undefined && !(colorBits * 20 <= cost(selected) * 19))
              return undefined
            const candidate = await encodeCodestream(
              normalized,
              width,
              height,
              format,
              { ...options, mode: 'lossless' },
              memory,
              checkpoint,
            )
            const measured = colorBits === undefined ? candidate : { ...candidate, colorBits }
            return cost(measured) * 20 <= cost(selected) * 19 ? measured : undefined
          })
          if (quantized) {
            selected = quantized
          }
        } catch (error) {
          rethrowJpegXlNonLimitError(error)
        }
      }
    }
    // Effort 9 retains the complete strategy alternative for the established encoder.
    if (options.effort === 9 && !libjxlPolicy) {
      try {
        await checkpoint()
        const alternateParts = await encodeForward({
          strategyPolicy: 'rate-distortion',
        })
        const alternateHeader = alternateParts[0]
        if (!alternateHeader) throw invalidJpegXlInput('alternate header is missing')
        const alternate: EncodedJpegXlCodestream = {
          header: alternateHeader,
          sections: alternateParts.slice(1),
          byteLength: jpegXlPartsByteLength(alternateParts),
          colorBits: jpegXlVarDctColorBits(alternateParts),
        }
        if (cost(alternate) * 100 <= cost(selected) * 99) selected = alternate
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
    }
    if (
      opaqueSdrColor &&
      !options.progressive &&
      options.distance >= 2 &&
      options.distance <= 4 &&
      width * height >= 262_144 &&
      width * height <= 4_194_304
    ) {
      try {
        const screenshot = await encodeJpegXlScreenshotPatchCandidate(
          pixels,
          width,
          height,
          options,
          imageHeader,
          memory,
          checkpoint,
          limits,
          colorFormat,
        )
        if (screenshot && cost(screenshot) * 200 <= cost(selected) * 199) selected = screenshot
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
    }
    if (!isLargeDocumentModularCandidate(pixels, width, height, format, options)) return selected
    try {
      const quantized = allocateJpegXlArray(memory, Uint8Array, pixels.length)
      for (let index = 0; index < pixels.length; index++)
        quantized[index] = Math.min(255, ((pixels[index] ?? 0) + 2) & ~3)
      const modular = await encodeCodestream(
        quantized,
        width,
        height,
        colorFormat,
        options,
        memory,
        checkpoint,
      )
      // The enclosing memory scope retains only the selected codestream.
      const measuredModular = opaqueSdrColor
        ? {
            ...modular,
            colorBits: estimateJpegXlModularColorBits(quantized, width, colorStride, memory),
          }
        : modular
      const documentSelected =
        cost(measuredModular) * 5 <= cost(selected) * 4 ? measuredModular : selected
      try {
        const patched = await encodeJpegXlDocumentPatchCandidate(
          pixels,
          width,
          height,
          options,
          memory,
          checkpoint,
          colorFormat,
          'document',
          false,
          0,
          opaqueSdrColor,
        )
        return patched && cost(patched) * 20 <= cost(documentSelected) * 19
          ? patched
          : documentSelected
      } catch (error) {
        if (isLimitExceeded(error)) return documentSelected
        throw error
      }
    } catch (error) {
      if (isLimitExceeded(error)) return selected
      throw error
    }
  })

const encodeCodestream = (
  pixels: Uint8Array,
  width: number,
  height: number,
  format: 'gray8' | 'gray16' | 'rgb8' | 'rgb16' | 'rgba8' | 'rgba16',
  options: Readonly<ResolvedJpegXlEncodeOptions>,
  memory?: JpegXlEncoderMemory,
  checkpoint?: () => Promise<void>,
  evidence?: ModularGroupSearchEvidence[],
  localColor = false,
  smallFast = false,
  sourceChannels?: 4,
  budgetBytes?: number,
): Promise<EncodedJpegXlCodestream> => {
  return withJpegXlMemoryAsync(memory, async () => {
    if (sourceChannels !== undefined && (format !== 'rgb8' || options.effort < 7))
      throw invalidJpegXlInput('RGB projection requires an effort-7/9 RGB8 probe')
    const sections = smallFast
      ? await encodeChannelPrefixFrameSections(
          pixels,
          width,
          height,
          format,
          memory,
          checkpoint,
          256,
          options.workers,
        )
      : localColor
        ? await encodeAdaptiveFrameSections(
            pixels,
            width,
            height,
            format,
            options.effort,
            memory,
            checkpoint,
            evidence,
            512,
            65536,
            true,
            4096,
            1,
            sourceChannels,
          )
        : await encodeFrameSections(
            pixels,
            width,
            height,
            format,
            options.effort,
            memory,
            checkpoint,
            evidence,
            sourceChannels,
            budgetBytes,
            options.workers,
          )
    const sectionBytes = jpegXlPartsByteLength(sections)
    const remainingOutputBytes = (memory?.outputLimit ?? 134_217_728) - sectionBytes
    if (remainingOutputBytes < 1)
      throw limitExceeded('JPEG XL encoded output exceeds maxOutputBytes')
    const writer = new JpegXlBitWriter(memory, remainingOutputBytes)
    const hasAlpha = format.startsWith('rgba')

    writeImageHeader(writer, width, height, format, options)

    writeModularFrameHeader(
      writer,
      false,
      width,
      height,
      sections,
      hasAlpha,
      smallFast ? 1 : localColor ? 2 : 3,
    )
    const header = writer.finish()
    const selected = Object.freeze({
      header,
      sections,
      byteLength: jpegXlPartsByteLength(sections, header.length),
    })
    if (
      localColor ||
      options.mode !== 'lossless' ||
      (options.effort < 7 && options.effort !== 1) ||
      (options.effort === 1 && hasLargeTile(width, height)) ||
      !isRgb8(format) ||
      width * height < 262_144 ||
      width * height > 4_194_304 ||
      options.sampleBitDepth !== 8 ||
      options.colorSemantics.primaries !== 'srgb' ||
      options.colorSemantics.transfer.kind !== 'srgb' ||
      !memory ||
      !checkpoint
    )
      return selected
    const fast = options.effort === 1
    const search = (localEvidence?: ModularGroupSearchEvidence[]) =>
      memory.runAsync(() =>
        encodeCodestream(
          pixels,
          width,
          height,
          format,
          options,
          memory,
          checkpoint,
          localEvidence,
          !fast,
          fast,
          sourceChannels,
        ),
      )
    const channels = sourceChannels ?? (format === 'rgba8' ? 4 : 3)
    let white = 0,
      sampled = 0
    for (let offset = 0; offset < pixels.length; offset += channels * 64) {
      sampled++
      if (
        (pixels[offset] ?? 0) >= 245 &&
        (pixels[offset + 1] ?? 0) >= 245 &&
        (pixels[offset + 2] ?? 0) >= 245
      )
        white++
    }
    if (fast) {
      if (smallFast) return selected
      try {
        const candidate = await search()
        return candidate.byteLength < selected.byteLength ? candidate : selected
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
        return selected
      }
    }
    let best = selected
    // When flat patches shrink the frame, document patches found no more on the measured text
    // and screenshots. Effort 7 searches document patches only when flat patches did not;
    // effort 9 always searches both.
    for (const finder of options.effort === 9
      ? (['document', 'flat'] as const)
      : (['flat', 'document'] as const)) {
      if (finder === 'document' && options.effort === 7 && best !== selected) continue
      if (
        finder === 'document'
          ? white * 2 < sampled
          : !hasFlatScreenshotBackground(pixels, width, height, channels)
      )
        continue
      // Effort 9 also retries flat patches with local color.
      for (const localColorSamples of finder === 'flat' && options.effort === 9
        ? [0, 16384]
        : [0]) {
        try {
          const patched = await memory.runAsync(() =>
            encodeJpegXlDocumentPatchCandidate(
              pixels,
              width,
              height,
              options,
              memory,
              checkpoint,
              format,
              finder,
              // Cheap ordinary frames already compress below half a bit per pixel.
              selected.byteLength * 16 >= width * height,
              localColorSamples,
              false,
              sourceChannels,
            ),
          )
          if (patched && patched.byteLength < best.byteLength) best = patched
        } catch (error) {
          rethrowJpegXlNonLimitError(error)
        }
      }
    }
    // Effort 9 also searches local color groups. On photos this takes a quarter to half of
    // the effort-7 time for under 1% smaller files.
    if (options.effort === 9 && (width > 512 || height > 512)) {
      try {
        const localEvidence: ModularGroupSearchEvidence[] | undefined = evidence ? [] : undefined
        const candidate = await search(localEvidence)
        if (candidate.byteLength < best.byteLength) {
          best = candidate
          if (evidence && localEvidence) {
            evidence.length = 0
            evidence.push(...localEvidence)
          }
        }
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
    }
    return best
  })
}

const supportedFormat = (
  format: PixelFormat,
): format is 'gray8' | 'gray16' | 'rgb8' | 'rgb16' | 'rgba8' | 'rgba16' =>
  format === 'gray8' ||
  format === 'gray16' ||
  format === 'rgb8' ||
  format === 'rgb16' ||
  format === 'rgba8' ||
  format === 'rgba16'

const sampleBitDepth = (name: string, value: unknown): JpegXlSampleBitDepth | undefined => {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 8 || value > 16) {
    throw invalidInput(`JPEG XL ${name} must be an integer from 8 to 16`)
  }
  return value as JpegXlSampleBitDepth
}

export const resolveJpegXlEncodeOptions = (
  value: unknown,
  format: 'gray8' | 'gray16' | 'rgb8' | 'rgb16' | 'rgba8' | 'rgba16',
  colorSemantics: PixelColorSemantics,
  width: number,
  height: number,
): Readonly<ResolvedJpegXlEncodeOptions> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidJpegXlInput('encoder options must be an object')
  }
  const options = value as Readonly<Record<string, unknown>>
  for (const key of Object.keys(options)) {
    if (
      key !== 'maxWorkingBytes' &&
      key !== 'maxOutputBytes' &&
      key !== 'mode' &&
      key !== 'distance' &&
      key !== 'progressive' &&
      key !== 'effort' &&
      key !== 'container' &&
      key !== 'gainMap' &&
      key !== 'codestreamLevel' &&
      key !== 'sampleBitDepth' &&
      key !== 'alphaBitDepth' &&
      key !== 'orientation' &&
      key !== 'toneMapping' &&
      key !== 'intrinsicSize'
    ) {
      throw invalidInput(`Unknown JPEG XL encoder option: ${key}`)
    }
  }
  if (
    options.maxWorkingBytes !== undefined &&
    (typeof options.maxWorkingBytes !== 'number' ||
      !Number.isSafeInteger(options.maxWorkingBytes) ||
      options.maxWorkingBytes < 1)
  )
    throw invalidJpegXlInput('maxWorkingBytes must be a positive safe integer')
  if (
    options.maxOutputBytes !== undefined &&
    (typeof options.maxOutputBytes !== 'number' ||
      !Number.isSafeInteger(options.maxOutputBytes) ||
      options.maxOutputBytes < 1 ||
      options.maxOutputBytes > resolveJpegXlLimits().maxCodestreamBytes)
  )
    throw invalidJpegXlInput('maxOutputBytes must be a positive integer at most 134217728')
  if (options.mode !== undefined && options.mode !== 'lossless' && options.mode !== 'lossy') {
    throw invalidJpegXlInput('encoder mode must be lossless or lossy')
  }
  if (
    options.progressive !== undefined &&
    (typeof options.progressive !== 'boolean' || options.mode !== 'lossy')
  )
    throw invalidJpegXlInput('progressive requires a boolean and mode: lossy')
  if (options.distance !== undefined && options.mode !== 'lossy')
    throw invalidJpegXlInput('distance requires mode: lossy')
  if (
    options.distance !== undefined &&
    (typeof options.distance !== 'number' ||
      !Number.isFinite(options.distance) ||
      options.distance < 0.25 ||
      options.distance > 25)
  )
    throw invalidJpegXlInput('lossy distance must be between 0.25 and 25')
  if (
    options.effort !== undefined &&
    options.effort !== 1 &&
    options.effort !== 3 &&
    options.effort !== 5 &&
    options.effort !== 7 &&
    options.effort !== 9
  ) {
    throw invalidJpegXlInput('encoder effort must be 1, 3, 5, 7, or 9')
  }
  if (options.container !== undefined && typeof options.container !== 'boolean') {
    throw invalidJpegXlInput('encoder container must be a boolean')
  }
  if (
    options.codestreamLevel !== undefined &&
    options.codestreamLevel !== 'auto' &&
    options.codestreamLevel !== 5 &&
    options.codestreamLevel !== 10
  ) {
    throw invalidJpegXlInput('codestreamLevel must be auto, 5, or 10')
  }
  if (
    options.orientation !== undefined &&
    (typeof options.orientation !== 'number' ||
      !Number.isInteger(options.orientation) ||
      options.orientation < 1 ||
      options.orientation > 8)
  ) {
    throw invalidJpegXlInput('encoder orientation must be an integer from 1 to 8')
  }
  const declaredColorDepth = sampleBitDepth('sampleBitDepth', options.sampleBitDepth)
  let intrinsicSize: Readonly<{ width: number; height: number }> | undefined
  if (options.intrinsicSize !== undefined) {
    const size = options.intrinsicSize
    if (
      typeof size !== 'object' ||
      size === null ||
      !('width' in size) ||
      !('height' in size) ||
      Object.keys(size).some((key) => key !== 'width' && key !== 'height') ||
      typeof size.width !== 'number' ||
      typeof size.height !== 'number' ||
      !Number.isSafeInteger(size.width) ||
      !Number.isSafeInteger(size.height) ||
      size.width < 1 ||
      size.height < 1 ||
      size.width > 1_073_741_824 ||
      size.height > 1_073_741_824
    )
      throw invalidJpegXlInput('intrinsicSize requires positive bounded width and height')
    intrinsicSize = Object.freeze({ width: size.width, height: size.height })
  }
  let toneMapping: ResolvedJpegXlEncodeOptions['toneMapping'] = Object.freeze({
    intensityTarget:
      colorSemantics.transfer.kind === 'pq'
        ? 10000
        : colorSemantics.transfer.kind === 'hlg'
          ? 1000
          : 255,
    minNits: 0,
    relativeToMaxDisplay: false,
    linearBelow: 0,
  })
  if (options.toneMapping !== undefined) {
    const tone = options.toneMapping
    if (
      typeof tone !== 'object' ||
      tone === null ||
      !('intensityTarget' in tone) ||
      !('minNits' in tone) ||
      !('relativeToMaxDisplay' in tone) ||
      !('linearBelow' in tone) ||
      Object.keys(tone).some(
        (key) =>
          !['intensityTarget', 'minNits', 'relativeToMaxDisplay', 'linearBelow'].includes(key),
      ) ||
      typeof tone.intensityTarget !== 'number' ||
      typeof tone.minNits !== 'number' ||
      typeof tone.relativeToMaxDisplay !== 'boolean' ||
      typeof tone.linearBelow !== 'number' ||
      ![tone.intensityTarget, tone.minNits, tone.linearBelow].every(
        (value) => Number.isFinite(value) && value >= 0 && value <= 65504,
      ) ||
      tone.intensityTarget <= 0 ||
      tone.minNits > tone.intensityTarget ||
      (tone.relativeToMaxDisplay && tone.linearBelow > 1)
    )
      throw invalidJpegXlInput('toneMapping is invalid')
    toneMapping = Object.freeze({
      intensityTarget: tone.intensityTarget,
      minNits: tone.minNits,
      relativeToMaxDisplay: tone.relativeToMaxDisplay,
      linearBelow: tone.linearBelow,
    })
  }
  const declaredAlphaDepth = sampleBitDepth('alphaBitDepth', options.alphaBitDepth)
  const highStorage = format.endsWith('16')
  const hasAlpha = format.startsWith('rgba')
  const resolvedColorDepth = declaredColorDepth ?? (highStorage ? 16 : 8)
  if (!highStorage && resolvedColorDepth !== 8) {
    throw invalidInput(
      highStorage
        ? 'JPEG XL 16-bit storage sampleBitDepth must be from 9 to 16'
        : 'JPEG XL 8-bit storage sampleBitDepth must be 8',
    )
  }
  if (!hasAlpha && declaredAlphaDepth !== undefined) {
    throw invalidJpegXlInput('alphaBitDepth requires RGBA input')
  }
  const resolvedAlphaDepth = hasAlpha ? (declaredAlphaDepth ?? resolvedColorDepth) : undefined
  if (resolvedAlphaDepth !== undefined && (highStorage ? false : resolvedAlphaDepth !== 8)) {
    throw invalidJpegXlInput('8-bit RGBA storage alphaBitDepth must be 8')
  }
  const mode = options.mode ?? 'lossless'
  if (width > 1_073_741_824 || height > 1_073_741_824 || width * height > 1_099_511_627_776)
    throw limitExceeded('JPEG XL dimensions exceed codestream Level 10')
  const requiresLevelTen =
    width > 262_144 ||
    height > 262_144 ||
    width * height > 268_435_456 ||
    (mode === 'lossy' && resolvedAlphaDepth !== undefined && resolvedAlphaDepth > 12)
  if (requiresLevelTen && options.codestreamLevel === 5)
    throw invalidJpegXlInput('input requires codestream Level 10')
  const codestreamLevel = options.codestreamLevel === 10 || requiresLevelTen ? 10 : 5
  const container = options.container ?? true
  if (codestreamLevel === 10 && !container)
    throw invalidJpegXlInput('Level 10 requires container output')
  return Object.freeze({
    ...(options.maxWorkingBytes === undefined ? {} : { maxWorkingBytes: options.maxWorkingBytes }),
    ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
    progressive: options.progressive === true,
    mode,
    distance: options.distance ?? 1,
    effort: (options.effort ?? (options.mode === 'lossy' ? 3 : 1)) as JpegXlLosslessEffort,
    container,
    codestreamLevel,
    sampleBitDepth: resolvedColorDepth,
    ...(resolvedAlphaDepth === undefined ? {} : { alphaBitDepth: resolvedAlphaDepth }),
    orientation: (options.orientation ?? 1) as ResolvedJpegXlEncodeOptions['orientation'],
    colorSemantics,
    toneMapping,
    ...(intrinsicSize === undefined ? {} : { intrinsicSize }),
  })
}

const validateDeclaredSamples = (
  pixels: Uint8Array,
  format: 'gray8' | 'gray16' | 'rgb8' | 'rgb16' | 'rgba8' | 'rgba16',
  options: Readonly<ResolvedJpegXlEncodeOptions>,
): void => {
  if (!format.endsWith('16')) return
  const channels = format.startsWith('gray') ? 1 : format.startsWith('rgba') ? 4 : 3
  const colorMaximum = 2 ** options.sampleBitDepth - 1
  const alphaMaximum = 2 ** (options.alphaBitDepth ?? options.sampleBitDepth) - 1
  for (let offset = 0; offset < pixels.length; offset += channels * 2) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample =
        (pixels[offset + channel * 2] ?? 0) * 256 + (pixels[offset + channel * 2 + 1] ?? 0)
      const maximum = channel === 3 ? alphaMaximum : colorMaximum
      if (sample > maximum) {
        throw invalidInput(
          `JPEG XL ${channel === 3 ? 'alpha' : 'color'} sample exceeds its declared bit depth`,
        )
      }
    }
  }
}

/**
 * Give samples the color semantics JPEG XL can write. Samples without signaled primaries use sRGB
 * primaries, as browsers and cjxl assume, with the signaled transfer or else the sRGB curve for
 * integers and linear light for float32. A kept ICC profile describes unconverted samples. Signaled
 * color and 32-bit integer samples keep their own validation, and the encoders still check
 * family, alpha and the profile color space against the pixels.
 */
export const withUntaggedJpegXlColorSemantics = (request: EncodeRequest): EncodeRequest => {
  const semantics = request.colorSemantics
  const format = request.pixelFormat
  const floating = format === 'grayf32' || format === 'rgbf32' || format === 'rgbaf32'
  if (
    !(floating || supportedFormat(format)) ||
    (semantics !== undefined && !isUntaggedJpegXlColorSemantics(semantics))
  )
    return request
  return {
    ...request,
    colorSemantics: {
      ...(semantics ?? {
        family: format.startsWith('gray') ? 'gray' : 'rgb',
        matrix: 'identity',
        range: 'full',
        alpha: format.startsWith('rgba') ? 'straight' : 'none',
      }),
      ...(request.metadata?.icc
        ? {
            primaries: 'source-profile',
            transfer: { kind: 'source-profile' },
            provenance: 'icc',
            icc: { relevance: 'emitted-pixels' },
          }
        : {
            primaries: 'srgb',
            transfer:
              semantics && semantics.transfer.kind !== 'unspecified'
                ? semantics.transfer
                : { kind: floating ? 'linear' : 'srgb' },
            provenance:
              semantics && semantics.provenance !== 'unspecified'
                ? semantics.provenance
                : 'assumed-default',
          }),
    },
  }
}

/**
 * The request with its kept ICC profile replaced by the equal structured JPEG XL color, when the
 * profile is a matrix and curve profile over unconverted samples. A gray profile on gray samples
 * that the decoder expanded to RGB keeps its curve with neutral sRGB primaries.
 */
export const withStructuredIccColor = (request: EncodeRequest): EncodeRequest | undefined => {
  const { icc, ...metadata } = request.metadata ?? {}
  const semantics = request.colorSemantics
  const format = request.pixelFormat
  const family = format.startsWith('gray') ? 'gray' : 'rgb'
  const structured =
    icc &&
    (supportedFormat(format) ||
      format === 'grayf32' ||
      format === 'rgbf32' ||
      format === 'rgbaf32') &&
    (semantics === undefined || semantics.provenance === 'icc')
      ? structuredIccColor(icc)
      : undefined
  if (!structured || (structured.family !== family && structured.family !== 'gray'))
    return undefined
  return {
    ...request,
    metadata,
    colorSemantics: {
      ...structured,
      family,
      matrix: 'identity',
      range: 'full',
      alpha: semantics?.alpha ?? (format.startsWith('rgba') ? 'straight' : 'none'),
      provenance: 'container-signaled',
    },
  }
}

/**
 * Move a kept Exif orientation into the codestream, as libjxl does, and record 1 in Exif. An
 * explicit orientation option is left to the existing check.
 */
export const withCodestreamOrientation = (request: EncodeRequest): EncodeRequest => {
  const exif = request.metadata?.exif
  const orientation = exif ? exifOrientation(exif) : undefined
  const options = request.options ?? {}
  if (
    !exif ||
    orientation === undefined ||
    orientation === 1 ||
    typeof options !== 'object' ||
    options === null ||
    'orientation' in options
  )
    return request
  return {
    ...request,
    options: { ...options, orientation },
    metadata: { ...request.metadata, exif: normalizeExifOrientation(exif) },
  }
}

const validateColorSemantics = (request: EncodeRequest): void => {
  const semantics = request.colorSemantics
  if (!semantics) {
    throw unsupportedOperation(
      'JPEG XL encoding requires explicit structured pixel color semantics',
    )
  }
  if (semantics.transfer.kind === 'source-profile' && !request.metadata?.icc)
    throw unsupportedOperation(
      'JPEG XL source-profile pixels require an explicitly preserved ICC profile; use keepIcc()',
    )
  const grayscale = request.pixelFormat.startsWith('gray')
  const alpha = request.pixelFormat.startsWith('rgba')
  if (
    !acceptsJpegXlColorSemantics(semantics) ||
    semantics.family !== (grayscale ? 'gray' : 'rgb') ||
    (alpha
      ? semantics.alpha !== 'straight' && semantics.alpha !== 'premultiplied'
      : semantics.alpha !== 'none')
  ) {
    throw unsupportedOperation(
      'JPEG XL encoding supports structured gray or RGB pixels with matching alpha semantics',
    )
  }
}

class JpegXlModularEncoder implements ImageEncoder {
  readonly #sink: ImageSink
  readonly #request: EncodeRequest
  readonly #options: Readonly<ResolvedJpegXlEncodeOptions>
  #pixels: Uint8Array | undefined
  readonly #rowBytes: number
  #nextY = 0
  #state: 'open' | 'finishing' | 'finished' | 'aborted' = 'open'
  readonly #memory: JpegXlEncoderMemory
  #finishingActive = false
  #abortReason: unknown
  readonly #groupSearchEvidence: ModularGroupSearchEvidence[] = []

  get groupSearchEvidence(): readonly ModularGroupSearchEvidence[] {
    return Object.freeze([...this.#groupSearchEvidence])
  }

  get managedPeakBytes(): number {
    return this.#memory.peakBytes
  }
  get managedLiveBytes(): number {
    return this.#memory.liveBytes
  }
  get managedLiveAllocations(): number {
    return this.#memory.liveAllocations
  }

  constructor(
    sink: ImageSink,
    request: EncodeRequest,
    options: Readonly<ResolvedJpegXlEncodeOptions>,
  ) {
    this.#sink = sink
    this.#request = request
    this.#options = options
    const channels = request.pixelFormat.startsWith('gray')
      ? 1
      : request.pixelFormat.startsWith('rgba')
        ? 4
        : 3
    const bytesPerSample = request.pixelFormat.endsWith('16') ? 2 : 1
    this.#rowBytes = request.width * channels * bytesPerSample
    const gain = request.metadata?.[encodedGainMap]
    const gainBytes = gain ? gain.header.length + gain.codestream.length + 8 : 0
    const metadataBytes =
      gainBytes +
      (request.metadata?.exif ? request.metadata.exif.byteLength + 12 : 0) +
      (request.metadata?.xmp ? request.metadata.xmp.byteLength + 8 : 0) +
      (request.metadata?.jumbf ? request.metadata.jumbf.byteLength + 8 : 0)
    const outputLimit = options.maxOutputBytes ?? resolveJpegXlLimits().maxCodestreamBytes
    const containerBytes = options.container ? (options.codestreamLevel === 10 ? 49 : 40) : 0
    const codestreamLimit = outputLimit - containerBytes - metadataBytes
    if (codestreamLimit < 1)
      throw limitExceeded('JPEG XL output headers and metadata exceed maxOutputBytes')
    this.#memory = new JpegXlEncoderMemory(
      (options.maxWorkingBytes ??
        request.limits?.maxDecodedBytes ??
        defaultImageLimits.maxDecodedBytes) - gainBytes,
      codestreamLimit,
    )
    this.#pixels = this.#memory.allocate(Uint8Array, this.#rowBytes * request.height)
  }

  async write(block: PixelBlock): Promise<void> {
    if (this.#state !== 'open') throw invalidInput('Cannot write to a closed JPEG XL encoder')
    try {
      throwIfAborted(this.#request.signal)
      if (
        block.x !== 0 ||
        block.y !== this.#nextY ||
        block.width !== this.#request.width ||
        block.height < 1 ||
        block.y + block.height > this.#request.height ||
        block.format !== this.#request.pixelFormat ||
        block.stride < this.#rowBytes ||
        block.data.byteLength < block.stride * (block.height - 1) + this.#rowBytes
      ) {
        throw invalidJpegXlInput('encoder requires ordered, full-width pixel blocks')
      }
      const pixels = this.#pixels
      if (!pixels) throw invalidJpegXlInput('encoder pixel storage is unavailable')
      for (let row = 0; row < block.height; row += 1) {
        const source = row * block.stride
        pixels.set(
          block.data.subarray(source, source + this.#rowBytes),
          (this.#nextY + row) * this.#rowBytes,
        )
      }
      this.#nextY += block.height
    } catch (error) {
      await this.abort(error)
      throw error
    }
  }

  async finish(): Promise<void> {
    if (this.#state !== 'open') throw invalidJpegXlInput('encoder is already closed')
    this.#state = 'finishing'
    this.#finishingActive = true
    let workers: JpegXlTileWorkers
    try {
      if (this.#nextY !== this.#request.height) {
        throw truncatedInput(
          `JPEG XL encoder received ${this.#nextY} of ${this.#request.height} rows`,
        )
      }
      throwIfAborted(this.#request.signal)
      if (!supportedFormat(this.#request.pixelFormat)) {
        throw unsupportedOperation(
          `JPEG XL encoding does not support ${this.#request.pixelFormat} pixels`,
        )
      }
      const pixels = this.#pixels
      if (!pixels) throw invalidJpegXlInput('encoder pixel storage is unavailable')
      validateDeclaredSamples(pixels, this.#request.pixelFormat, this.#options)
      let nextYield = 0
      const checkpoint = async () => {
        this.#checkActive()
        // Keep bounded computation checkpoints without queuing a timer for every step.
        if (performance.now() < nextYield) return
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        this.#checkActive()
        nextYield = performance.now() + 16
      }
      if (this.#request.threads && this.#options.mode === 'lossless' && this.#options.effort === 1)
        workers = await openJpegXlTileWorkers(this.#request, this.#memory)
      const codestream =
        this.#options.mode === 'lossy'
          ? await encodeLossyCodestream(
              pixels,
              this.#request.width,
              this.#request.height,
              this.#request.pixelFormat,
              this.#options,
              this.#memory,
              checkpoint,
              this.#request.limits ?? defaultImageLimits,
              this.#request.threads && this.#options.effort === 1 ? this.#request : undefined,
            )
          : await encodeCodestream(
              pixels,
              this.#request.width,
              this.#request.height,
              this.#request.pixelFormat,
              workers ? { ...this.#options, workers } : this.#options,
              this.#memory,
              checkpoint,
              this.#groupSearchEvidence,
            )
      const prefix = this.#options.container
        ? containerPrefix(codestream.byteLength, this.#options.codestreamLevel, this.#memory)
        : undefined
      const metadataBoxes = encodedJpegXlMetadataBoxes(
        this.#request,
        this.#options.container,
        this.#memory,
      )
      const metadataBytes = jpegXlPartsByteLength(metadataBoxes)
      const outputBytes = codestream.byteLength + (prefix?.length ?? 0) + metadataBytes
      const jpegXlLimits = resolveJpegXlLimits()
      if (outputBytes > (this.#options.maxOutputBytes ?? jpegXlLimits.maxCodestreamBytes)) {
        throw limitExceeded(
          `JPEG XL output requires ${outputBytes} bytes; maxCodestreamBytes is ${jpegXlLimits.maxCodestreamBytes}`,
        )
      }
      this.#pixels = undefined
      this.#memory.release(pixels)
      if (prefix) await this.#sink.write(prefix)
      this.#checkActive()
      await this.#sink.write(codestream.header)
      for (const section of codestream.sections) {
        this.#checkActive()
        if (section.length > 0) await this.#sink.write(section)
      }
      for (const box of metadataBoxes) {
        this.#checkActive()
        await this.#sink.write(box)
      }
      this.#checkActive()
      this.#state = 'finished'
    } catch (error) {
      await this.abort(error)
      throw error
    } finally {
      if (workers) await workers.close()
      this.#pixels = undefined
      this.#memory.close()
      this.#finishingActive = false
    }
  }

  async abort(reason: unknown): Promise<void> {
    if (this.#state === 'aborted' || this.#state === 'finished') return
    this.#state = 'aborted'
    this.#abortReason = reason
    this.#pixels = undefined
    if (!this.#finishingActive) this.#memory.close()
    try {
      await this.#sink.abort(reason)
    } catch {
      // Preserve the failure that caused the encoder to abort.
    }
  }

  #checkActive(): void {
    throwIfAborted(this.#request.signal)
    if (this.#state === 'aborted') throw this.#abortReason
  }
}

/**
 * A kept RGB or GRAY ICC profile that matches the integer samples it describes. Lossless Modular
 * output writes it in the image header, so the samples keep normal prediction and entropy coding.
 */
const keptModularIccProfile = (request: EncodeRequest): Uint8Array | undefined => {
  const profile = request.metadata?.icc
  const semantics = request.colorSemantics
  const format = request.pixelFormat
  // Larger profiles need a Level 10 codestream, which the native writer selects.
  if (
    !profile ||
    !semantics?.icc ||
    !supportedFormat(format) ||
    profile.byteLength < 128 ||
    profile.byteLength > 4_194_304
  )
    return undefined
  const gray = format.startsWith('gray')
  return semantics.transfer.kind === 'source-profile' &&
    semantics.icc.relevance === 'emitted-pixels' &&
    semantics.family === (gray ? 'gray' : 'rgb') &&
    semantics.matrix === 'identity' &&
    semantics.range === 'full' &&
    (format.startsWith('rgba')
      ? semantics.alpha === 'straight' || semantics.alpha === 'premultiplied'
      : semantics.alpha === 'none') &&
    String.fromCharCode(...profile.subarray(16, 20)) === (gray ? 'GRAY' : 'RGB ')
    ? profile
    : undefined
}

/** Whether lossless Modular output can keep this request's ICC profile in its image header. */
export const writesJpegXlIccInModular = (request: EncodeRequest): boolean => {
  const options = request.options
  const lossy =
    typeof options === 'object' && options !== null && 'mode' in options && options.mode === 'lossy'
  return !lossy && keptModularIccProfile(request) !== undefined
}

export const createJpegXlModularEncoder = async (
  sink: ImageSink,
  input: EncodeRequest,
): Promise<ImageEncoder> => {
  if (!supportedFormat(input.pixelFormat)) {
    throw unsupportedOperation(`JPEG XL encoding does not support ${input.pixelFormat} pixels`)
  }
  const iccProfile = keptModularIccProfile(input)
  if (!iccProfile) validateColorSemantics(input)
  else inspectIccProfile(iccProfile)
  // The profile moves into the codestream header; the container holds only the other metadata.
  const { icc: _icc, ...otherMetadata } = input.metadata ?? {}
  const request = iccProfile ? { ...input, metadata: otherMetadata } : input
  const limits = request.limits
  if (limits) validateImageDimensions(request.width, request.height, 1, limits)
  const channels = request.pixelFormat.startsWith('gray')
    ? 1
    : request.pixelFormat.startsWith('rgba')
      ? 4
      : 3
  const bytesPerSample = request.pixelFormat.endsWith('16') ? 2 : 1
  const workingBytes =
    BigInt(request.width) * BigInt(request.height) * BigInt(channels * bytesPerSample)
  if (limits && workingBytes > BigInt(limits.maxDecodedBytes)) {
    throw limitExceeded(
      `JPEG XL encoder pixels require ${workingBytes} bytes; maxDecodedBytes is ${limits.maxDecodedBytes}`,
    )
  }
  const semantics = request.colorSemantics
  if (!semantics) throw unsupportedOperation('JPEG XL encoding requires color semantics')
  const resolved = resolveJpegXlEncodeOptions(
    request.options,
    input.pixelFormat,
    semantics,
    request.width,
    request.height,
  )
  if (iccProfile && resolved.mode !== 'lossless')
    throw unsupportedOperation('JPEG XL Modular output keeps an ICC profile only in lossless mode')
  const options = iccProfile
    ? Object.freeze({
        ...resolved,
        iccCommands: jpegXlIccStreamCommands(iccProfile, resolveJpegXlLimits()),
      })
    : resolved
  if (limits && options.intrinsicSize)
    validateImageDimensions(options.intrinsicSize.width, options.intrinsicSize.height, 1, limits)
  return new JpegXlModularEncoder(sink, request, options)
}

export const encodeForwardModularLzGroup = (
  planes: Readonly<ModularPlanes>,
  originalBits: number,
  memory: JpegXlEncoderMemory | undefined,
  outputLimit: number,
): Readonly<{ bytes: Uint8Array; bitLength: number }> | undefined =>
  withJpegXlMemory(memory, () => {
    const base = buildResidualPlan(planes, 7, memory)
    const tree = learnJpegXlModularTree(
      planes.values,
      planes.widths,
      base.predictors,
      base.residuals,
      memory,
      4096,
    )
    const plans = [base, gradientResidualPlan(base, planes, memory)]
    if (tree) plans.push(learnedResidualPlan(base, tree))
    try {
      const expanded = withJpegXlMemory(memory, () => {
        const tree = learnJpegXlModularTree(
          planes.values,
          planes.widths,
          base.predictors,
          base.residuals,
          memory,
          65536,
          0.25,
        )
        return tree ? learnedResidualPlan(base, tree) : undefined
      })
      if (expanded) plans.push(expanded)
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
    }
    let selected: Readonly<{ bytes: Uint8Array; bitLength: number }> | undefined
    let smallest = originalBits
    const retain = (candidate: Readonly<{ bytes: Uint8Array; bitLength: number }>): void => {
      if (candidate.bitLength < smallest) {
        if (selected) memory?.release(selected.bytes)
        selected = candidate
        smallest = candidate.bitLength
      } else memory?.release(candidate.bytes)
    }
    for (const residuals of plans) {
      for (const config of [
        defaultModularHybridConfiguration,
        { splitExponent: 3, msbInToken: 1, lsbInToken: 0 },
      ]) {
        for (const lz of [false, true]) {
          try {
            retain(
              withJpegXlMemory(memory, () => {
                const plan = buildTokenPlan(residuals, 7, lz ? 'lz77' : 'literal', memory, config)
                const bitLength = { value: 0 }
                const bytes = serializeModularAnsGroup(
                  plan,
                  outputLimit,
                  memory,
                  { useRct: false },
                  config,
                  false,
                  bitLength,
                )
                return { bytes, bitLength: bitLength.value }
              }),
            )
          } catch (error) {
            rethrowJpegXlNonLimitError(error)
          }
        }
      }
      if (!residuals.treeNodes) continue
      try {
        retain(
          withJpegXlMemory(memory, () => {
            const bitLength = { value: 0 }
            const bytes = encodeHistogramHybridGroup(
              residuals,
              outputLimit,
              memory,
              { useRct: false },
              false,
              bitLength,
            )
            return { bytes, bitLength: bitLength.value }
          }),
        )
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
    }
    return selected
  })
