import type { EncodeRequest, ImageEncoder } from '../codec.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { defaultImageLimits } from '../limits.ts'
import { iccColorSpace } from '../metadata.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import {
  chrominanceAcCounts,
  chrominanceAcValues,
  chrominanceDcCounts,
  chrominanceDcValues,
  luminanceAcCounts,
  luminanceAcValues,
  luminanceDcCounts,
  luminanceDcValues,
} from './jpeg-huffman-tables.ts'

const zigZag = Int32Array.of(
  0,
  1,
  8,
  16,
  9,
  2,
  3,
  10,
  17,
  24,
  32,
  25,
  18,
  11,
  4,
  5,
  12,
  19,
  26,
  33,
  40,
  48,
  41,
  34,
  27,
  20,
  13,
  6,
  7,
  14,
  21,
  28,
  35,
  42,
  49,
  56,
  57,
  50,
  43,
  36,
  29,
  22,
  15,
  23,
  30,
  37,
  44,
  51,
  58,
  59,
  52,
  45,
  38,
  31,
  39,
  46,
  53,
  60,
  61,
  54,
  47,
  55,
  62,
  63,
)

// Keep the per-coefficient lookup local. V8 reads a directly exported binding through a module cell.
const coefficientOrder = zigZag

export { coefficientOrder as zigZag }

const luminanceQuantization = Uint8Array.of(
  16,
  11,
  10,
  16,
  24,
  40,
  51,
  61,
  12,
  12,
  14,
  19,
  26,
  58,
  60,
  55,
  14,
  13,
  16,
  24,
  40,
  57,
  69,
  56,
  14,
  17,
  22,
  29,
  51,
  87,
  80,
  62,
  18,
  22,
  37,
  56,
  68,
  109,
  103,
  77,
  24,
  35,
  55,
  64,
  81,
  104,
  113,
  92,
  49,
  64,
  78,
  87,
  103,
  121,
  120,
  101,
  72,
  92,
  95,
  98,
  112,
  100,
  103,
  99,
)
// The standard chroma table uses 99 outside its low-frequency corner.
const chrominanceQuantization = new Uint8Array(64).fill(99)
chrominanceQuantization.set([17, 18, 24, 47])
chrominanceQuantization.set([18, 21, 26, 66], 8)
chrominanceQuantization.set([24, 26, 56], 16)
chrominanceQuantization.set([47, 66], 24)

interface HuffmanCodes {
  readonly values: Uint16Array
  readonly lengths: Uint8Array
}

interface OptimizedHuffmanTable extends HuffmanCodes {
  readonly counts: Uint8Array
  readonly symbols: Uint8Array
}

interface EncoderOptions {
  readonly quality: number
  readonly optimize: boolean
  readonly progressive: boolean
  readonly background: readonly [number, number, number]
  readonly chromaSubsampling: '420' | '422' | '444'
  readonly restartInterval: number
}

const channels = (format: PixelFormat): number => {
  if (format === 'gray8') return 1
  if (format === 'rgb8') return 3
  if (format === 'rgba8') return 4
  throw invalidInput(`JPEG encoding does not support ${format} pixels`)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const options = (value: unknown): EncoderOptions => {
  if (!isRecord(value)) throw invalidInput('JPEG encoder options must be an object')
  const quality = value.quality ?? 80
  if (typeof quality !== 'number' || !Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw invalidInput('JPEG quality must be an integer from 1 to 100')
  }
  const optimize = value.optimize === undefined ? false : value.optimize
  if (typeof optimize !== 'boolean') throw invalidInput('JPEG optimize must be a boolean')
  const progressive = value.progressive ?? false
  if (typeof progressive !== 'boolean') throw invalidInput('JPEG progressive must be a boolean')
  const chromaSubsampling = value.chromaSubsampling ?? (optimize && quality >= 95 ? '444' : '420')
  if (chromaSubsampling !== '420' && chromaSubsampling !== '422' && chromaSubsampling !== '444') {
    throw invalidInput('JPEG chromaSubsampling must be 420, 422, or 444')
  }
  const restartInterval = value.restartInterval ?? 0
  if (
    typeof restartInterval !== 'number' ||
    !Number.isInteger(restartInterval) ||
    restartInterval < 0 ||
    restartInterval > 65_535
  ) {
    throw invalidInput('JPEG restartInterval must be an integer from 0 to 65535')
  }
  const background = value.background
  let rgb = 0xffffff
  if (background !== undefined && background !== 'transparent') {
    if (typeof background !== 'string' || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(background)) {
      throw invalidInput('JPEG background must be transparent, #RRGGBB, or #RRGGBBAA')
    }
    rgb = Number.parseInt(background.slice(1, 7), 16)
  }
  return {
    quality,
    optimize,
    progressive,
    chromaSubsampling,
    restartInterval,
    background: [rgb >>> 16, (rgb >>> 8) & 255, rgb & 255],
  }
}

const setQuantizationTable = (
  table: Uint8Array,
  base: Uint8Array,
  options: EncoderOptions,
  graphics: boolean,
): void => {
  const { quality, optimize, chromaSubsampling } = options
  const scale =
    (optimize ? 1.6 : 1) * (quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2)
  const luma = base === luminanceQuantization
  for (let i = 0; i < 64; i++) {
    let step = base[i] ?? 1
    if (optimize) {
      const x = i % 8
      const y = i >>> 3
      // The shallower ramp preserves fine strokes; the smaller chroma
      // intercept preserves smooth colored fills around the strokes.
      step = graphics
        ? (luma ? 5 : 1) + (luma ? 3 : 2) * (x + y)
        : 5 + (luma ? 2.5 : 3.5) * (x * x + y * y) ** 0.75
      step = Math.min(255, Math.round(step * (!luma && chromaSubsampling === '444' ? 2 : 1)))
    }
    let divisor = Math.max(1, Math.min(255, Math.floor((step * scale + 50) / 100)))
    if (graphics && i === 0) divisor = 2 ** Math.min(3, Math.round(Math.log2(divisor)))
    table[i] = divisor
  }
}

// Look once at the first real MCU strip. A uniform margin contains no
// evidence about the rest of the image. Variable flat runs suggest graphics.
const hasGraphicRuns = (rows: Uint8Array, channels: number, length: number): boolean => {
  let matches = 0
  for (let i = channels; i < length; i++) matches += Number(rows[i] === rows[i - channels])
  const pairs = length - channels
  return matches > pairs * 0.75 && matches < pairs
}

const huffmanCodes = (counts: Uint8Array, symbols: Uint8Array): HuffmanCodes => {
  const values = new Uint16Array(256)
  const lengths = new Uint8Array(256)
  let code = 0
  let valueIndex = 0
  for (let length = 1; length <= 16; length += 1) {
    const count = counts[length - 1] ?? 0
    for (let index = 0; index < count; index += 1) {
      const symbol = symbols[valueIndex]
      if (symbol === undefined) throw new Error('Standard JPEG Huffman table is invalid')
      values[symbol] = code
      lengths[symbol] = length
      code += 1
      valueIndex += 1
    }
    code <<= 1
  }
  return { values, lengths }
}

const optimizedHuffmanTable = (sourceFrequencies: Uint32Array): OptimizedHuffmanTable => {
  // Pop the lightest two roots, choosing the higher symbol first on ties.
  // A parent keeps its first child's tie priority, as in the original tree.
  const weights = new Float64Array(257)
  weights.set(sourceFrequencies)
  const roots = Array.from({ length: 257 }, (_, symbol) => symbol)
  const active = roots.filter((symbol) => (weights[symbol] ?? 0) > 0)
  if (active.length === 0) {
    active.push(0)
    weights[0] = 1
  }
  const symbols = Uint8Array.from(active)
  // The dummy leaf reserves the all-ones code for JPEG marker padding.
  weights[256] = 1
  active.push(256)
  const weight = (symbol: number): number => weights[symbol] ?? 0
  const compare = (a: number, b: number): number => weight(b) - weight(a) || a - b
  active.sort(compare)
  const parents = new Uint16Array(513)
  let nextNode = 257
  while (active.length > 1) {
    const first = active.pop() ?? 0
    const second = active.pop() ?? 0
    parents[roots[first] ?? 0] = nextNode
    parents[roots[second] ?? 0] = nextNode
    roots[first] = nextNode++
    weights[first] = weight(first) + weight(second)
    let insert = active.length
    while (insert > 0 && compare(first, active[insert - 1] ?? 0) < 0) insert -= 1
    active.splice(insert, 0, first)
  }
  // Parents were allocated after their children, so one reverse walk gives
  // every leaf its depth without revisiting a subtree during each merge.
  const codeSizes = new Uint16Array(513)
  for (let node = nextNode - 2; node >= 0; node -= 1) {
    const parent = parents[node] ?? 0
    if (parent) codeSizes[node] = (codeSizes[parent] ?? 0) + 1
  }

  const lengthCounts = new Uint16Array(257)
  for (const size of codeSizes.subarray(0, 257)) {
    if (size > 0) lengthCounts[size] = (lengthCounts[size] ?? 0) + 1
  }
  for (let length = 256; length > 16; length -= 1) {
    while ((lengthCounts[length] ?? 0) > 0) {
      let shorter = length - 2
      while (shorter > 0 && (lengthCounts[shorter] ?? 0) === 0) shorter -= 1
      if (shorter === 0 || (lengthCounts[length] ?? 0) < 2) {
        throw new Error('JPEG Huffman code lengths cannot be limited to 16 bits')
      }
      lengthCounts[length] = (lengthCounts[length] ?? 0) - 2
      lengthCounts[length - 1] = (lengthCounts[length - 1] ?? 0) + 1
      lengthCounts[shorter + 1] = (lengthCounts[shorter + 1] ?? 0) + 2
      lengthCounts[shorter] = (lengthCounts[shorter] ?? 0) - 1
    }
  }

  let longest = 16
  while (longest > 0 && (lengthCounts[longest] ?? 0) === 0) longest -= 1
  if (longest === 0) throw new Error('JPEG Huffman table has no real symbols')
  lengthCounts[longest] = (lengthCounts[longest] ?? 0) - 1

  const counts = new Uint8Array(16)
  let encodedSymbols = 0
  for (let length = 1; length <= 16; length += 1) {
    const count = lengthCounts[length] ?? 0
    if (count > 255) throw new Error('JPEG Huffman code-length count exceeds one byte')
    counts[length - 1] = count
    encodedSymbols += count
  }
  if (encodedSymbols !== symbols.length)
    throw new Error('JPEG Huffman symbol count is inconsistent')

  symbols.sort((a, b) => (codeSizes[a] ?? 0) - (codeSizes[b] ?? 0) || a - b)
  return { counts, symbols, ...huffmanCodes(counts, symbols) }
}

interface BaselineAcCodes extends HuffmanCodes {
  readonly shortCoefficients: Uint32Array
}

const baselineAcCodes = (counts: Uint8Array, symbols: Uint8Array): BaselineAcCodes => {
  const codes = huffmanCodes(counts, symbols)
  const shortCoefficients = new Uint32Array(16 * 64)
  for (let run = 0; run < 16; run += 1) {
    for (let value = -31; value <= 31; value += 1) {
      if (value === 0) continue
      const category = 32 - Math.clz32(Math.abs(value))
      const symbol = (run << 4) | category
      const length = codes.lengths[symbol] ?? 0
      if (length === 0) throw invalidInput('Incomplete baseline JPEG AC table')
      const magnitude = value < 0 ? value + (1 << category) - 1 : value
      const bits = ((codes.values[symbol] ?? 0) << category) | magnitude
      shortCoefficients[(run << 6) + value + 31] = (bits << 5) | (length + category)
    }
  }
  return { ...codes, shortCoefficients }
}

const luminanceDcCodes = huffmanCodes(luminanceDcCounts, luminanceDcValues)
const luminanceAcCodes = baselineAcCodes(luminanceAcCounts, luminanceAcValues)
const chrominanceDcCodes = huffmanCodes(chrominanceDcCounts, chrominanceDcValues)
const chrominanceAcCodes = baselineAcCodes(chrominanceAcCounts, chrominanceAcValues)

// Runs of constant pixels produce a zero DC delta followed by an end-of-block
// symbol. Give both one-bit codes. Keep all baseline symbols, sharing these
// two tables across the three components.
const graphicDcCounts = Uint8Array.of(1, 1, 0, 1, 5, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0)
// Pack the remaining AC symbols into at most 13 bits, leaving the all-ones code unused.
const graphicAcCounts = Uint8Array.of(1, 0, 2, 1, 3, 2, 2, 4, 3, 5, 9, 1, 129, 0, 0, 0)
const graphicAcValues = luminanceAcValues.slice()
graphicAcValues.set([0, 1, 2, 3])
const graphicDcCodes = huffmanCodes(graphicDcCounts, luminanceDcValues)
const graphicAcCodes = baselineAcCodes(graphicAcCounts, graphicAcValues)

class ByteWriter {
  #bytes: Uint8Array
  #length = 0
  #pending = 0
  #pendingBits = 0

  constructor(capacity = 8_192) {
    this.#bytes = new Uint8Array(capacity)
  }

  get length(): number {
    return this.#length
  }

  byte(value: number): void {
    if (this.#length === this.#bytes.byteLength) {
      const expanded = new Uint8Array(this.#bytes.byteLength * 2)
      expanded.set(this.#bytes)
      this.#bytes = expanded
    }
    this.#bytes[this.#length] = value
    this.#length += 1
  }

  word(value: number): void {
    this.byte(value >>> 8)
    this.byte(value)
  }

  bytes(values: Uint8Array): void {
    for (const value of values) this.byte(value)
  }

  copyPrefixTo(target: ByteWriter, length: number): void {
    target.bytes(this.#bytes.subarray(0, length))
  }

  bits(value: number, length: number): void {
    this.#pending = (this.#pending << length) | (value & ((1 << length) - 1))
    this.#pendingBits += length
    while (this.#pendingBits >= 8) {
      const remaining = this.#pendingBits - 8
      const output = (this.#pending >>> remaining) & 0xff
      this.byte(output)
      if (output === 0xff) this.byte(0)
      this.#pendingBits = remaining
      this.#pending &= remaining === 0 ? 0 : (1 << remaining) - 1
    }
  }

  code(table: HuffmanCodes, symbol: number): void {
    const length = table.lengths[symbol] ?? 0
    if (length === 0) throw invalidInput(`JPEG coefficient has no Huffman code: ${symbol}`)
    this.bits(table.values[symbol] ?? 0, length)
  }

  flushBits(): void {
    if (this.#pendingBits === 0) return
    this.bits((1 << (8 - this.#pendingBits)) - 1, 8 - this.#pendingBits)
  }

  restart(index: number): void {
    this.flushBits()
    this.word(0xffd0 + (index & 7))
  }

  take(): Uint8Array {
    const output = this.#bytes.slice(0, this.#length)
    this.#length = 0
    return output
  }
}

const writeTable = (
  writer: ByteWriter,
  selector: number,
  counts: Uint8Array,
  values: Uint8Array,
): void => {
  writer.byte(selector)
  for (const count of counts) writer.byte(count)
  for (const value of values) writer.byte(value)
}

type HuffmanTableDefinition = readonly [selector: number, table: OptimizedHuffmanTable]

const writeHuffmanTables = (
  writer: ByteWriter,
  definitions: readonly HuffmanTableDefinition[],
): void => {
  let length = 2
  for (const [, table] of definitions) length += 17 + table.symbols.byteLength
  writer.word(0xffc4)
  writer.word(length)
  for (const [selector, table] of definitions) {
    writeTable(writer, selector, table.counts, table.symbols)
  }
}

// The baseline Huffman tables are constant. Keeping their writer also keeps
// the hidden class used by V8's optimized entropy loop live between images.
const baselineHuffmanTables = new ByteWriter(416)
writeTable(baselineHuffmanTables, 0, luminanceDcCounts, luminanceDcValues)
writeTable(baselineHuffmanTables, 16, luminanceAcCounts, luminanceAcValues)
writeTable(baselineHuffmanTables, 1, chrominanceDcCounts, chrominanceDcValues)
writeTable(baselineHuffmanTables, 17, chrominanceAcCounts, chrominanceAcValues)

const graphicHuffmanTables = new ByteWriter(208)
writeTable(graphicHuffmanTables, 0, graphicDcCounts, luminanceDcValues)
writeTable(graphicHuffmanTables, 16, graphicAcCounts, graphicAcValues)

// SOI followed by a JFIF 1.01 APP0 segment with unit pixel density.
const writeJpegEntropyTables = (
  writer: ByteWriter,
  grayscale: boolean,
  progressive: boolean,
  restartInterval: number,
  graphics = false,
): void => {
  if (!progressive) {
    const length = grayscale || graphics ? 210 : 418
    writer.word(0xffc4)
    writer.word(length)
    const tables = graphics ? graphicHuffmanTables : baselineHuffmanTables
    tables.copyPrefixTo(writer, length - 2)
  }

  if (restartInterval > 0) {
    writer.word(0xffdd)
    writer.word(4)
    writer.word(restartInterval)
  }
}

const jfifPreamble = Uint8Array.of(
  0xff,
  0xd8,
  0xff,
  0xe0,
  0,
  16,
  0x4a,
  0x46,
  0x49,
  0x46,
  0,
  1,
  1,
  0,
  0,
  1,
  0,
  1,
  0,
  0,
)

const writeJpegPreamble = (
  writer: ByteWriter,
  metadata: EncodeRequest['metadata'],
  grayscale: boolean,
): void => {
  writer.bytes(jfifPreamble)

  if (metadata?.exif) {
    if (metadata.exif.byteLength > 65_527)
      throw invalidInput('Preserved EXIF data exceeds one JPEG APP1 segment')
    writer.word(0xffe1)
    writer.word(metadata.exif.byteLength + 8)
    writer.bytes(Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0))
    writer.bytes(metadata.exif)
  }
  if (metadata?.icc) {
    if (grayscale) throw invalidInput('Preserved ICC profile does not match JPEG grayscale output')
    if (iccColorSpace(metadata.icc) !== 'rgb')
      throw invalidInput('Preserved ICC profile does not match JPEG RGB output pixels')
    const chunkBytes = 65_519
    const count = Math.ceil(metadata.icc.byteLength / chunkBytes)
    if (count > 255) throw invalidInput('Preserved ICC profile needs too many JPEG APP2 segments')
    const signature = Uint8Array.of(
      0x49,
      0x43,
      0x43,
      0x5f,
      0x50,
      0x52,
      0x4f,
      0x46,
      0x49,
      0x4c,
      0x45,
      0,
    )
    for (let index = 0; index < count; index += 1) {
      const chunk = metadata.icc.subarray(
        index * chunkBytes,
        Math.min(metadata.icc.byteLength, (index + 1) * chunkBytes),
      )
      writer.word(0xffe2)
      writer.word(chunk.byteLength + 16)
      writer.bytes(signature)
      writer.byte(index + 1)
      writer.byte(count)
      writer.bytes(chunk)
    }
  }
}

const dctBasis = Float64Array.from({ length: 64 }, (_, index) => {
  const frequency = Math.floor(index / 8)
  const position = index % 8
  const normalization = frequency === 0 ? Math.SQRT1_2 : 1
  return 0.5 * normalization * Math.cos(((2 * position + 1) * frequency * Math.PI) / 16)
})

// The orthonormal eight-point DCT uses cos(k*pi/16)/2 for the AC frequencies.
const dcScale = dctBasis[0] ?? 0
const cos1 = dctBasis[8] ?? 0
const cos2 = dctBasis[16] ?? 0
const cos3 = dctBasis[9] ?? 0
const cos5 = dctBasis[10] ?? 0
const cos6 = dctBasis[17] ?? 0
const cos7 = dctBasis[11] ?? 0

const forwardDctPass = (input: Float64Array, output: Float64Array, offset: number): void => {
  for (let row = 0; row < 8; row += 1) {
    const start = row * 8
    const s0 = input[start] ?? 0
    const s1 = input[start + 1] ?? 0
    const s2 = input[start + 2] ?? 0
    const s3 = input[start + 3] ?? 0
    const s4 = input[start + 4] ?? 0
    const s5 = input[start + 5] ?? 0
    const s6 = input[start + 6] ?? 0
    const s7 = input[start + 7] ?? 0
    const outer = s0 + s7
    const inner = s3 + s4
    const middle1 = s1 + s6
    const middle2 = s2 + s5
    const even0 = outer + inner
    const even1 = middle1 + middle2
    const even2 = outer - inner
    const even3 = middle1 - middle2
    const d0 = s0 - s7
    const d1 = s1 - s6
    const d2 = s2 - s5
    const d3 = s3 - s4

    // Transposed output makes the second pass another set of contiguous rows.
    const index = offset + row
    output[index] = dcScale * (even0 + even1)
    output[index + 8] = cos1 * d0 + cos3 * d1 + cos5 * d2 + cos7 * d3
    output[index + 16] = cos2 * even2 + cos6 * even3
    output[index + 24] = cos3 * d0 - cos7 * d1 - cos1 * d2 - cos5 * d3
    output[index + 32] = dcScale * (even0 - even1)
    output[index + 40] = cos5 * d0 - cos1 * d1 + cos7 * d2 + cos3 * d3
    output[index + 48] = cos6 * even2 - cos2 * even3
    output[index + 56] = cos7 * d0 - cos5 * d1 + cos3 * d2 - cos1 * d3
  }
}

// Each DCT sums eight terms on each axis. With 8-bit samples and basis weights
// at most 0.5, a 1e-15 difference in a symmetric weight contributes less than
// 1e-11 to a coefficient. Allow 1e-8 for both passes and their rounding.
const safeRoundingDistance = 0.5 - 1e-8

const directDctCoefficient = (samples: Float64Array, index: number): number => {
  const horizontal = (index % 8) * 8
  const vertical = index - (index % 8)
  let result = 0
  for (let row = 0; row < 8; row += 1) {
    let horizontalSum = 0
    for (let x = 0; x < 8; x += 1) {
      horizontalSum += (samples[row * 8 + x] ?? 0) * (dctBasis[horizontal + x] ?? 0)
    }
    result += horizontalSum * (dctBasis[vertical + row] ?? 0)
  }
  return result
}

const quantizedCoefficient = (
  samples: Float64Array,
  table: Uint8Array,
  intermediate: Float64Array,
  i: number,
): number => {
  const divisor = table[i] ?? 1
  const coefficient = intermediate[64 + i] ?? 0
  if (Math.abs(coefficient) < divisor * safeRoundingDistance) return 0
  const value = coefficient / divisor
  // An orthonormal 8x8 DCT on centered 8-bit samples has magnitude <= 1024.
  // After this positive offset, truncation rounds to nearest. The direct
  // calculation below handles every near-half tie, including negative ties.
  const rounded = ((value + 2048.5) | 0) - 2048
  // Preserve the direct evaluation order near a rounding boundary.
  return Math.abs(value - rounded) > safeRoundingDistance
    ? Math.round(directDctCoefficient(samples, i) / divisor)
    : rounded
}

const quantize = (
  samples: Float64Array,
  table: Uint8Array,
  intermediate: Float64Array,
  output: Int16Array,
  offset = 0,
): void => {
  forwardDctPass(samples, intermediate, 0)
  forwardDctPass(intermediate, intermediate, 64)
  for (let i = 0; i < 64; i += 1) {
    output[offset + i] = quantizedCoefficient(samples, table, intermediate, i)
  }
}

// The only coefficient of a constant block is eight times its sample.
const setConstantDc = (samples: Float64Array, dct: Float64Array): boolean => {
  const first = samples[0] ?? 0
  for (let i = 1; i < 64; i++) if (samples[i] !== first) return false
  dct[64] = first * 8
  return true
}

const encodeBlock = (
  writer: ByteWriter,
  samples: Float64Array,
  table: Uint8Array,
  intermediate: Float64Array,
  previousDc: number,
  dcCodes: HuffmanCodes,
  acCodes: BaselineAcCodes,
): number => {
  const constant = setConstantDc(samples, intermediate)
  if (!constant) {
    forwardDctPass(samples, intermediate, 0)
    forwardDctPass(intermediate, intermediate, 64)
  }
  const dc = writeDcDifference(
    writer,
    quantizedCoefficient(samples, table, intermediate, 0),
    previousDc,
    dcCodes,
    0,
  )

  if (constant) {
    writer.code(acCodes, 0)
    return dc
  }
  let zeroes = 0
  for (let index = 1; index < 64; index += 1) {
    const coefficient = quantizedCoefficient(samples, table, intermediate, zigZag[index] ?? 0)
    if (coefficient === 0) {
      zeroes += 1
      continue
    }
    while (zeroes >= 16) {
      writer.code(acCodes, 0xf0)
      zeroes -= 16
    }
    if (coefficient >= -31 && coefficient <= 31) {
      // Up to five magnitude bits and a 16-bit prefix fit in one writer call.
      const packed = acCodes.shortCoefficients[(zeroes << 6) + coefficient + 31] ?? 0
      writer.bits(packed >>> 5, packed & 31)
      zeroes = 0
      continue
    }
    const category = coefficientMagnitude(coefficient)
    writer.code(acCodes, (zeroes << 4) | category)
    writeSignedBits(writer, coefficient, category)
    zeroes = 0
  }
  if (zeroes > 0) writer.code(acCodes, 0)
  return dc
}

const hasFlatRuns = (samples: Float64Array): boolean => {
  let matches = 0
  for (let i = 8; i < 64; i++) matches += Number(samples[i] === samples[i - 8])
  for (let row = 0; row < 64; row += 8) {
    for (let i = row + 1; i < row + 8; i++) matches += Number(samples[i] === samples[i - 1])
  }
  return matches >= 24 && matches < 112
}

// One fixed price model keeps baseline and progressive decisions identical,
// including when the baseline encoder has only a partial Huffman sample.
const graphicAcBits = (run: number, size: number): number => {
  const lengths = luminanceAcCodes.lengths
  return (run >>> 4) * (lengths[0xf0] ?? 0) + (lengths[((run & 15) << 4) | size] ?? 0) + size
}

const quantizeGraphicAc = (
  dct: Float64Array,
  table: Uint8Array,
  values: Int16Array,
  offset: number,
): void => {
  // Scan backwards, delaying each decision until the previous nonzero is
  // known. A deletion joins that run to the next retained coefficient.
  values.fill(0, offset + 1, offset + 64)
  let k = 64
  let i = 0
  let value = 0
  let level = 0
  let next = 64
  let nextSize = 0
  for (let previous = 63; previous >= 0; previous--) {
    const index = zigZag[previous] ?? 0
    const coefficient = dct[64 + index] ?? 0
    const divisor = table[index] ?? 1
    if (previous && 2 * Math.abs(coefficient) < divisor) continue
    if (k < 64) {
      const run = k - previous - 1
      let size = coefficientMagnitude(level)
      if ((level & (level - 1)) === 0) {
        let saved = graphicAcBits(run, size)
        if (level > 1) saved -= graphicAcBits(run, size - 1)
        else if (next < 64)
          saved +=
            graphicAcBits(next - k - 1, nextSize) - graphicAcBits(next - previous - 1, nextSize)
        else if (k === 63) saved -= luminanceAcCodes.lengths[0] ?? 0
        if (2 * (Math.abs(value) - level) + 1 < 0.15 * saved) {
          level--
          size--
        }
      }
      if (level) {
        values[offset + i] = value < 0 ? -level : level
        next = k
        nextSize = size
      }
    }
    k = previous
    i = index
    value = coefficient / divisor
    level = Math.round(Math.abs(value))
  }
}

// Near white or black the decoder clips excursions on the flat side of a
// stroke. Extrapolating into that side can represent its edge with fewer ACs.
// Read the original block throughout so traversal order does not affect it.
const extendClippedEdges = (samples: Float64Array, original: Float64Array, limit: number): void => {
  original.set(samples)
  for (let i = 0; i < 64; i++) {
    const center = original[i] ?? 0
    if (center < 125 && center > -126) continue
    let excursion = 0
    for (let axis = 0; axis < 2; axis++) {
      const stride = axis === 0 ? 1 : 8
      const position = axis === 0 ? i & 7 : i >>> 3
      for (let direction = -1; direction <= 1; direction += 2) {
        const end = position + direction * 2
        if (end < 0 || end > 7) continue
        const step = stride * direction
        const near = original[i + step] ?? 0
        if (Math.abs(center - near) > 16) continue
        const far = original[i + 2 * step] ?? 0
        const delta = center - far - 4 * (center - near)
        if (delta * center > 0) excursion = Math.max(excursion, Math.abs(delta))
      }
    }
    samples[i] = center + Math.sign(center) * Math.min(limit, 0.25 * excursion)
  }
}

const quantizeOptimized = (
  samples: Float64Array,
  table: Uint8Array,
  intermediate: Float64Array,
  values: Int16Array,
  offset = 0,
  graphics = false,
  luma = false,
): void => {
  // A constant block has only DC. Keep the existing direct calculation
  // for half-step ties so constant colors quantize identically in every scan.
  if (setConstantDc(samples, intermediate)) {
    values[offset] = quantizedCoefficient(samples, table, intermediate, 0)
    values.fill(0, offset + 1, offset + 64)
    return
  }
  if (!graphics && !hasFlatRuns(samples)) {
    quantize(samples, table, intermediate, values, offset)
    return
  }
  if (graphics && luma && (table[0] ?? 1) > 1) {
    extendClippedEdges(samples, intermediate, Math.min(32, 3 * (table[1] ?? 1)))
  }
  forwardDctPass(samples, intermediate, 0)
  forwardDctPass(intermediate, intermediate, 64)
  // A wider zero interval costs fewer bits on antialiased edges and flat fills.
  if (graphics) quantizeGraphicAc(intermediate, table, values, offset)
  else {
    let low = 128
    let high = -128
    for (const sample of samples) {
      low = Math.min(low, sample)
      high = Math.max(high, sample)
    }
    // On high-contrast edges, rounding down a larger level only saves bits
    // when it changes the magnitude category. Keep fine DC steps untouched.
    const highContrast = (table[0] ?? 1) > 1 && high - low >= 160
    for (let i = 1; i < 64; i += 1) {
      const value = (intermediate[64 + i] ?? 0) / (table[i] ?? 1)
      const magnitude = Math.abs(value)
      const rounded = Math.floor(magnitude + 0.5)
      values[offset + i] =
        Math.sign(value) *
        (highContrast && (rounded & (rounded - 1)) !== 0 ? rounded : Math.floor(magnitude + 0.25))
    }
  }
  values[offset] = quantizedCoefficient(samples, table, intermediate, 0)
}

interface SampledTable {
  readonly counts: Uint32Array
  codes: HuffmanCodes
}

interface SampledComponent {
  readonly dc: SampledTable
  readonly ac: SampledTable
  fastAc: BaselineAcCodes
}

// Collect a bounded prefix in MCU order. Keeping DC differences also preserves
// the predictor resets when the prefix crosses restart markers.
function sampledBaselineScan(
  mcus: number,
  sampleMcus: number,
  yBlocks: number,
  grayscale: boolean,
  restartInterval: number,
  graphics: boolean,
) {
  const blocksPerMcu = yBlocks + (grayscale ? 0 : 2)
  const samplesEntireImage = sampleMcus === mcus
  const probe = 64 * blocksPerMcu * 64
  let prefix = sampleMcus ? new Uint16Array(sampleMcus * blocksPerMcu * 64) : undefined
  let used = 0
  const scratch = new Int16Array(64)
  function component(dc: HuffmanCodes, ac: BaselineAcCodes): SampledComponent {
    return {
      dc: { counts: new Uint32Array(256), codes: dc },
      ac: { counts: new Uint32Array(256), codes: ac },
      fastAc: ac,
    }
  }
  const luminance = component(luminanceDcCodes, luminanceAcCodes)
  const chrominance = component(chrominanceDcCodes, chrominanceAcCodes)
  const components = grayscale ? [luminance] : [luminance, chrominance]

  function trainTable(entry: SampledTable): OptimizedHuffmanTable {
    const { counts: frequencies, codes: standard } = entry
    if (!samplesEntireImage) {
      // Regularize a partial sample with the standard table probabilities.
      let count = 0
      for (const value of frequencies) count += value
      for (let i = 0; i < 256; i += 1) {
        const length = standard.lengths[i] ?? 0
        if (length)
          frequencies[i] = (frequencies[i] ?? 0) * 32 + Math.ceil((count * 8 + 64) / 2 ** length)
      }
    }
    const trained = optimizedHuffmanTable(frequencies)
    entry.codes = trained
    return trained
  }

  function worthTraining(): boolean {
    let standardBits = 0
    let idealBits = 0
    for (const component of components) {
      for (const entry of [component.dc, component.ac]) {
        const { counts, codes } = entry
        let total = 0
        for (const count of counts) total += count
        for (let i = 0; i < counts.length; i += 1) {
          const count = counts[i] ?? 0
          if (!count) continue
          const extra = i & 15
          standardBits += count * ((codes.lengths[i] ?? 0) + extra)
          idealBits += count * (Math.log2(total / count) + extra)
        }
      }
    }
    // Even an ideal prefix code cannot beat the entropy bound. A short
    // nonrepresentative sample tends to overestimate potential savings.
    return idealBits < standardBits * 0.9
  }

  function startScan(writer: ByteWriter, collected: Uint16Array, useStandard: boolean): void {
    if (useStandard) {
      writeJpegEntropyTables(writer, grayscale, false, 0)
    } else {
      const definitions: HuffmanTableDefinition[] = []
      for (const [id, component] of components.entries()) {
        const dc = trainTable(component.dc)
        const ac = trainTable(component.ac)
        if (!samplesEntireImage) component.fastAc = baselineAcCodes(ac.counts, ac.symbols)
        definitions.push([id, dc], [0x10 | id, ac])
      }
      writeHuffmanTables(writer, definitions)
    }
    writeScanHeader(writer, grayscale ? grayscaleScanComponents : colorScanComponents, 0, 63, 0, 0)
    const interval = restartInterval * blocksPerMcu
    let restart = 0
    for (let offset = 0; offset < collected.length; offset += 64) {
      const block = offset / 64
      if (interval && block && block % interval === 0) {
        writer.restart(restart++)
      }
      const component = block % blocksPerMcu < yBlocks ? luminance : chrominance
      const dc = ((collected[offset] ?? 0) << 16) >> 16
      writeDcDifference(writer, dc, 0, component.dc.codes, 0)
      let spectral = 1
      let token = offset + 1
      while (spectral < 64) {
        const packed = collected[token++] ?? 0
        const run = packed >>> 12
        const value = (packed << 20) >> 20
        const size = coefficientMagnitude(value)
        writer.code(component.ac.codes, (run << 4) | size)
        if (size) writeSignedBits(writer, value, size)
        else if (run === 0) break
        spectral += run + 1
      }
    }
  }

  function writeBlock(
    writer: ByteWriter,
    values: Int16Array,
    offset: number,
    component: SampledComponent,
  ): void {
    writeDcDifference(writer, values[offset] ?? 0, 0, component.dc.codes, 0)
    encodeProgressiveAcFirst(writer, values, offset, component.ac.codes, 0)
  }

  const encode: typeof encodeBlock = (
    writer,
    samples,
    table,
    intermediate,
    previousDc,
    dcCodes,
  ) => {
    const component = dcCodes === luminanceDcCodes ? luminance : chrominance
    if (!prefix && !graphics && !hasFlatRuns(samples)) {
      return encodeBlock(
        writer,
        samples,
        table,
        intermediate,
        previousDc,
        component.dc.codes,
        component.fastAc,
      )
    }
    const values = scratch
    quantizeOptimized(samples, table, intermediate, values, 0, graphics, component === luminance)
    const dc = values[0] ?? 0
    values[0] = dc - previousDc
    if (!prefix) {
      writeBlock(writer, values, 0, component)
      return dc
    }
    prefix[used] = dc - previousDc
    const dcCounts = component.dc.counts
    const size = coefficientMagnitude(dc - previousDc)
    dcCounts[size] = (dcCounts[size] ?? 0) + 1
    // Each token covers at least one coefficient, so the MCU prefix still
    // fits its original bound even for dense blocks. Store runs once for replay.
    let token = used + 1
    let zeroes = 0
    const counts = component.ac.counts
    for (let i = 1; i < 64; i += 1) {
      const value = values[zigZag[i] ?? 0] ?? 0
      if (value === 0) {
        zeroes += 1
        continue
      }
      while (zeroes >= 16) {
        prefix[token++] = 0xf000
        counts[0xf0] = (counts[0xf0] ?? 0) + 1
        zeroes -= 16
      }
      prefix[token++] = (zeroes << 12) | (value & 0xfff)
      const symbol = (zeroes << 4) | coefficientMagnitude(value)
      counts[symbol] = (counts[symbol] ?? 0) + 1
      zeroes = 0
    }
    if (zeroes) {
      prefix[token] = 0
      counts[0] = (counts[0] ?? 0) + 1
    }
    used += 64
    const useStandard =
      !samplesEntireImage && used === probe && used < prefix.length && !worthTraining()
    if (useStandard || used === prefix.length) {
      startScan(writer, prefix.subarray(0, used), useStandard)
      prefix = undefined
    }
    return dc
  }

  return {
    encode,
    get sampling() {
      return prefix !== undefined
    },
  }
}

interface ProgressivePlane {
  readonly coefficients: Int16Array
  readonly blocksPerLine: number
  readonly blocksPerColumn: number
  readonly storageBlocksPerLine: number
}

interface ScanComponent {
  readonly id: number
  readonly table: 0 | 1
}

const luminanceScanComponent = Object.freeze({ id: 1, table: 0 } as const)
const blueDifferenceScanComponent = Object.freeze({ id: 2, table: 1 } as const)
const redDifferenceScanComponent = Object.freeze({ id: 3, table: 1 } as const)
const grayscaleScanComponents = Object.freeze([luminanceScanComponent])
const colorScanComponents = Object.freeze([
  luminanceScanComponent,
  blueDifferenceScanComponent,
  redDifferenceScanComponent,
])

const graphicScanComponents: readonly ScanComponent[] = [
  luminanceScanComponent,
  { id: 2, table: 0 },
  { id: 3, table: 0 },
]

const writeScanHeader = (
  writer: ByteWriter,
  components: readonly ScanComponent[],
  spectralStart: number,
  spectralEnd: number,
  successiveHigh: number,
  successiveLow: number,
): void => {
  writer.word(0xffda)
  writer.word(6 + components.length * 2)
  writer.byte(components.length)
  for (const component of components) {
    writer.byte(component.id)
    writer.byte((component.table << 4) | component.table)
  }
  writer.byte(spectralStart)
  writer.byte(spectralEnd)
  writer.byte((successiveHigh << 4) | successiveLow)
}

const coefficientMagnitude = (value: number): number => 32 - Math.clz32(Math.abs(value))

const writeSignedBits = (writer: ByteWriter, value: number, length: number): void => {
  writer.bits(value < 0 ? value + (1 << length) - 1 : value, length)
}

const writeDcDifference = (
  writer: ByteWriter,
  coefficient: number,
  previousDc: number,
  codes: HuffmanCodes,
  successiveLow: number,
): number => {
  const dc = coefficient >> successiveLow
  const difference = dc - previousDc
  const category = coefficientMagnitude(difference)
  writer.code(codes, category)
  if (category > 0) writeSignedBits(writer, difference, category)
  return dc
}

const encodeProgressiveAcFirst = (
  writer: ByteWriter,
  coefficients: Int16Array,
  offset: number,
  codes: HuffmanCodes,
  successiveLow: number,
): void => {
  const divisor = 2 ** successiveLow
  let zeroes = 0
  for (let spectral = 1; spectral < 64; spectral += 1) {
    const coefficient = Math.trunc((coefficients[offset + (zigZag[spectral] ?? 0)] ?? 0) / divisor)
    if (coefficient === 0) {
      zeroes += 1
      continue
    }
    while (zeroes >= 16) {
      writer.code(codes, 0xf0)
      zeroes -= 16
    }
    const category = coefficientMagnitude(coefficient)
    writer.code(codes, (zeroes << 4) | category)
    writeSignedBits(writer, coefficient, category)
    zeroes = 0
  }
  if (zeroes > 0) writer.code(codes, 0)
}

// Refinement emits each new sign (or ZRL/EOB symbol) before the correction
// bits of the older coefficients in that same run.
const encodeProgressiveAcRefinement = (
  writer: ByteWriter,
  coefficients: Int16Array,
  offset: number,
  codes: HuffmanCodes,
): void => {
  const coefficient = (k: number): number => coefficients[offset + (zigZag[k] ?? 0)] ?? 0
  let lastNew = 63
  while (lastNew > 0 && Math.abs(coefficient(lastNew)) !== 1) lastNew--
  let start = 1
  let zeroes = 0
  for (let k = 1; k <= 64; k++) {
    if (k > lastNew) {
      if (lastNew === 63) return
      writer.code(codes, 0)
      k = 64
    } else {
      const value = coefficient(k)
      if (Math.abs(value) > 1) continue
      if (value === 0) {
        if (++zeroes < 16) continue
        writer.code(codes, 0xf0)
      } else {
        writer.code(codes, (zeroes << 4) | 1)
        writer.bits(Number(value > 0), 1)
      }
    }
    for (; start < k; start++) {
      const level = Math.abs(coefficient(start))
      if (level > 1) writer.bits(level & 1, 1)
    }
    start = k + 1
    zeroes = 0
  }
}

const progressiveAcTable = (
  plane: ProgressivePlane,
  refinement: boolean,
  successiveLow: number,
): OptimizedHuffmanTable => {
  const frequencies = new Uint32Array(256)
  for (let blockY = 0; blockY < plane.blocksPerColumn; blockY += 1) {
    for (let blockX = 0; blockX < plane.blocksPerLine; blockX += 1) {
      const offset = (blockY * plane.storageBlocksPerLine + blockX) * 64
      let zeroes = 0
      let lastNonzero = 0
      for (let k = 1; k < 64; k++) {
        const level = Math.abs(plane.coefficients[offset + (zigZag[k] ?? 0)] ?? 0) >> successiveLow
        // Existing refinement coefficients emit one raw bit and no symbol.
        if (refinement && level > 1) continue
        if (level === 0) {
          zeroes++
          continue
        }
        while (zeroes >= 16) {
          frequencies[0xf0] = (frequencies[0xf0] ?? 0) + 1
          zeroes -= 16
        }
        const symbol = (zeroes << 4) | coefficientMagnitude(level)
        frequencies[symbol] = (frequencies[symbol] ?? 0) + 1
        zeroes = 0
        lastNonzero = k
      }
      if (lastNonzero < 63) frequencies[0] = (frequencies[0] ?? 0) + 1
    }
  }
  return optimizedHuffmanTable(frequencies)
}

interface SamplingGeometry {
  readonly fillChroma: typeof fillChroma420
  readonly luminanceHorizontal: 1 | 2
  readonly luminanceVertical: 1 | 2
  readonly mcuWidth: 8 | 16
  readonly rowHeight: 8 | 16
}

const samplingGeometry = (chromaSubsampling: '420' | '422' | '444'): SamplingGeometry => {
  const horizontal = chromaSubsampling === '444' ? 1 : 2
  const vertical = chromaSubsampling === '420' ? 2 : 1
  return {
    luminanceHorizontal: horizontal,
    luminanceVertical: vertical,
    mcuWidth: horizontal === 1 ? 8 : 16,
    rowHeight: vertical === 1 ? 8 : 16,
    fillChroma: vertical === 2 ? fillChroma420 : horizontal === 2 ? fillChroma422 : fillChroma444,
  }
}

// JPEG component order is Y, Cb, Cr. A color frame always has both chroma planes.
type ProgressivePlanes =
  | readonly [luminance: ProgressivePlane]
  | readonly [
      luminance: ProgressivePlane,
      blueDifference: ProgressivePlane,
      redDifference: ProgressivePlane,
    ]

const planeCoefficientCount = (blocksPerLine: number, blocksPerColumn: number): bigint =>
  BigInt(blocksPerLine) * BigInt(blocksPerColumn) * 64n

const createProgressivePlane = (
  blocksPerLine: number,
  blocksPerColumn: number,
  storageBlocksPerLine = blocksPerLine,
  storageBlocksPerColumn = blocksPerColumn,
): ProgressivePlane => ({
  blocksPerLine,
  blocksPerColumn,
  storageBlocksPerLine,
  coefficients: new Int16Array(
    Number(planeCoefficientCount(storageBlocksPerLine, storageBlocksPerColumn)),
  ),
})

const createProgressivePlanes = (
  width: number,
  height: number,
  sampling: SamplingGeometry,
  grayscale: boolean,
  maximumCoefficientBytes: number,
): ProgressivePlanes => {
  const mcusPerLine = Math.ceil(width / sampling.mcuWidth)
  const mcusPerColumn = Math.ceil(height / sampling.rowHeight)
  const luminanceBlocksPerLine = mcusPerLine * sampling.luminanceHorizontal
  const luminanceBlocksPerColumn = mcusPerColumn * sampling.luminanceVertical
  const luminanceCoefficients = planeCoefficientCount(
    luminanceBlocksPerLine,
    luminanceBlocksPerColumn,
  )
  const chrominanceCoefficients = grayscale
    ? 0n
    : planeCoefficientCount(mcusPerLine, mcusPerColumn) * 2n
  const coefficientBytes = (luminanceCoefficients + chrominanceCoefficients) * 2n
  if (coefficientBytes > BigInt(maximumCoefficientBytes)) {
    throw limitExceeded(
      `Progressive JPEG coefficient storage is ${coefficientBytes} bytes; maxDecodedBytes is ${maximumCoefficientBytes}`,
    )
  }
  const imageBlocksPerLine = Math.ceil(width / 8)
  const imageBlocksPerColumn = Math.ceil(height / 8)
  const luminance = createProgressivePlane(
    imageBlocksPerLine,
    imageBlocksPerColumn,
    luminanceBlocksPerLine,
    luminanceBlocksPerColumn,
  )
  if (grayscale) return [luminance]
  return [
    luminance,
    createProgressivePlane(mcusPerLine, mcusPerColumn),
    createProgressivePlane(mcusPerLine, mcusPerColumn),
  ]
}

const fillLuminance8 = (
  rows: Uint8Array,
  width: number,
  originX: number,
  originY: number,
  output: Float64Array,
): void => {
  const lastX = width - 1
  for (let y = 0; y < 8; y += 1) {
    let source = (originY + y) * width * 3 + Math.min(originX, lastX) * 3
    const rowEnd = (originY + y) * width * 3 + lastX * 3
    let target = y * 8
    for (let x = 0; x < 8; x += 1) {
      const red = rows[source] ?? 0
      const green = rows[source + 1] ?? 0
      const blue = rows[source + 2] ?? 0
      output[target] = 0.299 * red + 0.587 * green + 0.114 * blue - 128
      source = source < rowEnd ? source + 3 : rowEnd
      target += 1
    }
  }
}

const fillGray8 = (
  rows: Uint8Array,
  width: number,
  originX: number,
  output: Float64Array,
): void => {
  const lastX = width - 1
  for (let y = 0; y < 8; y += 1) {
    let source = y * width + Math.min(originX, lastX)
    const rowEnd = y * width + lastX
    let target = y * 8
    for (let x = 0; x < 8; x += 1) {
      output[target] = (rows[source] ?? 0) - 128
      source = source < rowEnd ? source + 1 : rowEnd
      target += 1
    }
  }
}

const fillChroma444 = (
  rows: Uint8Array,
  width: number,
  originX: number,
  blueDifference: Float64Array,
  redDifference: Float64Array,
): void => {
  const lastX = width - 1
  for (let y = 0; y < 8; y += 1) {
    let source = y * width * 3 + originX * 3
    const rowEnd = y * width * 3 + lastX * 3
    let target = y * 8
    for (let x = 0; x < 8; x += 1) {
      const red = rows[source] ?? 0
      const green = rows[source + 1] ?? 0
      const blue = rows[source + 2] ?? 0
      blueDifference[target] = -0.168736 * red - 0.331264 * green + 0.5 * blue
      redDifference[target] = 0.5 * red - 0.418688 * green - 0.081312 * blue
      source = source < rowEnd ? source + 3 : rowEnd
      target += 1
    }
  }
}

const fillChroma422 = (
  rows: Uint8Array,
  width: number,
  originX: number,
  blueDifference: Float64Array,
  redDifference: Float64Array,
): void => {
  const lastX = width - 1
  for (let y = 0; y < 8; y += 1) {
    const rowStart = y * width * 3
    let target = y * 8
    for (let x = 0; x < 8; x += 1) {
      const firstX = Math.min(originX + x * 2, lastX)
      const secondX = Math.min(firstX + 1, lastX)
      const first = rowStart + firstX * 3
      const second = rowStart + secondX * 3
      const red = (rows[first] ?? 0) + (rows[second] ?? 0)
      const green = (rows[first + 1] ?? 0) + (rows[second + 1] ?? 0)
      const blue = (rows[first + 2] ?? 0) + (rows[second + 2] ?? 0)
      blueDifference[target] = -0.084368 * red - 0.165632 * green + 0.25 * blue
      redDifference[target] = 0.25 * red - 0.209344 * green - 0.040656 * blue
      target += 1
    }
  }
}

const fillChroma420 = (
  rows: Uint8Array,
  width: number,
  originX: number,
  blueDifference: Float64Array,
  redDifference: Float64Array,
): void => {
  const lastX = width - 1
  for (let y = 0; y < 8; y += 1) {
    const firstRow = y * 2 * width * 3
    const secondRow = firstRow + width * 3
    let target = y * 8
    for (let x = 0; x < 8; x += 1) {
      const firstX = Math.min(originX + x * 2, lastX)
      const secondX = Math.min(firstX + 1, lastX)
      const first = firstX * 3
      const second = secondX * 3
      const red =
        (rows[firstRow + first] ?? 0) +
        (rows[firstRow + second] ?? 0) +
        (rows[secondRow + first] ?? 0) +
        (rows[secondRow + second] ?? 0)
      const green =
        (rows[firstRow + first + 1] ?? 0) +
        (rows[firstRow + second + 1] ?? 0) +
        (rows[secondRow + first + 1] ?? 0) +
        (rows[secondRow + second + 1] ?? 0)
      const blue =
        (rows[firstRow + first + 2] ?? 0) +
        (rows[firstRow + second + 2] ?? 0) +
        (rows[secondRow + first + 2] ?? 0) +
        (rows[secondRow + second + 2] ?? 0)
      blueDifference[target] = -0.042184 * red - 0.082816 * green + 0.125 * blue
      redDifference[target] = 0.125 * red - 0.104672 * green - 0.020328 * blue
      target += 1
    }
  }
}

// In graphics and solid margins many runs share one color and alpha.
const flattenGraphicRow = (
  pixels: DataView,
  rows: Uint8Array,
  targetOffset: number,
  background: readonly [number, number, number],
): void => {
  const [red, green, blue] = background
  const target = new DataView(
    rows.buffer,
    rows.byteOffset + targetOffset,
    (pixels.byteLength / 4) * 3,
  )
  const last = pixels.byteLength - 16
  for (let input = 0, output = 0; input < pixels.byteLength; input += 4, output += 3) {
    const pixel = pixels.getUint32(input, true)
    const alpha = pixel >>> 24
    const inverse = 255 - alpha
    // Round each composite exactly as in flattenRgbaRow.
    const r = (((pixel & 255) * alpha + red * inverse + 127) / 255) | 0
    const g = ((((pixel >>> 8) & 255) * alpha + green * inverse + 127) / 255) | 0
    const b = ((((pixel >>> 16) & 255) * alpha + blue * inverse + 127) / 255) | 0
    if (
      input <= last &&
      pixel === pixels.getUint32(input + 4, true) &&
      pixel === pixels.getUint32(input + 8, true) &&
      pixel === pixels.getUint32(input + 12, true)
    ) {
      // Store RGB RGB RGB RGB as three big-endian words.
      target.setUint32(output, (r << 24) | (g << 16) | (b << 8) | r)
      target.setUint32(output + 4, (g << 24) | (b << 16) | (r << 8) | g)
      target.setUint32(output + 8, (b << 24) | (r << 16) | (g << 8) | b)
      input += 12
      output += 9
    } else {
      target.setUint16(output, (r << 8) | g)
      target.setUint8(output + 2, b)
    }
  }
}

// Keep the pixel loop optimized even after the encoder that warmed it up is collected.
const flattenRgbaRow = (
  pixels: DataView,
  rows: Uint8Array,
  targetOffset: number,
  background: readonly [number, number, number],
): void => {
  const [red, green, blue] = background
  for (let input = 0, output = targetOffset; input < pixels.byteLength; input += 4, output += 3) {
    const pixel = pixels.getUint32(input, true)
    const alpha = pixel >>> 24
    const inverse = 255 - alpha
    // An integer numerator divided by 255 rounds up from remainder 128.
    rows[output] = (((pixel & 255) * alpha + red * inverse + 127) / 255) | 0
    rows[output + 1] = ((((pixel >>> 8) & 255) * alpha + green * inverse + 127) / 255) | 0
    rows[output + 2] = ((((pixel >>> 16) & 255) * alpha + blue * inverse + 127) / 255) | 0
  }
}

// A 16-row RGB strip is an integral number of 12-byte groups. Verify
// the first four pixels, then compare words to the preceding group.
const uniformRgb = (rows: Uint8Array): boolean => {
  for (let i = 3; i < 12; i++) if (rows[i] !== rows[i - 3]) return false
  const words = new Uint32Array(rows.buffer)
  for (let i = 3; i < words.length; i++) if (words[i] !== words[i - 3]) return false
  return true
}

// Sample the last two rows of the first nonuniform strip. A solid border,
// sparse transitions and sharp edges distinguish logos from photos and gradients.
const graphicStrip = (rows: Uint8Array, width: number): boolean => {
  const stride = width * 3
  for (let start = rows.length - stride * 2; start < rows.length; start += stride) {
    const end = start + stride
    if (
      rows[start] !== rows[0] ||
      rows[start + 1] !== rows[1] ||
      rows[start + 2] !== rows[2] ||
      rows[end - 3] !== rows[0] ||
      rows[end - 2] !== rows[1] ||
      rows[end - 1] !== rows[2]
    )
      return false
    let changes = 0
    let edge = false
    for (let i = start + 3; i < end; i += 3) {
      if (rows[i] === rows[i - 3] && rows[i + 1] === rows[i - 2] && rows[i + 2] === rows[i - 1])
        continue
      if (i < start + 24 || i > end - 24 || ++changes > width / 12) return false
      if (
        Math.abs((rows[i] ?? 0) - (rows[i - 3] ?? 0)) >= 64 ||
        Math.abs((rows[i + 1] ?? 0) - (rows[i - 2] ?? 0)) >= 64 ||
        Math.abs((rows[i + 2] ?? 0) - (rows[i - 1] ?? 0)) >= 64
      )
        edge = true
    }
    if (!edge) return false
  }
  return true
}

class JpegEncoder implements ImageEncoder {
  readonly #sink: ImageSink
  readonly #width: number
  readonly #height: number
  readonly #format: PixelFormat
  readonly #metadata: EncodeRequest['metadata']
  readonly #maximumCoefficientBytes: number
  readonly #sourceChannels: number
  readonly #grayscale: boolean
  #sampled: ReturnType<typeof sampledBaselineScan> | undefined
  #encodeBlock: typeof encodeBlock = encodeBlock
  readonly #progressive: boolean
  readonly #options: EncoderOptions
  readonly #sampling: SamplingGeometry
  readonly #restartInterval: number
  readonly #luminanceTable = new Uint8Array(64)
  readonly #chrominanceTable = new Uint8Array(64)
  readonly #rows: Uint8Array
  readonly #writer = new ByteWriter()
  readonly #luminanceSamples = new Float64Array(64)
  readonly #blueDifferenceSamples = new Float64Array(64)
  readonly #redDifferenceSamples = new Float64Array(64)
  readonly #intermediate = new Float64Array(128)
  #progressivePlanes: ProgressivePlanes | undefined
  #probeGraphics = false
  #graphicCodes = false
  #plainRows: Uint8Array | undefined
  #receivedRows = 0
  #bufferedRows = 0
  #previousY = 0
  #previousCb = 0
  #previousCr = 0
  #mcu = 0
  #restart = 0
  #finished = false

  constructor(
    sink: ImageSink,
    width: number,
    height: number,
    format: PixelFormat,
    encoderOptions: EncoderOptions,
    metadata: EncodeRequest['metadata'],
    maximumCoefficientBytes: number,
  ) {
    this.#sink = sink
    this.#width = width
    this.#height = height
    this.#format = format
    this.#metadata = metadata
    this.#sourceChannels = channels(format)
    this.#grayscale = format === 'gray8'
    this.#progressive = encoderOptions.progressive
    this.#options = encoderOptions
    this.#sampling = samplingGeometry(this.#grayscale ? '444' : encoderOptions.chromaSubsampling)
    this.#maximumCoefficientBytes = maximumCoefficientBytes
    this.#restartInterval = encoderOptions.restartInterval
    this.#rows = new Uint8Array(width * this.#sampling.rowHeight * (this.#grayscale ? 1 : 3))
    this.#progressivePlanes = this.#progressive
      ? createProgressivePlanes(
          width,
          height,
          this.#sampling,
          this.#grayscale,
          maximumCoefficientBytes,
        )
      : undefined
  }

  #writeFrame(writer: ByteWriter, graphics: boolean): void {
    if (this.#options.optimize && !this.#progressive) {
      const mcus =
        Math.ceil(this.#width / this.#sampling.mcuWidth) *
        Math.ceil(this.#height / this.#sampling.rowHeight)
      const yBlocks = this.#sampling.luminanceHorizontal * this.#sampling.luminanceVertical
      const bytesPerMcu = (yBlocks + (this.#grayscale ? 0 : 2)) * 128
      const sampleMcus = Math.min(
        mcus,
        Math.floor(Math.min(1024 * 1024, this.#maximumCoefficientBytes) / bytesPerMcu),
      )
      this.#sampled = sampledBaselineScan(
        mcus,
        sampleMcus,
        yBlocks,
        this.#grayscale,
        this.#restartInterval,
        graphics,
      )
      this.#encodeBlock = this.#sampled.encode
    }
    if (this.#progressivePlanes) {
      this.#encodeBlock = this.#captureBlocks(
        this.#progressivePlanes,
        this.#options.optimize ? quantizeOptimized : quantize,
        graphics,
      )
    }
    const sampledTables = this.#sampled?.sampling === true
    writer.word(0xffdb)
    writer.word(this.#grayscale ? 67 : 132)
    for (const [id, table] of [this.#luminanceTable, this.#chrominanceTable].entries()) {
      if (id && this.#grayscale) break
      setQuantizationTable(
        table,
        id === 0 ? luminanceQuantization : chrominanceQuantization,
        this.#options,
        graphics,
      )
      writer.byte(id)
      for (const index of zigZag) writer.byte(table[index] ?? 0)
    }

    writer.word(this.#progressive ? 0xffc2 : 0xffc0)
    writer.word(this.#grayscale ? 11 : 17)
    writer.byte(8)
    writer.word(this.#height)
    writer.word(this.#width)
    writer.byte(this.#grayscale ? 1 : 3)
    const components = this.#grayscale ? grayscaleScanComponents : colorScanComponents
    for (const { id, table } of components) {
      writer.byte(id)
      writer.byte(
        id === 1
          ? (this.#sampling.luminanceHorizontal << 4) | this.#sampling.luminanceVertical
          : 0x11,
      )
      writer.byte(table)
    }

    writeJpegEntropyTables(
      writer,
      this.#grayscale,
      this.#progressive || sampledTables,
      this.#restartInterval,
      this.#graphicCodes,
    )
    if (!this.#progressive && !sampledTables)
      writeScanHeader(writer, this.#graphicCodes ? graphicScanComponents : components, 0, 63, 0, 0)
  }

  async start(): Promise<void> {
    const writer = new ByteWriter()
    writeJpegPreamble(writer, this.#metadata, this.#grayscale)
    this.#probeGraphics =
      !this.#options.optimize &&
      !this.#progressive &&
      !this.#grayscale &&
      this.#options.chromaSubsampling === '420' &&
      this.#width >= 64 &&
      this.#height >= 16
    if (!this.#options.optimize && !this.#probeGraphics) this.#writeFrame(writer, false)
    await this.#sink.write(writer.take())
  }

  async write(block: PixelBlock): Promise<void> {
    if (this.#finished) throw new Error('Cannot write to a finished JPEG encoder')
    if (
      block.x !== 0 ||
      block.y !== this.#receivedRows ||
      block.width !== this.#width ||
      block.height < 1 ||
      block.y + block.height > this.#height ||
      block.format !== this.#format
    ) {
      throw invalidInput('JPEG encoder requires ordered, full-width pixel blocks')
    }
    const sourceRowBytes = this.#width * this.#sourceChannels
    if (
      block.stride < sourceRowBytes ||
      block.data.byteLength < block.stride * (block.height - 1) + sourceRowBytes
    ) {
      throw invalidInput('JPEG encoder pixel block data is truncated')
    }

    for (let row = 0; row < block.height; row += 1) {
      this.#appendRow(block.data, row * block.stride)
      this.#receivedRows += 1
      if (this.#bufferedRows === this.#sampling.rowHeight) await this.#encodeRows()
    }
  }

  #appendRow(source: Uint8Array, sourceOffset: number): void {
    const targetOffset = this.#bufferedRows * this.#width * (this.#grayscale ? 1 : 3)
    if (this.#format === 'gray8' || this.#format === 'rgb8') {
      const rowBytes = this.#width * this.#sourceChannels
      this.#rows.set(source.subarray(sourceOffset, sourceOffset + rowBytes), targetOffset)
    } else {
      const pixels = new DataView(source.buffer, source.byteOffset + sourceOffset, this.#width * 4)
      if (this.#graphicCodes || this.#plainRows)
        flattenGraphicRow(pixels, this.#rows, targetOffset, this.#options.background)
      else flattenRgbaRow(pixels, this.#rows, targetOffset, this.#options.background)
    }
    this.#bufferedRows += 1
  }

  #captureBlocks(
    planes: ProgressivePlanes,
    quantizeBlock: typeof quantizeOptimized,
    graphics: boolean,
  ): typeof encodeBlock {
    const { luminanceHorizontal: h, luminanceVertical: v, mcuWidth } = this.#sampling
    const columns = Math.ceil(this.#width / mcuWidth)
    let subBlock = 0
    return (_writer, samples, table, intermediate) => {
      let plane = planes[0]
      let block = this.#mcu
      if (samples === this.#luminanceSamples) {
        const x = (block % columns) * h + (subBlock % h)
        const y = Math.floor(block / columns) * v + Math.floor(subBlock / h)
        block = y * plane.storageBlocksPerLine + x
        subBlock = (subBlock + 1) % (h * v)
      } else {
        const chroma = samples === this.#blueDifferenceSamples ? planes[1] : planes[2]
        if (!chroma)
          throw invalidInput('Progressive JPEG chrominance coefficient storage is missing')
        plane = chroma
      }
      // The 32-level luma extension only runs at DC steps above one.
      // Its quantized coefficients also fit in a signed 16-bit plane.
      quantizeBlock(
        samples,
        table,
        intermediate,
        plane.coefficients,
        block * 64,
        graphics,
        plane === planes[0],
      )
      return 0
    }
  }

  async #selectTables(): Promise<void> {
    // Postpone the choice over a solid top margin, at most seven MCU rows.
    // A one-pixel-wide strip reproduces its color via JPEG edge extension.
    const previous = this.#plainRows
    const sameColor =
      !previous ||
      (previous[0] === this.#rows[0] &&
        previous[1] === this.#rows[1] &&
        previous[2] === this.#rows[2])
    if (
      uniformRgb(this.#rows) &&
      sameColor &&
      this.#receivedRows < this.#height &&
      this.#receivedRows < 128
    ) {
      this.#plainRows ??= this.#rows.slice(0, 3 * this.#sampling.rowHeight)
      this.#bufferedRows = 0
      return
    }

    this.#probeGraphics = false
    this.#graphicCodes = sameColor && graphicStrip(this.#rows, this.#width)
    this.#writeFrame(this.#writer, false)
    await this.#sink.write(this.#writer.take())
    if (previous) {
      for (let y = 16; y < this.#receivedRows; y += 16) await this.#encodeRows(previous, 1)
      this.#plainRows = undefined
    }
    await this.#encodeRows()
  }

  async #encodeRows(rows = this.#rows, width = this.#width): Promise<void> {
    if (this.#probeGraphics) return this.#selectTables()
    if (this.#mcu === 0 && this.#options.optimize) {
      const channels = this.#grayscale ? 1 : 3
      const bytes = Math.min(this.#receivedRows, this.#sampling.rowHeight) * this.#width * channels
      this.#writeFrame(this.#writer, hasGraphicRuns(this.#rows, channels, bytes))
    }

    this.#bufferedRows = 0
    const yDc = this.#graphicCodes ? graphicDcCodes : luminanceDcCodes
    const yAc = this.#graphicCodes ? graphicAcCodes : luminanceAcCodes
    const cDc = this.#graphicCodes ? graphicDcCodes : chrominanceDcCodes
    const cAc = this.#graphicCodes ? graphicAcCodes : chrominanceAcCodes
    const encode = this.#encodeBlock
    const restartInterval = this.#progressive ? 0 : this.#restartInterval
    const mcus = Math.ceil(this.#width / this.#sampling.mcuWidth)
    const { fillChroma } = this.#sampling
    for (let mcuX = 0; mcuX < mcus; mcuX += 1) {
      if (restartInterval > 0 && this.#mcu > 0 && this.#mcu % restartInterval === 0) {
        if (!this.#sampled?.sampling) {
          this.#writer.restart(this.#restart)
        }
        this.#restart += 1
        this.#previousY = 0
        this.#previousCb = 0
        this.#previousCr = 0
      }
      if (this.#grayscale) {
        fillGray8(rows, width, mcuX * 8, this.#luminanceSamples)
        this.#previousY = encode(
          this.#writer,
          this.#luminanceSamples,
          this.#luminanceTable,
          this.#intermediate,
          this.#previousY,
          yDc,
          yAc,
        )
        this.#mcu += 1
        continue
      }
      for (let blockY = 0; blockY < this.#sampling.luminanceVertical; blockY += 1) {
        for (let blockX = 0; blockX < this.#sampling.luminanceHorizontal; blockX += 1) {
          fillLuminance8(
            rows,
            width,
            mcuX * this.#sampling.mcuWidth + blockX * 8,
            blockY * 8,
            this.#luminanceSamples,
          )
          this.#previousY = encode(
            this.#writer,
            this.#luminanceSamples,
            this.#luminanceTable,
            this.#intermediate,
            this.#previousY,
            yDc,
            yAc,
          )
        }
      }

      const originX = mcuX * this.#sampling.mcuWidth
      fillChroma(rows, width, originX, this.#blueDifferenceSamples, this.#redDifferenceSamples)
      this.#previousCb = encode(
        this.#writer,
        this.#blueDifferenceSamples,
        this.#chrominanceTable,
        this.#intermediate,
        this.#previousCb,
        cDc,
        cAc,
      )
      this.#previousCr = encode(
        this.#writer,
        this.#redDifferenceSamples,
        this.#chrominanceTable,
        this.#intermediate,
        this.#previousCr,
        cDc,
        cAc,
      )
      this.#mcu += 1
    }
    if (this.#progressive) return
    const output = this.#writer.take()
    if (output.byteLength > 0) await this.#sink.write(output)
  }

  async #writePending(force = false): Promise<void> {
    if (!force && this.#writer.length < 65_536) return
    const output = this.#writer.take()
    if (output.byteLength > 0) await this.#sink.write(output)
  }

  async #writeProgressiveDcScan(planes: ProgressivePlanes, refinement: boolean): Promise<void> {
    const columns = Math.ceil(this.#width / this.#sampling.mcuWidth)
    const rows = Math.ceil(this.#height / this.#sampling.rowHeight)
    const frequencies = [new Uint32Array(256), new Uint32Array(256)] as const
    const codes: [HuffmanCodes, HuffmanCodes] = [luminanceDcCodes, chrominanceDcCodes]
    const component = (
      plane: ProgressivePlane,
      horizontal: number,
      vertical: number,
      table: 0 | 1,
    ) => ({
      plane,
      horizontal,
      vertical,
      table,
      previous: 0,
    })
    const components = [
      component(planes[0], this.#sampling.luminanceHorizontal, this.#sampling.luminanceVertical, 0),
    ]
    if (planes.length === 3) {
      components.push(component(planes[1], 1, 1, 1), component(planes[2], 1, 1, 1))
    }
    // The first DC scan counts symbols and then writes exactly the same MCU
    // sequence. The refinement scan only emits the remaining bit.
    for (let pass = refinement ? 1 : 0; pass <= 1; pass++) {
      const writing = pass === 1
      if (writing) {
        if (!refinement) {
          const definitions: HuffmanTableDefinition[] = []
          for (const id of [0, 1] as const) {
            if (id === 1 && this.#grayscale) break
            const table = optimizedHuffmanTable(frequencies[id])
            codes[id] = table
            definitions.push([id, table])
          }
          writeHuffmanTables(this.#writer, definitions)
        }
        writeScanHeader(
          this.#writer,
          this.#grayscale ? grayscaleScanComponents : colorScanComponents,
          0,
          0,
          refinement ? 1 : 0,
          refinement ? 0 : 1,
        )
        await this.#writePending(true)
      }
      for (const c of components) c.previous = 0
      let restart = 0
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const mcu = y * columns + x
          if (this.#restartInterval && mcu && mcu % this.#restartInterval === 0) {
            for (const c of components) c.previous = 0
            if (writing) {
              this.#writer.restart(restart++)
              await this.#writePending()
            }
          }
          for (const c of components) {
            const stride = c.plane.storageBlocksPerLine
            for (let by = 0; by < c.vertical; by++) {
              const row = (y * c.vertical + by) * stride + x * c.horizontal
              for (let bx = 0; bx < c.horizontal; bx++) {
                const value = c.plane.coefficients[(row + bx) * 64] ?? 0
                if (refinement) this.#writer.bits(value & 1, 1)
                else if (writing)
                  c.previous = writeDcDifference(this.#writer, value, c.previous, codes[c.table], 1)
                else {
                  const dc = value >> 1
                  const size = coefficientMagnitude(dc - c.previous)
                  const counts = frequencies[c.table]
                  counts[size] = (counts[size] ?? 0) + 1
                  c.previous = dc
                }
              }
            }
          }
          if (writing) await this.#writePending()
        }
      }
    }
    this.#writer.flushBits()
    await this.#writePending(true)
  }

  async #writeProgressiveAcScan(
    plane: ProgressivePlane,
    component: ScanComponent,
    refinement: boolean,
  ): Promise<void> {
    const successiveLow = refinement ? 0 : component.id === 1 ? 1 : 0
    const codes = progressiveAcTable(plane, refinement, successiveLow)
    writeHuffmanTables(this.#writer, [[0x10 | component.table, codes]])
    writeScanHeader(this.#writer, [component], 1, 63, refinement ? 1 : 0, successiveLow)
    await this.#writePending(true)
    let block = 0
    let restart = 0
    for (let blockY = 0; blockY < plane.blocksPerColumn; blockY += 1) {
      for (let blockX = 0; blockX < plane.blocksPerLine; blockX += 1) {
        if (this.#restartInterval > 0 && block > 0 && block % this.#restartInterval === 0) {
          this.#writer.restart(restart++)
          await this.#writePending()
        }
        const offset = (blockY * plane.storageBlocksPerLine + blockX) * 64
        if (refinement) {
          encodeProgressiveAcRefinement(this.#writer, plane.coefficients, offset, codes)
        } else {
          encodeProgressiveAcFirst(this.#writer, plane.coefficients, offset, codes, successiveLow)
        }
        block += 1
        await this.#writePending()
      }
    }
    this.#writer.flushBits()
    await this.#writePending(true)
  }

  async #writeProgressiveScans(planes: ProgressivePlanes): Promise<void> {
    await this.#writeProgressiveDcScan(planes, false)
    await this.#writeProgressiveDcScan(planes, true)
    await this.#writeProgressiveAcScan(planes[0], luminanceScanComponent, false)
    if (planes.length === 3) {
      await this.#writeProgressiveAcScan(planes[1], blueDifferenceScanComponent, false)
      await this.#writeProgressiveAcScan(planes[2], redDifferenceScanComponent, false)
    }
    await this.#writeProgressiveAcScan(planes[0], luminanceScanComponent, true)
  }

  async finish(): Promise<void> {
    if (this.#finished) throw new Error('JPEG encoder is already finished')
    this.#finished = true
    if (this.#receivedRows !== this.#height) {
      throw invalidInput(`JPEG encoder received ${this.#receivedRows} of ${this.#height} rows`)
    }
    if (this.#bufferedRows > 0) {
      const rowBytes = this.#width * (this.#grayscale ? 1 : 3)
      const lastOffset = (this.#bufferedRows - 1) * rowBytes
      while (this.#bufferedRows < this.#sampling.rowHeight) {
        this.#rows.copyWithin(this.#bufferedRows * rowBytes, lastOffset, lastOffset + rowBytes)
        this.#bufferedRows += 1
      }
      await this.#encodeRows()
    }
    this.#encodeBlock = encodeBlock
    const progressivePlanes = this.#progressivePlanes
    if (progressivePlanes) {
      try {
        await this.#writeProgressiveScans(progressivePlanes)
      } finally {
        this.#progressivePlanes = undefined
      }
      await this.#sink.write(Uint8Array.of(0xff, 0xd9))
      return
    }
    this.#writer.flushBits()
    const remaining = this.#writer.take()
    if (remaining.byteLength > 0) await this.#sink.write(remaining)
    await this.#sink.write(Uint8Array.of(0xff, 0xd9))
  }

  async abort(): Promise<void> {
    this.#encodeBlock = encodeBlock
    this.#sampled = undefined
    this.#finished = true
    this.#progressivePlanes = undefined
  }
}

export const createBaselineJpegEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
): Promise<ImageEncoder> => {
  if (
    !Number.isSafeInteger(request.width) ||
    !Number.isSafeInteger(request.height) ||
    request.width < 1 ||
    request.height < 1 ||
    request.width > 65_535 ||
    request.height > 65_535
  ) {
    throw invalidInput(`Invalid JPEG output dimensions: ${request.width}x${request.height}`)
  }
  const encoderOptions = options(request.options)
  const encoder = new JpegEncoder(
    sink,
    request.width,
    request.height,
    request.pixelFormat,
    encoderOptions,
    request.metadata,
    request.limits?.maxDecodedBytes ?? defaultImageLimits.maxDecodedBytes,
  )
  await encoder.start()
  return encoder
}

export const encodeJpegIdentityComponents = (
  width: number,
  height: number,
  channels: number,
  pixels: Uint8Array,
  abbreviated = false,
): { readonly tables: Uint8Array; readonly stream: Uint8Array } => {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    !Number.isSafeInteger(channels) ||
    width < 1 ||
    height < 1 ||
    channels < 1 ||
    channels > 4 ||
    pixels.byteLength < width * height * channels
  ) {
    throw invalidInput('JPEG identity component image is invalid')
  }
  const quantization = new Uint8Array(64).fill(1)
  const writer = new ByteWriter()
  const samples = new Float64Array(64)
  const intermediate = new Float64Array(128)
  const predictors = new Int32Array(channels)
  for (let originY = 0; originY < height; originY += 8) {
    for (let originX = 0; originX < width; originX += 8) {
      for (let channel = 0; channel < channels; channel += 1) {
        for (let localY = 0; localY < 8; localY += 1) {
          const y = Math.min(originY + localY, height - 1)
          for (let localX = 0; localX < 8; localX += 1) {
            const x = Math.min(originX + localX, width - 1)
            samples[localY * 8 + localX] = (pixels[(y * width + x) * channels + channel] ?? 0) - 128
          }
        }
        predictors[channel] = encodeBlock(
          writer,
          samples,
          quantization,
          intermediate,
          predictors[channel] ?? 0,
          luminanceDcCodes,
          luminanceAcCodes,
        )
      }
    }
  }
  writer.flushBits()
  const entropy = writer.take()
  const tablesWriter = new ByteWriter()
  tablesWriter.byte(0xff)
  tablesWriter.byte(0xd8)
  tablesWriter.byte(0xff)
  tablesWriter.byte(0xdb)
  tablesWriter.word(67)
  tablesWriter.byte(0)
  tablesWriter.bytes(quantization)
  tablesWriter.byte(0xff)
  tablesWriter.byte(0xd9)
  const stream = new ByteWriter()
  stream.byte(0xff)
  stream.byte(0xd8)
  if (!abbreviated) {
    stream.byte(0xff)
    stream.byte(0xdb)
    stream.word(67)
    stream.byte(0)
    stream.bytes(quantization)
  }
  const frame = new Uint8Array(6 + channels * 3)
  frame[0] = 8
  frame[1] = height >>> 8
  frame[2] = height & 0xff
  frame[3] = width >>> 8
  frame[4] = width & 0xff
  frame[5] = channels
  for (let channel = 0; channel < channels; channel += 1) {
    frame[6 + channel * 3] = channel
    frame[7 + channel * 3] = 0x11
    frame[8 + channel * 3] = 0
  }
  stream.byte(0xff)
  stream.byte(0xc0)
  stream.word(frame.byteLength + 2)
  stream.bytes(frame)
  stream.byte(0xff)
  stream.byte(0xc4)
  stream.word(3 + luminanceDcCounts.byteLength + luminanceDcValues.byteLength)
  writeTable(stream, 0, luminanceDcCounts, luminanceDcValues)
  stream.byte(0xff)
  stream.byte(0xc4)
  stream.word(3 + luminanceAcCounts.byteLength + luminanceAcValues.byteLength)
  writeTable(stream, 16, luminanceAcCounts, luminanceAcValues)
  const scan = new Uint8Array(1 + channels * 2 + 3)
  scan[0] = channels
  for (let channel = 0; channel < channels; channel += 1) {
    scan[1 + channel * 2] = channel
    scan[2 + channel * 2] = 0
  }
  scan[scan.byteLength - 3] = 0
  scan[scan.byteLength - 2] = 63
  scan[scan.byteLength - 1] = 0
  stream.byte(0xff)
  stream.byte(0xda)
  stream.word(scan.byteLength + 2)
  stream.bytes(scan)
  stream.bytes(entropy)
  stream.byte(0xff)
  stream.byte(0xd9)
  return { tables: tablesWriter.take(), stream: stream.take() }
}

// The lossless writer obtains these references once, when it is loaded. Keep
// the bindings used by the pixel encoder local to its MCU and entropy loops.
export type { ByteWriter }
export const jpegCoefficientWriter = () => ({
  Writer: ByteWriter,
  codes: [
    { dc: luminanceDcCodes, ac: luminanceAcCodes },
    { dc: chrominanceDcCodes, ac: chrominanceAcCodes },
  ] as const,
  writeJpegPreamble,
  writeJpegEntropyTables,
  writeScanHeader,
})
