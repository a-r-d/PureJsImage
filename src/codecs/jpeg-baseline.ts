import {
  type DecodeScalePlan,
  type JpegFrameCheck,
  type plannedDecodeScale,
  subsampling,
} from '../decode-scale.ts'
import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../errors.ts'
import type { PixelBlock } from '../pixel.ts'
import { type ImageSource, SourceReader } from '../source.ts'
import { ascii } from './helpers.ts'
import {
  applyRgbIcc,
  type CmykIccTransform,
  type JpegIccTransform,
  ownRgbIccTransform,
  parseGrayIccAsRgbTransform,
  parseJpegIccTransform,
  writeCmykIcc,
} from './icc.ts'
import { byte, readUint16, segmentEnd } from './jpeg-codestream.ts'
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
import {
  indexJpegEntropy,
  JpegEntropyReader,
  JpegUnexpectedRestart,
  JpegUnexpectedScanBoundary,
} from './jpeg-source.ts'

const missingComponentStorage = () => invalidInput('JPEG component storage is missing')
const coefficientOverflow = () =>
  invalidInput('Progressive JPEG coefficient exceeds 16-bit storage')
const missingAcTable = () => invalidInput('Progressive JPEG AC table is missing')
const missingColorComponents = () => invalidInput('JPEG color components are missing')
const unknownScanComponent = () => invalidInput('JPEG scan references an unknown component')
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

const createIdctBasis = (size: number): Float64Array =>
  Float64Array.from({ length: size * size }, (_, index) => {
    const frequency = Math.floor(index / size)
    const position = index % size
    const normalization = frequency === 0 ? Math.SQRT1_2 : 1
    return 0.5 * normalization * Math.cos(((2 * position + 1) * frequency * Math.PI) / (2 * size))
  })

const idctBasis = createIdctBasis(8)
const idctBasis4 = createIdctBasis(4)
const idctBasis2 = createIdctBasis(2)
const idct4b00 = idctBasis4[0] ?? 0
const idct4b01 = idctBasis4[1] ?? 0
const idct4b02 = idctBasis4[2] ?? 0
const idct4b03 = idctBasis4[3] ?? 0
const idct4b10 = idctBasis4[4] ?? 0
const idct4b11 = idctBasis4[5] ?? 0
const idct4b12 = idctBasis4[6] ?? 0
const idct4b13 = idctBasis4[7] ?? 0
const idct4b20 = idctBasis4[8] ?? 0
const idct4b21 = idctBasis4[9] ?? 0
const idct4b22 = idctBasis4[10] ?? 0
const idct4b23 = idctBasis4[11] ?? 0
const idct4b30 = idctBasis4[12] ?? 0
const idct4b31 = idctBasis4[13] ?? 0
const idct4b32 = idctBasis4[14] ?? 0
const idct4b33 = idctBasis4[15] ?? 0

type JpegScaleDenominator = 1 | 2 | 4 | 8
type JpegCoefficients = Int16Array | Int32Array

type InverseDct = (
  coefficients: JpegCoefficients,
  quantization: Int32Array,
  workspace: Float64Array,
  activeRowIndices: Uint8Array,
  scaled: Float64Array | undefined,
  output: Uint8Array,
  outputStride: number,
  blockX: number,
  blockY: number,
  coefficientOffset?: number,
  coefficientStride?: number,
) => void

interface HuffmanTable {
  readonly counts: Uint8Array
  readonly symbols: Uint8Array
  readonly firstCodes: Int32Array
  readonly firstSymbols: Int32Array
  readonly fastLengths: Uint8Array
  readonly fastSymbols: Uint8Array
  readonly packedAc: Int32Array
}

interface FrameComponent {
  readonly id: number
  readonly horizontalSampling: number
  readonly verticalSampling: number
  readonly quantization: Int32Array
  readonly dcTable: HuffmanTable
  readonly acTable: HuffmanTable
}

interface RenderComponent {
  readonly horizontalSampling: number
  readonly verticalSampling: number
}

export type JpegColorTransform = 'cmyk' | 'components' | 'gray' | 'rgb' | 'ycbcr' | 'ycck'

interface RenderJpeg {
  readonly components: readonly RenderComponent[]
  readonly colorTransform: JpegColorTransform
  readonly iccTransform?: JpegIccTransform
  readonly maximumHorizontalSampling: number
  readonly maximumVerticalSampling: number
  readonly mcusPerLine: number
}

interface RenderPlan {
  readonly componentX: readonly Int32Array[]
  readonly componentRightX: readonly Int32Array[]
  readonly componentWidths: Int32Array
  readonly componentXWeights: readonly Uint16Array[]
  readonly haloRows: number
}

export interface BaselineJpeg {
  readonly data?: Uint8Array
  readonly memoryReader?: (tolerant: boolean) => EntropyReader
  readonly source?: ImageSource
  readonly width: number
  readonly height: number
  readonly components: readonly FrameComponent[]
  readonly colorTransform: JpegColorTransform
  readonly iccTransform?: JpegIccTransform
  readonly maximumHorizontalSampling: number
  readonly maximumVerticalSampling: number
  readonly mcusPerLine: number
  readonly mcusPerColumn: number
  readonly restartInterval: number
  readonly scanOffset: number
}

export interface JpegRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface JpegDecodeMetrics {
  totalMcus: number
  entropyStartMcu: number
  entropyMcusDecoded: number
  blocksReconstructed: number
}

interface ParsedComponent {
  readonly id: number
  readonly horizontalSampling: number
  readonly verticalSampling: number
  readonly quantizationId: number
  dcTableId?: number
  acTableId?: number
}

interface ParsedFrame {
  readonly width: number
  readonly height: number
  readonly components: readonly ParsedComponent[]
}

const isArithmeticFrameMarker = (marker: number): boolean =>
  marker === 0xc9 ||
  marker === 0xca ||
  marker === 0xcb ||
  marker === 0xcd ||
  marker === 0xce ||
  marker === 0xcf

const isAvi1Segment = (data: Uint8Array, start: number, end: number): boolean =>
  end - start >= 4 &&
  byte(data, start) === 0x41 &&
  byte(data, start + 1) === 0x56 &&
  byte(data, start + 2) === 0x49 &&
  byte(data, start + 3) === 0x31

const emptyAcPrefixes = new Int32Array(0)

// One prefix can contain both the AC symbol and its signed magnitude.
const packedAcPrefixes = (lengths: Uint8Array, symbols: Uint8Array): Int32Array => {
  const packed = new Int32Array(256)
  for (let prefix = 0; prefix < 256; prefix++) {
    const bits = lengths[prefix] ?? 0
    const symbol = symbols[prefix] ?? 0
    const size = symbol & 15
    if (bits === 0) continue
    // A nonempty JPEG amplitude is never zero. Use zero to signal that
    // only the Huffman code fits and leave the magnitude bits for the caller.
    if (bits + size > 8) {
      packed[prefix] = (symbol << 4) | bits
      continue
    }
    const raw = (prefix >> (8 - bits - size)) & ((1 << size) - 1)
    const value = size === 0 || raw >= 1 << (size - 1) ? raw : raw + 1 - (1 << size)
    // Low four bits count consumed bits, followed by the symbol and signed amplitude.
    packed[prefix] = (value << 12) | (symbol << 4) | (bits + size)
  }
  return packed
}

const huffmanTable = (counts: Uint8Array, symbols: Uint8Array, ac = false): HuffmanTable => {
  const firstCodes = new Int32Array(16)
  const firstSymbols = new Int32Array(16)
  const fastLengths = new Uint8Array(256)
  const fastSymbols = new Uint8Array(256)
  let code = 0
  let symbol = 0
  for (let index = 0; index < 16; index += 1) {
    const count = byte(counts, index)
    const length = index + 1
    firstCodes[index] = code
    firstSymbols[index] = symbol
    if (code + count > 1 << (index + 1)) throw invalidInput('JPEG Huffman table is oversubscribed')
    if (length <= 8) {
      const suffixCount = 1 << (8 - length)
      for (let symbolOffset = 0; symbolOffset < count; symbolOffset += 1) {
        const prefix = (code + symbolOffset) * suffixCount
        const value = byte(symbols, symbol + symbolOffset)
        for (let suffix = 0; suffix < suffixCount; suffix += 1) {
          const entry = prefix + suffix
          fastLengths[entry] = length
          fastSymbols[entry] = value
        }
      }
    }
    code = (code + count) << 1
    symbol += count
  }
  return {
    counts,
    symbols,
    firstCodes,
    firstSymbols,
    fastLengths,
    fastSymbols,
    packedAc: ac ? packedAcPrefixes(fastLengths, fastSymbols) : emptyAcPrefixes,
  }
}
const installMjpegHuffmanTables = (
  dcTables: Map<number, HuffmanTable>,
  acTables: Map<number, HuffmanTable>,
): void => {
  if (!dcTables.has(0)) dcTables.set(0, huffmanTable(luminanceDcCounts, luminanceDcValues))
  if (!acTables.has(0)) acTables.set(0, huffmanTable(luminanceAcCounts, luminanceAcValues, true))
  if (!dcTables.has(1)) dcTables.set(1, huffmanTable(chrominanceDcCounts, chrominanceDcValues))
  if (!acTables.has(1))
    acTables.set(1, huffmanTable(chrominanceAcCounts, chrominanceAcValues, true))
}

const parseQuantizationTables = (
  data: Uint8Array,
  start: number,
  end: number,
  tables: Map<number, Int32Array>,
): void => {
  let offset = start
  while (offset < end) {
    const specification = byte(data, offset)
    offset += 1
    const precision = specification >>> 4
    const table = new Int32Array(64)
    if (precision !== 0 && precision !== 1)
      throw invalidInput('JPEG quantization table precision is invalid')
    const sampleBytes = precision + 1
    if (offset + 64 * sampleBytes > end)
      throw truncatedInput('JPEG quantization table is truncated')
    for (let index = 0; index < 64; index += 1) {
      const target = byte(zigZag, index)
      table[target] = precision === 0 ? byte(data, offset) : readUint16(data, offset)
      offset += sampleBytes
    }
    tables.set(specification & 15, table)
  }
}

// The source may reuse its buffer on the next read, and slice() can return a view.
const copySegment = (data: Uint8Array, start: number, end: number) =>
  Uint8Array.from(data.subarray(start, end))

const parseHuffmanTables = (
  data: Uint8Array,
  start: number,
  end: number,
  dcTables: Map<number, HuffmanTable>,
  acTables: Map<number, HuffmanTable>,
): void => {
  let offset = start
  while (offset < end) {
    const specification = byte(data, offset)
    offset += 1
    if (offset + 16 > end) throw truncatedInput('JPEG Huffman table counts are truncated')
    const counts = copySegment(data, offset, offset + 16)
    offset += 16
    let symbolCount = 0
    for (const count of counts) symbolCount += count
    if (symbolCount < 1 || offset + symbolCount > end)
      throw truncatedInput('JPEG Huffman table symbols are truncated')
    const table = huffmanTable(
      counts,
      copySegment(data, offset, offset + symbolCount),
      specification >>> 4 === 1,
    )
    offset += symbolCount
    const tableClass = specification >>> 4
    if (tableClass === 0) dcTables.set(specification & 15, table)
    else if (tableClass === 1) acTables.set(specification & 15, table)
    else throw invalidInput('JPEG Huffman table class is invalid')
  }
}

const parseFrame = (data: Uint8Array, start: number, end: number): ParsedFrame => {
  if (end - start < 6) throw truncatedInput('JPEG frame header is truncated')
  const precision = byte(data, start)
  if (precision === 12) throw unsupportedOperation('12-bit JPEG samples are unsupported')
  if (precision !== 8) throw invalidInput('JPEG precision must be 8 or 12 bits')
  const height = readUint16(data, start + 1)
  const width = readUint16(data, start + 3)
  const componentCount = byte(data, start + 5)
  if (
    (componentCount !== 1 && componentCount !== 3 && componentCount !== 4) ||
    start + 6 + componentCount * 3 !== end
  ) {
    throw invalidInput('JPEG must contain one, three, or four components')
  }
  const components: ParsedComponent[] = []
  let blocksPerMcu = 0
  for (let index = 0; index < componentCount; index += 1) {
    const offset = start + 6 + index * 3
    const sampling = byte(data, offset + 1)
    const horizontalSampling = sampling >>> 4
    const verticalSampling = sampling & 15
    if (
      horizontalSampling < 1 ||
      horizontalSampling > 4 ||
      verticalSampling < 1 ||
      verticalSampling > 4
    ) {
      throw invalidInput('JPEG component sampling factor is invalid')
    }
    blocksPerMcu += horizontalSampling * verticalSampling
    components.push({
      id: byte(data, offset),
      horizontalSampling,
      verticalSampling,
      quantizationId: byte(data, offset + 2),
    })
  }
  if (blocksPerMcu > 10) throw invalidInput('JPEG sampling factors exceed ten blocks per MCU')
  return { width, height, components }
}

const parseAdobeTransform = (data: Uint8Array, start: number, end: number): number | undefined => {
  if (
    end - start < 12 ||
    byte(data, start) !== 0x41 ||
    byte(data, start + 1) !== 0x64 ||
    byte(data, start + 2) !== 0x6f ||
    byte(data, start + 3) !== 0x62 ||
    byte(data, start + 4) !== 0x65 ||
    byte(data, start + 5) !== 0
  ) {
    return undefined
  }
  return byte(data, start + 11)
}

const colorTransform = (
  frame: ParsedFrame,
  adobeTransform: number | undefined,
  nativeComponents = false,
): JpegColorTransform => {
  if (frame.components.length === 1) return 'gray'
  if (frame.components.length === 3) {
    if (adobeTransform === 0) return 'rgb'
    if (adobeTransform === undefined) {
      const [red, green, blue] = frame.components
      if (red?.id === 0x52 && green?.id === 0x47 && blue?.id === 0x42) return 'rgb'
      return 'ycbcr'
    }
    if (adobeTransform === 1) return 'ycbcr'
    throw invalidInput(`Adobe transform ${adobeTransform} is invalid for a three-component JPEG`)
  }
  if (nativeComponents) return 'components'
  if (adobeTransform === 0) return 'cmyk'
  if (adobeTransform === 2) return 'ycck'
  if (adobeTransform === undefined) {
    throw invalidInput('Four-component JPEG requires an Adobe color-transform marker')
  }
  throw invalidInput(`Adobe transform ${adobeTransform} is invalid for a four-component JPEG`)
}

export interface JpegIccChunk {
  readonly sequence: number
  readonly count: number
  readonly data: Uint8Array
}

export const parseJpegIccChunk = (
  data: Uint8Array,
  start: number,
  end: number,
  budgeted = false,
): JpegIccChunk | undefined => {
  const name = 'ICC_PROFILE\0'
  if (end - start < 14) return undefined
  for (let index = 0; index < name.length; index += 1) {
    if (byte(data, start + index) !== name.charCodeAt(index)) return undefined
  }
  if (budgeted) throw unsupportedOperation('Working memory cannot bound JPEG ICC transforms')
  const sequence = byte(data, start + 12)
  const count = byte(data, start + 13)
  if (sequence < 1 || count < 1 || sequence > count) {
    throw invalidInput('JPEG ICC chunk numbering is invalid')
  }
  return { sequence, count, data: copySegment(data, start + 14, end) }
}

export const assembleJpegIccProfile = (
  chunks: readonly JpegIccChunk[],
  maximumBytes = 16 * 1024 * 1024,
): Uint8Array | undefined => {
  if (chunks.length === 0) return undefined
  const count = chunks[0]?.count ?? 0
  if (count !== chunks.length || chunks.some((chunk) => chunk.count !== count)) {
    throw invalidInput('JPEG ICC profile chunks are incomplete')
  }
  const ordered = new Array<Uint8Array | undefined>(count)
  let bytes = 0
  for (const chunk of chunks) {
    if (ordered[chunk.sequence - 1]) throw invalidInput('JPEG ICC profile repeats a chunk')
    ordered[chunk.sequence - 1] = chunk.data
    bytes += chunk.data.byteLength
    if (bytes > maximumBytes) {
      throw limitExceeded(`JPEG ICC profile exceeds ${maximumBytes} bytes`)
    }
  }
  const profile = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of ordered) {
    if (!chunk) throw invalidInput('JPEG ICC profile chunks are incomplete')
    profile.set(chunk, offset)
    offset += chunk.byteLength
  }
  return profile
}

const createIccTransform = (
  chunks: readonly JpegIccChunk[],
  jpegColorTransform: JpegColorTransform,
): JpegIccTransform | undefined => {
  const profile = assembleJpegIccProfile(chunks)
  if (!profile) return undefined
  // One-component JPEGs decode to equal R, G and B samples, which a GRAY profile's curve converts.
  if (jpegColorTransform === 'gray' && ascii(profile, 16, 4) === 'GRAY')
    return parseGrayIccAsRgbTransform(profile)
  const transform = parseJpegIccTransform(profile)
  const fourComponent = jpegColorTransform === 'cmyk' || jpegColorTransform === 'ycck'
  if (
    (fourComponent && transform.kind !== 'cmyk') ||
    (!fourComponent && transform.kind !== 'rgb')
  ) {
    throw invalidInput('JPEG components do not match the embedded ICC input color space')
  }
  return transform.kind === 'rgb' ? ownRgbIccTransform(transform) : transform
}

export { inspectJpegCodestream, type JpegCodestreamInspection } from './jpeg-codestream.ts'

export const parseBaselineJpeg = (
  data: Uint8Array,
  applyIcc = true,
  nativeComponents = false,
): BaselineJpeg | undefined => {
  if (data.byteLength < 4 || readUint16(data, 0) !== 0xffd8)
    throw invalidInput('JPEG start marker is missing')
  const quantizationTables = new Map<number, Int32Array>()
  const dcTables = new Map<number, HuffmanTable>()
  const acTables = new Map<number, HuffmanTable>()
  let frame: ParsedFrame | undefined
  let adobeTransform: number | undefined
  const iccChunks: JpegIccChunk[] = []
  let restartInterval = 0
  let motionJpeg = false
  let offset = 2

  while (offset < data.byteLength) {
    while (byte(data, offset) === 0xff) offset += 1
    if (offset >= data.byteLength) throw truncatedInput('JPEG marker is truncated')
    const marker = byte(data, offset)
    offset += 1
    if (marker === 0xd9) throw invalidInput('JPEG ended before image data')
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8))
      throw invalidInput('JPEG contains an unexpected standalone marker')
    const end = segmentEnd(data, offset)
    const start = offset + 2

    if (marker === 0xdb) parseQuantizationTables(data, start, end, quantizationTables)
    else if (marker === 0xc4) parseHuffmanTables(data, start, end, dcTables, acTables)
    else if (marker === 0xe0) motionJpeg ||= isAvi1Segment(data, start, end)
    else if (marker === 0xe2) {
      const chunk = parseJpegIccChunk(data, start, end)
      if (chunk) iccChunks.push(chunk)
    } else if (marker === 0xee) {
      adobeTransform = parseAdobeTransform(data, start, end) ?? adobeTransform
    } else if (isArithmeticFrameMarker(marker)) {
      throw unsupportedOperation('Arithmetic-coded JPEG images are unsupported')
    } else if (marker === 0xc0) frame = parseFrame(data, start, end)
    else if (marker === 0xc1 || marker === 0xc2) return undefined
    else if (marker === 0xdd) {
      if (end - start !== 2) throw invalidInput('JPEG restart interval is invalid')
      restartInterval = readUint16(data, start)
    } else if (marker === 0xda) {
      if (!frame) throw invalidInput('JPEG scan appears before its frame')
      const selectors = byte(data, start)
      if (selectors !== frame.components.length || start + 1 + selectors * 2 + 3 !== end) {
        return undefined
      }
      for (let index = 0; index < selectors; index += 1) {
        const selectorOffset = start + 1 + index * 2
        const component = frame.components.find(
          (candidate) => candidate.id === byte(data, selectorOffset),
        )
        if (!component) throw unknownScanComponent()
        const tables = byte(data, selectorOffset + 1)
        component.dcTableId = tables >>> 4
        component.acTableId = tables & 15
      }
      const spectralOffset = start + 1 + selectors * 2
      if (
        byte(data, spectralOffset) !== 0 ||
        byte(data, spectralOffset + 1) !== 63 ||
        byte(data, spectralOffset + 2) !== 0
      ) {
        return undefined
      }
      if (motionJpeg) installMjpegHuffmanTables(dcTables, acTables)
      let maximumHorizontalSampling = 1
      let maximumVerticalSampling = 1
      const components: FrameComponent[] = []
      const singleComponent = frame.components.length === 1
      for (const component of frame.components) {
        const quantization = quantizationTables.get(component.quantizationId)
        const dcTable =
          component.dcTableId === undefined ? undefined : dcTables.get(component.dcTableId)
        const acTable =
          component.acTableId === undefined ? undefined : acTables.get(component.acTableId)
        if (!quantization) throw invalidInput('JPEG scan references a missing quantization table')
        if (!dcTable || !acTable) {
          if (motionJpeg) {
            throw unsupportedOperation(
              'AVI1/MJPEG frames that omit nonstandard Huffman tables are unsupported',
            )
          }
          throw invalidInput('JPEG scan references a missing Huffman table')
        }
        const horizontalSampling = singleComponent ? 1 : component.horizontalSampling
        const verticalSampling = singleComponent ? 1 : component.verticalSampling
        maximumHorizontalSampling = Math.max(maximumHorizontalSampling, horizontalSampling)
        maximumVerticalSampling = Math.max(maximumVerticalSampling, verticalSampling)
        components.push({
          ...component,
          horizontalSampling,
          verticalSampling,
          quantization,
          dcTable,
          acTable,
        })
      }
      const jpegColorTransform = colorTransform(frame, adobeTransform, nativeComponents)
      const iccTransform =
        applyIcc && jpegColorTransform !== 'components'
          ? createIccTransform(iccChunks, jpegColorTransform)
          : undefined
      return {
        data,
        // Only the in-memory parser (e.g. TIFF strips) needs this reader.
        memoryReader: (tolerant) => new EntropyReader(data, end, tolerant),
        width: frame.width,
        height: frame.height,
        components,
        colorTransform: jpegColorTransform,
        ...(iccTransform ? { iccTransform } : {}),
        maximumHorizontalSampling,
        maximumVerticalSampling,
        mcusPerLine: Math.ceil(frame.width / (8 * maximumHorizontalSampling)),
        mcusPerColumn: Math.ceil(frame.height / (8 * maximumVerticalSampling)),
        restartInterval,
        scanOffset: end,
      }
    }
    offset = end
  }
  throw truncatedInput('JPEG is missing image data')
}

const nextSourceMarker = async (reader: SourceReader, tolerant = false): Promise<number> => {
  let prefix = await reader.readByte()
  if (prefix !== 0xff) {
    if (!tolerant) throw invalidInput('JPEG marker prefix is missing')
    let previous = prefix
    while (true) {
      const current = await reader.readByte()
      if (previous === 0xff && current === 0xd9) return current
      previous = current
    }
  }
  while (prefix === 0xff) prefix = await reader.readByte()
  if (prefix === 0x00 || (prefix >= 0xd0 && prefix <= 0xd8)) {
    throw invalidInput('JPEG contains an unexpected standalone marker')
  }
  return prefix
}

const sourceSegment = async (reader: SourceReader): Promise<Uint8Array> => {
  const lengthBytes = await reader.read(2)
  const length = readUint16(lengthBytes, 0)
  if (length < 2) throw invalidInput('JPEG segment length is invalid')
  return reader.read(length - 2)
}

export const parseBaselineJpegSource = async (
  source: ImageSource,
  applyIcc = true,
  budgeted = false,
): Promise<BaselineJpeg | undefined> => {
  const reader = new SourceReader(source)
  const signature = await reader.read(2)
  if (readUint16(signature, 0) !== 0xffd8) throw invalidInput('JPEG start marker is missing')
  const quantizationTables = new Map<number, Int32Array>()
  const dcTables = new Map<number, HuffmanTable>()
  const acTables = new Map<number, HuffmanTable>()
  let frame: ParsedFrame | undefined
  let adobeTransform: number | undefined
  const iccChunks: JpegIccChunk[] = []
  let restartInterval = 0
  let motionJpeg = false

  while (reader.position < source.size) {
    const marker = await nextSourceMarker(reader)
    if (marker === 0xd9) throw invalidInput('JPEG ended before image data')
    const payload = await sourceSegment(reader)
    const start = 0
    const end = payload.byteLength
    if (marker === 0xdb) parseQuantizationTables(payload, start, end, quantizationTables)
    else if (marker === 0xc4) parseHuffmanTables(payload, start, end, dcTables, acTables)
    else if (marker === 0xe0) motionJpeg ||= isAvi1Segment(payload, start, end)
    else if (marker === 0xe2) {
      const chunk = parseJpegIccChunk(payload, start, end, !!budgeted)
      if (chunk) iccChunks.push(chunk)
    } else if (marker === 0xee) {
      adobeTransform = parseAdobeTransform(payload, start, end) ?? adobeTransform
    } else if (isArithmeticFrameMarker(marker)) {
      throw unsupportedOperation('Arithmetic-coded JPEG images are unsupported')
    } else if (marker === 0xc0 || marker === 0xc1) {
      if (frame) throw invalidInput('JPEG contains multiple frames')
      frame = parseFrame(payload, start, end)
    } else if (marker === 0xc2) {
      return undefined
    } else if (marker === 0xdd) {
      if (end !== 2) throw invalidInput('JPEG restart interval is invalid')
      restartInterval = readUint16(payload, 0)
    } else if (marker === 0xda) {
      if (!frame) throw invalidInput('JPEG scan appears before its frame')
      const selectors = byte(payload, 0)
      if (selectors !== frame.components.length || 1 + selectors * 2 + 3 !== end) {
        return undefined
      }
      for (let index = 0; index < selectors; index += 1) {
        const selectorOffset = 1 + index * 2
        const component = frame.components.find(
          (candidate) => candidate.id === byte(payload, selectorOffset),
        )
        if (!component) throw unknownScanComponent()
        const tables = byte(payload, selectorOffset + 1)
        component.dcTableId = tables >>> 4
        component.acTableId = tables & 15
      }
      const spectralOffset = 1 + selectors * 2
      if (
        byte(payload, spectralOffset) !== 0 ||
        byte(payload, spectralOffset + 1) !== 63 ||
        byte(payload, spectralOffset + 2) !== 0
      ) {
        return undefined
      }
      if (motionJpeg) installMjpegHuffmanTables(dcTables, acTables)
      let maximumHorizontalSampling = 1
      let maximumVerticalSampling = 1
      const components: FrameComponent[] = []
      const singleComponent = frame.components.length === 1
      for (const component of frame.components) {
        const quantization = quantizationTables.get(component.quantizationId)
        const dcTable =
          component.dcTableId === undefined ? undefined : dcTables.get(component.dcTableId)
        const acTable =
          component.acTableId === undefined ? undefined : acTables.get(component.acTableId)
        if (!quantization) throw invalidInput('JPEG scan references a missing quantization table')
        if (!dcTable || !acTable) {
          if (motionJpeg) {
            throw unsupportedOperation(
              'AVI1/MJPEG frames that omit nonstandard Huffman tables are unsupported',
            )
          }
          throw invalidInput('JPEG scan references a missing Huffman table')
        }
        const horizontalSampling = singleComponent ? 1 : component.horizontalSampling
        const verticalSampling = singleComponent ? 1 : component.verticalSampling
        maximumHorizontalSampling = Math.max(maximumHorizontalSampling, horizontalSampling)
        maximumVerticalSampling = Math.max(maximumVerticalSampling, verticalSampling)
        components.push({
          ...component,
          horizontalSampling,
          verticalSampling,
          quantization,
          dcTable,
          acTable,
        })
      }
      const jpegColorTransform = colorTransform(frame, adobeTransform)
      const iccTransform = applyIcc ? createIccTransform(iccChunks, jpegColorTransform) : undefined
      return {
        source,
        width: frame.width,
        height: frame.height,
        components,
        colorTransform: jpegColorTransform,
        ...(iccTransform ? { iccTransform } : {}),
        maximumHorizontalSampling,
        maximumVerticalSampling,
        mcusPerLine: Math.ceil(frame.width / (8 * maximumHorizontalSampling)),
        mcusPerColumn: Math.ceil(frame.height / (8 * maximumVerticalSampling)),
        restartInterval,
        scanOffset: reader.position,
      }
    }
  }
  throw truncatedInput('JPEG is missing image data')
}

interface JpegBitReader {
  readHuffmanPrefix(lengths: Uint8Array, symbols: Uint8Array): number
  readAcPrefix(table: Int32Array): number
  readBit(): number
  readBits(length: number): number
  peekBits(length: number): number | undefined
  skipBits(length: number): void
  receiveAndExtend(length: number): number
}

class EntropyReader implements JpegBitReader {
  readonly #data: Uint8Array
  readonly #tolerant: boolean
  #offset: number
  #bits = 0
  #ended = false
  #bitCount = 0

  constructor(data: Uint8Array, offset: number, tolerant = false) {
    this.#data = data
    this.#offset = offset
    this.#tolerant = tolerant
  }
  get ended(): boolean {
    return this.#ended
  }

  #tryFillBits(): boolean {
    if (this.#offset >= this.#data.byteLength) return false
    const value = byte(this.#data, this.#offset)
    if (value === 0xff) {
      if (this.#offset + 1 >= this.#data.byteLength) return false
      if (byte(this.#data, this.#offset + 1) !== 0) return false
      this.#offset += 2
    } else {
      this.#offset += 1
    }
    if (this.#bitCount === 0) this.#bits = 0
    this.#bits = ((this.#bits << 8) | value) >>> 0
    this.#bitCount += 8
    return true
  }

  #fillBits(): void {
    if (this.#tryFillBits()) return
    if (this.#offset >= this.#data.byteLength)
      throw truncatedInput('JPEG entropy data is truncated')
    const value = byte(this.#data, this.#offset)
    this.#offset += 1
    if (value === 0xff) {
      if (this.#offset >= this.#data.byteLength) {
        throw truncatedInput('JPEG entropy byte stuffing is truncated')
      }
      const stuffed = byte(this.#data, this.#offset)
      this.#offset += 1
      if (this.#tolerant && stuffed >= 0xd0 && stuffed <= 0xd7) {
        throw new JpegUnexpectedRestart(stuffed)
      }
      if (stuffed !== 0) throw invalidInput(`Unexpected JPEG marker ff${stuffed.toString(16)}`)
    }
    if (this.#bitCount === 0) this.#bits = 0
    this.#bits = ((this.#bits << 8) | value) >>> 0
    this.#bitCount += 8
  }

  readAcPrefix(table: Int32Array): number {
    const prefix = this.peekBits(8)
    if (prefix === undefined) return 0
    const packed = table[prefix] ?? 0
    this.#bitCount -= packed & 15
    return packed
  }

  readHuffmanPrefix(lengths: Uint8Array, symbols: Uint8Array): number {
    const prefix = this.peekBits(8)
    if (prefix === undefined) return -1
    const length = lengths[prefix] ?? 0
    if (length === 0) return -1
    this.#bitCount -= length
    return symbols[prefix] ?? 0
  }

  readBit(): number {
    if (this.#bitCount === 0) this.#fillBits()
    this.#bitCount -= 1
    return (this.#bits >>> this.#bitCount) & 1
  }

  readBits(length: number): number {
    let value = 0
    let remaining = length
    while (remaining > 0) {
      if (this.#bitCount === 0) this.#fillBits()
      const take = Math.min(remaining, this.#bitCount)
      const shift = this.#bitCount - take
      value = (value << take) | ((this.#bits >>> shift) & ((1 << take) - 1))
      this.#bitCount -= take
      if (this.#bitCount === 0) this.#bits = 0
      remaining -= take
    }
    return value
  }

  peekBits(length: number): number | undefined {
    if (length <= 0) return 0
    while (this.#bitCount < length) {
      if (!this.#tryFillBits()) return undefined
    }
    return (this.#bits >>> (this.#bitCount - length)) & ((1 << length) - 1)
  }

  skipBits(length: number): void {
    let remaining = length
    while (remaining > 0) {
      if (this.#bitCount === 0) this.#fillBits()
      const take = Math.min(remaining, this.#bitCount)
      this.#bitCount -= take
      if (this.#bitCount === 0) this.#bits = 0
      remaining -= take
    }
  }

  receiveAndExtend(length: number): number {
    if (length === 0) return 0
    const value = this.readBits(length)
    return value >= 1 << (length - 1) ? value : value + (-1 << length) + 1
  }

  restart(expected: number): number {
    this.#bits = 0
    this.#bitCount = 0
    if (!this.#tolerant) {
      while (byte(this.#data, this.#offset) === 0xff) this.#offset += 1
      const marker = byte(this.#data, this.#offset)
      this.#offset += 1
      if (marker !== 0xd0 + (expected & 7)) {
        throw invalidInput(`Expected JPEG restart marker ${expected & 7}`)
      }
      return marker
    }
    const recoveryEnd = Math.min(this.#data.byteLength, this.#offset + 65_536)
    while (this.#offset < recoveryEnd) {
      if (byte(this.#data, this.#offset) !== 0xff) {
        this.#offset += 1
        continue
      }
      this.#offset += 1
      while (this.#offset < recoveryEnd && byte(this.#data, this.#offset) === 0xff) {
        this.#offset += 1
      }
      if (this.#offset >= recoveryEnd) break
      const marker = byte(this.#data, this.#offset)
      this.#offset += 1
      if (marker === 0) continue
      if (marker === 0xd9) {
        this.#ended = true
        return marker
      }
      if (marker >= 0xd0 && marker <= 0xd7) return marker
      throw invalidInput(`Expected JPEG restart marker ${expected & 7}`)
    }
    throw invalidInput('JPEG restart recovery exceeded 64 KiB')
  }

  scanEnd(): number {
    this.#bits = 0
    this.#bitCount = 0
    if (byte(this.#data, this.#offset) !== 0xff)
      throw invalidInput('JPEG scan contains trailing entropy data')
    return this.#offset
  }

  finish(expectedTerminalRestart?: number): void {
    this.#bits = 0
    this.#bitCount = 0
    if (this.#ended) return
    let terminalRestartConsumed = false
    while (this.#offset < this.#data.byteLength) {
      if (byte(this.#data, this.#offset) !== 0xff) {
        if (terminalRestartConsumed)
          throw invalidInput('JPEG terminal restart must be followed by EOI')
        this.#offset += 1
        continue
      }
      this.#offset += 1
      while (this.#offset < this.#data.byteLength && byte(this.#data, this.#offset) === 0xff) {
        this.#offset += 1
      }
      if (this.#offset >= this.#data.byteLength) {
        throw truncatedInput('JPEG end marker is truncated')
      }
      const marker = byte(this.#data, this.#offset)
      this.#offset += 1
      if (marker === 0 && !terminalRestartConsumed) continue
      if (marker === 0xd9) return
      if (marker === expectedTerminalRestart && !terminalRestartConsumed) {
        terminalRestartConsumed = true
        continue
      }
      throw invalidInput('Baseline JPEG contains additional unsupported scans')
    }
    throw truncatedInput('JPEG end marker is missing')
  }
}

const decodeHuffman = (reader: JpegBitReader, table: HuffmanTable): number => {
  const symbol = reader.readHuffmanPrefix(table.fastLengths, table.fastSymbols)
  if (symbol >= 0) return symbol
  let code = 0
  for (let length = 0; length < 16; length += 1) {
    code = (code << 1) | reader.readBit()
    const count = byte(table.counts, length)
    const offset = code - byte(table.firstCodes, length)
    if (offset >= 0 && offset < count) {
      const symbol = table.symbols[byte(table.firstSymbols, length) + offset]
      if (symbol === undefined) throw invalidInput('JPEG Huffman symbol is missing')
      return symbol
    }
  }
  throw invalidInput('JPEG Huffman code is invalid')
}

const decodeBlock = (
  reader: JpegBitReader,
  component: FrameComponent,
  predictor: number,
  coefficients: Int32Array,
): number => {
  coefficients.fill(0)
  const dcLength = decodeHuffman(reader, component.dcTable)
  if (dcLength > 16) throw invalidInput('JPEG DC coefficient is invalid')
  const nextPredictor = predictor + reader.receiveAndExtend(dcLength)
  coefficients[0] = nextPredictor
  let index = 1
  while (index < 64) {
    const packed = reader.readAcPrefix(component.acTable.packedAc)
    const symbol = packed === 0 ? decodeHuffman(reader, component.acTable) : (packed >>> 4) & 255
    const zeroes = symbol >>> 4
    const length = symbol & 15
    if (length === 0) {
      if (zeroes !== 15) break
      index += 16
      continue
    }
    index += zeroes
    if (index >= 64) throw invalidInput('JPEG AC coefficient exceeds its block')
    const amplitude = packed >> 12
    coefficients[byte(zigZag, index)] =
      amplitude === 0 ? reader.receiveAndExtend(length) : amplitude
    index += 1
  }
  return index
}

const lastZigZagForScale = (scaleDenominator: JpegScaleDenominator): number => {
  if (scaleDenominator === 1) return 63
  if (scaleDenominator === 2) return 24
  if (scaleDenominator === 4) return 4
  return 0
}

const clearReducedCoefficients = (coefficients: Int32Array, lastZigZag: number): void => {
  coefficients[0] = 0
  if (lastZigZag === 0) return
  coefficients[1] = 0
  coefficients[8] = 0
  coefficients[9] = 0
  if (lastZigZag === 4) return
  coefficients[2] = 0
  coefficients[3] = 0
  coefficients[10] = 0
  coefficients[11] = 0
  coefficients[16] = 0
  coefficients[17] = 0
  coefficients[18] = 0
  coefficients[19] = 0
  coefficients[24] = 0
  coefficients[25] = 0
  coefficients[26] = 0
  coefficients[27] = 0
}

const skipRemainingAc = (reader: JpegBitReader, table: HuffmanTable, startIndex: number): void => {
  const fastLengths = table.fastLengths
  const fastSymbols = table.fastSymbols
  let index =
    reader instanceof JpegEntropyReader
      ? reader.skipRemainingAc(fastLengths, fastSymbols, startIndex)
      : startIndex
  if (index < 0) return
  while (index < 64) {
    const prefix = reader.peekBits(8)
    if (prefix !== undefined) {
      const huffmanLength = fastLengths[prefix] ?? 0
      if (huffmanLength !== 0) {
        const symbol = fastSymbols[prefix] ?? 0
        const extra = symbol & 15
        reader.skipBits(huffmanLength + extra)
        if (extra === 0) {
          if (symbol >>> 4 !== 15) return
          index += 16
          continue
        }
        index += (symbol >>> 4) + 1
        if (index > 64) throw invalidInput('JPEG AC coefficient exceeds its block')
        continue
      }
    }
    const symbol = decodeHuffman(reader, table)
    const zeroes = symbol >>> 4
    const length = symbol & 15
    if (length === 0) {
      if (zeroes !== 15) return
      index += 16
      continue
    }
    index += zeroes
    if (index >= 64) throw invalidInput('JPEG AC coefficient exceeds its block')
    reader.skipBits(length)
    index += 1
  }
}

// Return the end of the zigzag scan for the full-size IDCT. Reduced transforms
// already have their own kernels and must not dispatch to the 8x8 shortcuts.
const decodeBlockLimited = (
  reader: JpegBitReader,
  component: FrameComponent,
  predictor: number,
  coefficients: Int32Array,
  lastZigZag: number,
): number => {
  if (lastZigZag >= 63) return decodeBlock(reader, component, predictor, coefficients)
  clearReducedCoefficients(coefficients, lastZigZag)
  const dcLength = decodeHuffman(reader, component.dcTable)
  if (dcLength > 16) throw invalidInput('JPEG DC coefficient is invalid')
  const nextPredictor = predictor + reader.receiveAndExtend(dcLength)
  coefficients[0] = nextPredictor
  if (lastZigZag === 0) {
    skipRemainingAc(reader, component.acTable, 1)
    return 64
  }
  const acTable = component.acTable
  let index = 1
  while (index < 64) {
    const packed = reader.readAcPrefix(acTable.packedAc)
    const symbol = packed === 0 ? decodeHuffman(reader, acTable) : (packed >>> 4) & 255
    const zeroes = symbol >>> 4
    const length = symbol & 15
    if (length === 0) {
      if (zeroes !== 15) break
      index += 16
      if (index > lastZigZag) {
        skipRemainingAc(reader, acTable, index)
        break
      }
      continue
    }
    index += zeroes
    if (index >= 64) throw invalidInput('JPEG AC coefficient exceeds its block')
    const amplitude = packed >> 12
    if (index <= lastZigZag) {
      coefficients[byte(zigZag, index)] =
        amplitude === 0 ? reader.receiveAndExtend(length) : amplitude
    } else if (amplitude === 0) {
      reader.skipBits(length)
    }
    index += 1
    if (index > lastZigZag) {
      skipRemainingAc(reader, acTable, index)
      break
    }
  }
  return 64
}

// Clip before conversion so even unusually large coefficients stay in byte range.
const idctSample = (value: number): number => {
  const shifted = value + 128
  return shifted < 0.5 ? 0 : (Math.min(255, shifted) + 0.5) | 0
}

// With only DC, the two IDCT passes give the same sample at every position.
const fillDcBlock = (
  dc: number,
  quantization: number,
  output: Uint8Array,
  stride: number,
  blockX: number,
  blockY: number,
): void => {
  const basis = idctBasis[0] ?? 0
  const sample = idctSample(dc * quantization * basis * basis)
  let offset = blockY * 8 * stride + blockX * 8
  for (let y = 0; y < 8; y++, offset += stride) {
    output[offset] = sample
    output[offset + 1] = sample
    output[offset + 2] = sample
    output[offset + 3] = sample
    output[offset + 4] = sample
    output[offset + 5] = sample
    output[offset + 6] = sample
    output[offset + 7] = sample
  }
}

// The first ten zigzag positions occupy 4, 3, 2 and 1 entries in the first
// four rows. Keep the full eight output samples per axis and the same order
// of additions as inverseDct, skipping only coefficients known to be zero.
const inverseDctLowFrequencies = (
  c: Int32Array,
  q: Int32Array,
  output: Uint8Array,
  stride: number,
  blockX: number,
  blockY: number,
): void => {
  const start = blockY * 8 * stride + blockX * 8
  const dc = idctBasis[0] ?? 0
  const c00 = (c[0] ?? 0) * (q[0] ?? 0) * dc
  const c01 = (c[1] ?? 0) * (q[1] ?? 0)
  const c02 = (c[2] ?? 0) * (q[2] ?? 0)
  const c03 = (c[3] ?? 0) * (q[3] ?? 0)
  const c10 = (c[8] ?? 0) * (q[8] ?? 0) * dc
  const c11 = (c[9] ?? 0) * (q[9] ?? 0)
  const c12 = (c[10] ?? 0) * (q[10] ?? 0)
  const c20 = (c[16] ?? 0) * (q[16] ?? 0) * dc
  const c21 = (c[17] ?? 0) * (q[17] ?? 0)
  const c30 = (c[24] ?? 0) * (q[24] ?? 0) * dc
  for (let x = 0; x < 8; x++) {
    const b1 = idctBasis[8 + x] ?? 0
    const b2 = idctBasis[16 + x] ?? 0
    const b3 = idctBasis[24 + x] ?? 0
    const t0 = (c00 + c01 * b1 + c02 * b2 + c03 * b3) * dc
    const t1 = c10 + c11 * b1 + c12 * b2
    const t2 = c20 + c21 * b1
    for (let y = 0, offset = start + x; y < 8; y++, offset += stride) {
      output[offset] = idctSample(
        t0 +
          t1 * (idctBasis[8 + y] ?? 0) +
          t2 * (idctBasis[16 + y] ?? 0) +
          c30 * (idctBasis[24 + y] ?? 0),
      )
    }
  }
}

// Arai, Agui and Nakajima's scaled 8-point IDCT. Fold the first
// basis value for both axes into each quantizer once per component.
const prepareIdct = ({ quantization }: { readonly quantization: Int32Array }) =>
  Float64Array.from(
    quantization,
    (value, i) => value * (idctBasis[(i % 8) * 8] ?? 0) * (idctBasis[i - (i % 8)] ?? 0),
  )

const twiceSin = 2 * Math.sin(Math.PI / 8)
const twiceCos = 2 * Math.cos(Math.PI / 8)
const rotationDifference = twiceCos - twiceSin
const rotationSum = twiceCos + twiceSin

// The high 16 bits hold the rounded sample. At a half-integer the
// fractional part wraps from 0xffff to zero. Recompute the block in
// the original summation order if either side could round differently.
const nearHalf = (sample: number) => ((sample + 1) & 0xffff) < 3

const inverseDctFast = (
  coefficients: JpegCoefficients,
  table: Float64Array,
  workspace: Float64Array,
  output: Uint8Array,
  outputStride: number,
  blockX: number,
  blockY: number,
  coefficientOffset: number,
): boolean => {
  let magnitude = 0
  for (let y = 0; y < 64; y += 8) {
    const k = coefficientOffset + y
    const c0 = (coefficients[k] ?? 0) * (table[y] ?? 0)
    const c1 = (coefficients[k + 1] ?? 0) * (table[y + 1] ?? 0)
    const c2 = (coefficients[k + 2] ?? 0) * (table[y + 2] ?? 0)
    const c3 = (coefficients[k + 3] ?? 0) * (table[y + 3] ?? 0)
    const c4 = (coefficients[k + 4] ?? 0) * (table[y + 4] ?? 0)
    const c5 = (coefficients[k + 5] ?? 0) * (table[y + 5] ?? 0)
    const c6 = (coefficients[k + 6] ?? 0) * (table[y + 6] ?? 0)
    const c7 = (coefficients[k + 7] ?? 0) * (table[y + 7] ?? 0)
    magnitude +=
      Math.abs(c0) +
      Math.abs(c1) +
      Math.abs(c2) +
      Math.abs(c3) +
      Math.abs(c4) +
      Math.abs(c5) +
      Math.abs(c6) +
      Math.abs(c7)

    // The horizontal pass writes the intermediate rows.
    const a = c0 + c4
    const b = c0 - c4
    const u = c2 + c6
    const v = (c2 - c6) * Math.SQRT2 - u
    const e0 = a + u
    const e1 = b + v
    const e2 = b - v
    const e3 = a - u
    const p = c1 + c7
    const q = c3 + c5
    const r = c1 - c7
    const t = c3 - c5
    const z = twiceSin * (r + t)
    const o0 = p + q
    const o1 = z + rotationDifference * r - o0
    const o2 = Math.SQRT2 * (p - q) - o1
    const o3 = z - rotationSum * t - o2
    workspace[y] = e0 + o0
    workspace[y + 1] = e1 + o1
    workspace[y + 2] = e2 + o2
    workspace[y + 3] = e3 + o3
    workspace[y + 4] = e3 - o3
    workspace[y + 5] = e2 - o2
    workspace[y + 6] = e1 - o1
    workspace[y + 7] = e0 - o0
  }
  // The largest ratio of a cosine to its first value is below 5.1 on
  // either axis. Thus each output is bounded by 1024 * 5.1² + 128.5,
  // safely inside signed 16.16. The rounding guard of 1/65536 also
  // exceeds the accumulated binary64 error by several orders of magnitude.
  if (magnitude > 1024) return false

  // Write the vertical pass directly to the component plane.
  const start = blockY * 8 * outputStride + blockX * 8
  for (let x = 0; x < 8; x++) {
    const c0 = workspace[x] ?? 0
    const c1 = workspace[8 + x] ?? 0
    const c2 = workspace[16 + x] ?? 0
    const c3 = workspace[24 + x] ?? 0
    const c4 = workspace[32 + x] ?? 0
    const c5 = workspace[40 + x] ?? 0
    const c6 = workspace[48 + x] ?? 0
    const c7 = workspace[56 + x] ?? 0

    const a = c0 + c4
    const b = c0 - c4
    const u = c2 + c6
    const v = (c2 - c6) * Math.SQRT2 - u
    const e0 = a + u
    const e1 = b + v
    const e2 = b - v
    const e3 = a - u
    const p = c1 + c7
    const q = c3 + c5
    const r = c1 - c7
    const t = c3 - c5
    const z = twiceSin * (r + t)
    const o0 = p + q
    const o1 = z + rotationDifference * r - o0
    const o2 = Math.SQRT2 * (p - q) - o1
    const o3 = z - rotationSum * t - o2
    const s0 = ((e0 + o0 + 128.5) * 65_536) | 0
    if (nearHalf(s0)) return false
    const s1 = ((e1 + o1 + 128.5) * 65_536) | 0
    if (nearHalf(s1)) return false
    const s2 = ((e2 + o2 + 128.5) * 65_536) | 0
    if (nearHalf(s2)) return false
    const s3 = ((e3 + o3 + 128.5) * 65_536) | 0
    if (nearHalf(s3)) return false
    const s4 = ((e3 - o3 + 128.5) * 65_536) | 0
    if (nearHalf(s4)) return false
    const s5 = ((e2 - o2 + 128.5) * 65_536) | 0
    if (nearHalf(s5)) return false
    const s6 = ((e1 - o1 + 128.5) * 65_536) | 0
    if (nearHalf(s6)) return false
    const s7 = ((e0 - o0 + 128.5) * 65_536) | 0
    if (nearHalf(s7)) return false
    output[start + x] = Math.max(0, Math.min(255, s0 >> 16))
    output[start + x + outputStride] = Math.max(0, Math.min(255, s1 >> 16))
    output[start + x + 2 * outputStride] = Math.max(0, Math.min(255, s2 >> 16))
    output[start + x + 3 * outputStride] = Math.max(0, Math.min(255, s3 >> 16))
    output[start + x + 4 * outputStride] = Math.max(0, Math.min(255, s4 >> 16))
    output[start + x + 5 * outputStride] = Math.max(0, Math.min(255, s5 >> 16))
    output[start + x + 6 * outputStride] = Math.max(0, Math.min(255, s6 >> 16))
    output[start + x + 7 * outputStride] = Math.max(0, Math.min(255, s7 >> 16))
  }

  return true
}

const inverseDct = (
  coefficients: JpegCoefficients,
  quantization: Int32Array,
  workspace: Float64Array,
  activeRowIndices: Uint8Array,
  scaled: Float64Array | undefined,
  output: Uint8Array,
  outputStride: number,
  blockX: number,
  blockY: number,
  coefficientOffset = 0,
): void => {
  if (
    scaled &&
    inverseDctFast(
      coefficients,
      scaled,
      workspace,
      output,
      outputStride,
      blockX,
      blockY,
      coefficientOffset,
    )
  )
    return

  // Exact fallback for extreme coefficients and ambiguous rounding.
  let activeRowCount = 0
  for (let vertical = 0; vertical < 8; vertical += 1) {
    const rowOffset = vertical * 8
    let rowActive = false
    let sum0 = 0
    let sum1 = 0
    let sum2 = 0
    let sum3 = 0
    let sum4 = 0
    let sum5 = 0
    let sum6 = 0
    let sum7 = 0
    for (let horizontal = 0; horizontal < 8; horizontal += 1) {
      const index = rowOffset + horizontal
      const coefficient = coefficients[coefficientOffset + index] ?? 0
      if (coefficient === 0) continue
      const scaled = coefficient * (quantization[index] ?? 0)
      const basisOffset = horizontal * 8
      sum0 += scaled * (idctBasis[basisOffset] ?? 0)
      sum1 += scaled * (idctBasis[basisOffset + 1] ?? 0)
      sum2 += scaled * (idctBasis[basisOffset + 2] ?? 0)
      sum3 += scaled * (idctBasis[basisOffset + 3] ?? 0)
      sum4 += scaled * (idctBasis[basisOffset + 4] ?? 0)
      sum5 += scaled * (idctBasis[basisOffset + 5] ?? 0)
      sum6 += scaled * (idctBasis[basisOffset + 6] ?? 0)
      sum7 += scaled * (idctBasis[basisOffset + 7] ?? 0)
      rowActive = true
    }
    if (!rowActive) continue
    activeRowIndices[activeRowCount++] = vertical
    workspace[rowOffset] = sum0
    workspace[rowOffset + 1] = sum1
    workspace[rowOffset + 2] = sum2
    workspace[rowOffset + 3] = sum3
    workspace[rowOffset + 4] = sum4
    workspace[rowOffset + 5] = sum5
    workspace[rowOffset + 6] = sum6
    workspace[rowOffset + 7] = sum7
  }
  for (let y = 0; y < 8; y += 1) {
    const outputOffset = (blockY * 8 + y) * outputStride + blockX * 8
    let value0 = 0
    let value1 = 0
    let value2 = 0
    let value3 = 0
    let value4 = 0
    let value5 = 0
    let value6 = 0
    let value7 = 0
    for (let activeIndex = 0; activeIndex < activeRowCount; activeIndex += 1) {
      const vertical = activeRowIndices[activeIndex] ?? 0
      const workspaceOffset = vertical * 8
      const basis = idctBasis[workspaceOffset + y] ?? 0
      value0 += basis * (workspace[workspaceOffset] ?? 0)
      value1 += basis * (workspace[workspaceOffset + 1] ?? 0)
      value2 += basis * (workspace[workspaceOffset + 2] ?? 0)
      value3 += basis * (workspace[workspaceOffset + 3] ?? 0)
      value4 += basis * (workspace[workspaceOffset + 4] ?? 0)
      value5 += basis * (workspace[workspaceOffset + 5] ?? 0)
      value6 += basis * (workspace[workspaceOffset + 6] ?? 0)
      value7 += basis * (workspace[workspaceOffset + 7] ?? 0)
    }
    output[outputOffset] = idctSample(value0)
    output[outputOffset + 1] = idctSample(value1)
    output[outputOffset + 2] = idctSample(value2)
    output[outputOffset + 3] = idctSample(value3)
    output[outputOffset + 4] = idctSample(value4)
    output[outputOffset + 5] = idctSample(value5)
    output[outputOffset + 6] = idctSample(value6)
    output[outputOffset + 7] = idctSample(value7)
  }
}

const inverseDct4: InverseDct = (
  coefficients,
  quantization,
  _workspace,
  _activeRowIndices,
  _scaled,
  output,
  outputStride,
  blockX,
  blockY,
  coefficientOffset = 0,
  coefficientStride = 8,
): void => {
  const offset1 = coefficientOffset + coefficientStride
  const offset2 = coefficientOffset + 2 * coefficientStride
  const offset3 = coefficientOffset + 3 * coefficientStride
  const c00 = (coefficients[coefficientOffset] ?? 0) * (quantization[0] ?? 0)
  const c01 = (coefficients[coefficientOffset + 1] ?? 0) * (quantization[1] ?? 0)
  const c02 = (coefficients[coefficientOffset + 2] ?? 0) * (quantization[2] ?? 0)
  const c03 = (coefficients[coefficientOffset + 3] ?? 0) * (quantization[3] ?? 0)
  const c10 = (coefficients[offset1] ?? 0) * (quantization[8] ?? 0)
  const c11 = (coefficients[offset1 + 1] ?? 0) * (quantization[9] ?? 0)
  const c12 = (coefficients[offset1 + 2] ?? 0) * (quantization[10] ?? 0)
  const c13 = (coefficients[offset1 + 3] ?? 0) * (quantization[11] ?? 0)
  const c20 = (coefficients[offset2] ?? 0) * (quantization[16] ?? 0)
  const c21 = (coefficients[offset2 + 1] ?? 0) * (quantization[17] ?? 0)
  const c22 = (coefficients[offset2 + 2] ?? 0) * (quantization[18] ?? 0)
  const c23 = (coefficients[offset2 + 3] ?? 0) * (quantization[19] ?? 0)
  const c30 = (coefficients[offset3] ?? 0) * (quantization[24] ?? 0)
  const c31 = (coefficients[offset3 + 1] ?? 0) * (quantization[25] ?? 0)
  const c32 = (coefficients[offset3 + 2] ?? 0) * (quantization[26] ?? 0)
  const c33 = (coefficients[offset3 + 3] ?? 0) * (quantization[27] ?? 0)
  const w00 = c00 * idct4b00 + c01 * idct4b10 + c02 * idct4b20 + c03 * idct4b30
  const w01 = c00 * idct4b01 + c01 * idct4b11 + c02 * idct4b21 + c03 * idct4b31
  const w02 = c00 * idct4b02 + c01 * idct4b12 + c02 * idct4b22 + c03 * idct4b32
  const w03 = c00 * idct4b03 + c01 * idct4b13 + c02 * idct4b23 + c03 * idct4b33
  const w10 = c10 * idct4b00 + c11 * idct4b10 + c12 * idct4b20 + c13 * idct4b30
  const w11 = c10 * idct4b01 + c11 * idct4b11 + c12 * idct4b21 + c13 * idct4b31
  const w12 = c10 * idct4b02 + c11 * idct4b12 + c12 * idct4b22 + c13 * idct4b32
  const w13 = c10 * idct4b03 + c11 * idct4b13 + c12 * idct4b23 + c13 * idct4b33
  const w20 = c20 * idct4b00 + c21 * idct4b10 + c22 * idct4b20 + c23 * idct4b30
  const w21 = c20 * idct4b01 + c21 * idct4b11 + c22 * idct4b21 + c23 * idct4b31
  const w22 = c20 * idct4b02 + c21 * idct4b12 + c22 * idct4b22 + c23 * idct4b32
  const w23 = c20 * idct4b03 + c21 * idct4b13 + c22 * idct4b23 + c23 * idct4b33
  const w30 = c30 * idct4b00 + c31 * idct4b10 + c32 * idct4b20 + c33 * idct4b30
  const w31 = c30 * idct4b01 + c31 * idct4b11 + c32 * idct4b21 + c33 * idct4b31
  const w32 = c30 * idct4b02 + c31 * idct4b12 + c32 * idct4b22 + c33 * idct4b32
  const w33 = c30 * idct4b03 + c31 * idct4b13 + c32 * idct4b23 + c33 * idct4b33
  const s00 = idctSample(w00 * idct4b00 + w10 * idct4b10 + w20 * idct4b20 + w30 * idct4b30)
  const s01 = idctSample(w01 * idct4b00 + w11 * idct4b10 + w21 * idct4b20 + w31 * idct4b30)
  const s02 = idctSample(w02 * idct4b00 + w12 * idct4b10 + w22 * idct4b20 + w32 * idct4b30)
  const s03 = idctSample(w03 * idct4b00 + w13 * idct4b10 + w23 * idct4b20 + w33 * idct4b30)
  const s10 = idctSample(w00 * idct4b01 + w10 * idct4b11 + w20 * idct4b21 + w30 * idct4b31)
  const s11 = idctSample(w01 * idct4b01 + w11 * idct4b11 + w21 * idct4b21 + w31 * idct4b31)
  const s12 = idctSample(w02 * idct4b01 + w12 * idct4b11 + w22 * idct4b21 + w32 * idct4b31)
  const s13 = idctSample(w03 * idct4b01 + w13 * idct4b11 + w23 * idct4b21 + w33 * idct4b31)
  const s20 = idctSample(w00 * idct4b02 + w10 * idct4b12 + w20 * idct4b22 + w30 * idct4b32)
  const s21 = idctSample(w01 * idct4b02 + w11 * idct4b12 + w21 * idct4b22 + w31 * idct4b32)
  const s22 = idctSample(w02 * idct4b02 + w12 * idct4b12 + w22 * idct4b22 + w32 * idct4b32)
  const s23 = idctSample(w03 * idct4b02 + w13 * idct4b12 + w23 * idct4b22 + w33 * idct4b32)
  const s30 = idctSample(w00 * idct4b03 + w10 * idct4b13 + w20 * idct4b23 + w30 * idct4b33)
  const s31 = idctSample(w01 * idct4b03 + w11 * idct4b13 + w21 * idct4b23 + w31 * idct4b33)
  const s32 = idctSample(w02 * idct4b03 + w12 * idct4b13 + w22 * idct4b23 + w32 * idct4b33)
  const s33 = idctSample(w03 * idct4b03 + w13 * idct4b13 + w23 * idct4b23 + w33 * idct4b33)
  const row0 = blockY * 4 * outputStride + blockX * 4
  const row1 = row0 + outputStride
  const row2 = row1 + outputStride
  const row3 = row2 + outputStride
  output[row0] = s00
  output[row0 + 1] = s01
  output[row0 + 2] = s02
  output[row0 + 3] = s03
  output[row1] = s10
  output[row1 + 1] = s11
  output[row1 + 2] = s12
  output[row1 + 3] = s13
  output[row2] = s20
  output[row2 + 1] = s21
  output[row2 + 2] = s22
  output[row2 + 3] = s23
  output[row3] = s30
  output[row3 + 1] = s31
  output[row3 + 2] = s32
  output[row3 + 3] = s33
}

const inverseDct2: InverseDct = (
  coefficients,
  quantization,
  _workspace,
  _activeRowIndices,
  _scaled,
  output,
  outputStride,
  blockX,
  blockY,
  coefficientOffset = 0,
  coefficientStride = 8,
): void => {
  const offset1 = coefficientOffset + coefficientStride
  const c00 = (coefficients[coefficientOffset] ?? 0) * (quantization[0] ?? 0)
  const c01 = (coefficients[coefficientOffset + 1] ?? 0) * (quantization[1] ?? 0)
  const c10 = (coefficients[offset1] ?? 0) * (quantization[8] ?? 0)
  const c11 = (coefficients[offset1 + 1] ?? 0) * (quantization[9] ?? 0)
  const b00 = idctBasis2[0] ?? 0
  const b01 = idctBasis2[1] ?? 0
  const b10 = idctBasis2[2] ?? 0
  const b11 = idctBasis2[3] ?? 0
  const w0 = c00 * b00 + c01 * b10
  const w1 = c00 * b01 + c01 * b11
  const w2 = c10 * b00 + c11 * b10
  const w3 = c10 * b01 + c11 * b11
  const s00 = Math.round(w0 * b00 + w2 * b10 + 128)
  const s01 = Math.round(w1 * b00 + w3 * b10 + 128)
  const s10 = Math.round(w0 * b01 + w2 * b11 + 128)
  const s11 = Math.round(w1 * b01 + w3 * b11 + 128)
  const row0 = blockY * 2 * outputStride + blockX * 2
  const row1 = row0 + outputStride
  output[row0] = s00 < 0 ? 0 : s00 > 255 ? 255 : s00
  output[row0 + 1] = s01 < 0 ? 0 : s01 > 255 ? 255 : s01
  output[row1] = s10 < 0 ? 0 : s10 > 255 ? 255 : s10
  output[row1 + 1] = s11 < 0 ? 0 : s11 > 255 ? 255 : s11
}

const inverseDct1: InverseDct = (
  coefficients,
  quantization,
  _workspace,
  _activeRowIndices,
  _scaled,
  output,
  outputStride,
  blockX,
  blockY,
  coefficientOffset = 0,
): void => {
  const sample = Math.round(
    (byte(coefficients, coefficientOffset) * byte(quantization, 0)) / 8 + 128,
  )
  output[blockY * outputStride + blockX] = sample < 0 ? 0 : sample > 255 ? 255 : sample
}

const inverseDctForScale = (scaleDenominator: JpegScaleDenominator): InverseDct => {
  if (scaleDenominator === 1) return inverseDct
  if (scaleDenominator === 2) return inverseDct4
  if (scaleDenominator === 4) return inverseDct2
  return inverseDct1
}

const outputSizeForScale = (scaleDenominator: JpegScaleDenominator): number => 8 / scaleDenominator

const componentPlanes = (jpeg: RenderJpeg, blockSize: number): Uint8Array[] =>
  jpeg.components.map(
    (component) =>
      new Uint8Array(
        jpeg.mcusPerLine *
          component.horizontalSampling *
          blockSize *
          (component.verticalSampling + 2) *
          blockSize,
      ),
  )

const copyPlaneRow = (
  plane: Uint8Array,
  width: number,
  sourceRow: number,
  targetRow: number,
): void => {
  plane.copyWithin(targetRow * width, sourceRow * width, (sourceRow + 1) * width)
}

const replicateTopHalo = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  blockSize: number,
): void => {
  for (let componentIndex = 0; componentIndex < jpeg.components.length; componentIndex += 1) {
    const component = jpeg.components[componentIndex]
    const plane = planes[componentIndex]
    if (!component || !plane) throw missingComponentStorage()
    const width = jpeg.mcusPerLine * component.horizontalSampling * blockSize
    for (let row = 0; row < blockSize; row += 1) copyPlaneRow(plane, width, blockSize, row)
  }
}

const replicateBottomHalo = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  blockSize: number,
): void => {
  for (let componentIndex = 0; componentIndex < jpeg.components.length; componentIndex += 1) {
    const component = jpeg.components[componentIndex]
    const plane = planes[componentIndex]
    if (!component || !plane) throw missingComponentStorage()
    const width = jpeg.mcusPerLine * component.horizontalSampling * blockSize
    const lastCoreRow = blockSize + component.verticalSampling * blockSize - 1
    const bottom = blockSize + component.verticalSampling * blockSize
    for (let row = 0; row < blockSize; row += 1) {
      copyPlaneRow(plane, width, lastCoreRow, bottom + row)
    }
  }
}

const linkPlaneHalos = (
  jpeg: RenderJpeg,
  upper: readonly Uint8Array[],
  lower: readonly Uint8Array[],
  blockSize: number,
): void => {
  for (let componentIndex = 0; componentIndex < jpeg.components.length; componentIndex += 1) {
    const component = jpeg.components[componentIndex]
    const upperPlane = upper[componentIndex]
    const lowerPlane = lower[componentIndex]
    if (!component || !upperPlane || !lowerPlane) {
      throw missingComponentStorage()
    }
    const width = jpeg.mcusPerLine * component.horizontalSampling * blockSize
    const upperLastCore = blockSize + component.verticalSampling * blockSize - 1
    const upperBottom = blockSize + component.verticalSampling * blockSize
    const lowerFirstCore = blockSize
    for (let row = 0; row < blockSize; row += 1) {
      upperPlane.set(
        lowerPlane.subarray(lowerFirstCore * width, (lowerFirstCore + 1) * width),
        (upperBottom + row) * width,
      )
      lowerPlane.set(
        upperPlane.subarray(upperLastCore * width, (upperLastCore + 1) * width),
        row * width,
      )
    }
  }
}

const clamp = (value: number): number => (value < 0 ? 0 : value > 255 ? 255 : value)

const createRenderPlan = (jpeg: RenderJpeg, region: JpegRegion, blockSize: number): RenderPlan => {
  const componentX: Int32Array[] = []
  const componentRightX: Int32Array[] = []
  const componentXWeights: Uint16Array[] = []
  const componentWidths = new Int32Array(jpeg.components.length)
  for (let componentIndex = 0; componentIndex < jpeg.components.length; componentIndex += 1) {
    const component = jpeg.components[componentIndex]
    if (!component) throw invalidInput('JPEG component metadata is missing')
    componentWidths[componentIndex] = jpeg.mcusPerLine * component.horizontalSampling * blockSize
    const indices = new Int32Array(region.width)
    const rightIndices = new Int32Array(region.width)
    const weights = new Uint16Array(region.width)
    const maximumX = (componentWidths[componentIndex] ?? 1) - 1
    for (let x = 0; x < region.width; x += 1) {
      const coordinate =
        ((region.x + x + 0.5) * component.horizontalSampling) / jpeg.maximumHorizontalSampling - 0.5
      const left = Math.floor(coordinate)
      if (left < 0) {
        indices[x] = 0
        rightIndices[x] = 0
      } else if (left >= maximumX) {
        indices[x] = maximumX
        rightIndices[x] = maximumX
      } else {
        indices[x] = left
        rightIndices[x] = left + 1
        weights[x] = Math.round((coordinate - left) * 256)
      }
    }
    componentX.push(indices)
    componentRightX.push(rightIndices)
    componentXWeights.push(weights)
  }
  return { componentX, componentRightX, componentWidths, componentXWeights, haloRows: blockSize }
}

const renderGrayRows = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  region: JpegRegion,
  rowStart: number,
  first: number,
  height: number,
  data: Uint8Array,
  plan: RenderPlan,
): void => {
  const luminance = jpeg.components[0]
  const luminancePlane = planes[0]
  if (!luminance || !luminancePlane) throw invalidInput('JPEG luminance component is missing')
  const luminanceWidth = plan.componentWidths[0] ?? 0
  const luminanceX = plan.componentX[0]
  if (!luminanceX) throw invalidInput('JPEG luminance render plan is missing')
  for (let row = 0; row < height; row += 1) {
    const sourceY = first + row - rowStart
    const luminanceY =
      plan.haloRows +
      Math.floor((sourceY * luminance.verticalSampling) / jpeg.maximumVerticalSampling)
    for (let x = 0; x < region.width; x += 1) {
      const y = byte(luminancePlane, luminanceY * luminanceWidth + (luminanceX[x] ?? 0))
      const target = (row * region.width + x) * 3
      data[target] = y
      data[target + 1] = y
      data[target + 2] = y
    }
  }
}

const renderRgbRows = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  region: JpegRegion,
  rowStart: number,
  first: number,
  height: number,
  data: Uint8Array,
  plan: RenderPlan,
): void => {
  const firstComponent = jpeg.components[0]
  const secondComponent = jpeg.components[1]
  const thirdComponent = jpeg.components[2]
  const firstPlane = planes[0]
  const secondPlane = planes[1]
  const thirdPlane = planes[2]
  if (
    !firstComponent ||
    !secondComponent ||
    !thirdComponent ||
    !firstPlane ||
    !secondPlane ||
    !thirdPlane
  ) {
    throw missingColorComponents()
  }
  const firstWidth = plan.componentWidths[0] ?? 0
  const secondWidth = plan.componentWidths[1] ?? 0
  const thirdWidth = plan.componentWidths[2] ?? 0
  const firstX = plan.componentX[0]
  const secondX = plan.componentX[1]
  const thirdX = plan.componentX[2]
  if (!firstX || !secondX || !thirdX) throw invalidInput('JPEG color render plan is missing')
  for (let row = 0; row < height; row += 1) {
    const sourceY = first + row - rowStart
    const firstY =
      plan.haloRows +
      Math.floor((sourceY * firstComponent.verticalSampling) / jpeg.maximumVerticalSampling)
    const secondY =
      plan.haloRows +
      Math.floor((sourceY * secondComponent.verticalSampling) / jpeg.maximumVerticalSampling)
    const thirdY =
      plan.haloRows +
      Math.floor((sourceY * thirdComponent.verticalSampling) / jpeg.maximumVerticalSampling)
    for (let x = 0; x < region.width; x += 1) {
      const firstSample = byte(firstPlane, firstY * firstWidth + (firstX[x] ?? 0))
      const secondSample = byte(secondPlane, secondY * secondWidth + (secondX[x] ?? 0))
      const thirdSample = byte(thirdPlane, thirdY * thirdWidth + (thirdX[x] ?? 0))
      const target = (row * region.width + x) * 3
      data[target] = firstSample
      data[target + 1] = secondSample
      data[target + 2] = thirdSample
    }
  }
}

const renderNativeComponentRows = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  region: JpegRegion,
  rowStart: number,
  first: number,
  height: number,
  data: Uint8Array,
  plan: RenderPlan,
  channels: number,
): void => {
  if (channels < 1 || channels > jpeg.components.length) {
    throw invalidInput('JPEG native component count is invalid')
  }
  for (let row = 0; row < height; row += 1) {
    const sourceY = first + row - rowStart
    for (let x = 0; x < region.width; x += 1) {
      const target = (row * region.width + x) * channels
      for (let sample = 0; sample < channels; sample += 1) {
        const component = jpeg.components[sample]
        const plane = planes[sample]
        const sampleX = plan.componentX[sample]
        const width = plan.componentWidths[sample] ?? 0
        if (!component || !plane || !sampleX) {
          throw invalidInput('JPEG native component storage is missing')
        }
        const sampleY =
          plan.haloRows +
          Math.floor((sourceY * component.verticalSampling) / jpeg.maximumVerticalSampling)
        data[target + sample] = byte(plane, sampleY * width + (sampleX[x] ?? 0))
      }
    }
  }
}

interface HalfWidthChromaPlan {
  readonly luminanceWidth: number
  readonly chromaWidth: number
  readonly halfHeight: boolean
  readonly haloRows: number
}

const createColorRenderPlan = (
  jpeg: RenderJpeg,
  region: JpegRegion,
  blockSize: number,
): RenderPlan | HalfWidthChromaPlan => {
  const [luminance, blueChroma, redChroma] = jpeg.components
  if (
    jpeg.colorTransform === 'ycbcr' &&
    luminance &&
    blueChroma &&
    redChroma &&
    luminance.horizontalSampling === jpeg.maximumHorizontalSampling &&
    luminance.verticalSampling === jpeg.maximumVerticalSampling &&
    blueChroma.horizontalSampling * 2 === jpeg.maximumHorizontalSampling &&
    (blueChroma.verticalSampling === jpeg.maximumVerticalSampling ||
      blueChroma.verticalSampling * 2 === jpeg.maximumVerticalSampling) &&
    redChroma.horizontalSampling === blueChroma.horizontalSampling &&
    redChroma.verticalSampling === blueChroma.verticalSampling
  ) {
    return {
      luminanceWidth: jpeg.mcusPerLine * luminance.horizontalSampling * blockSize,
      chromaWidth: jpeg.mcusPerLine * blueChroma.horizontalSampling * blockSize,
      halfHeight: blueChroma.verticalSampling !== jpeg.maximumVerticalSampling,
      haloRows: blockSize,
    }
  }
  return createRenderPlan(jpeg, region, blockSize)
}

// Cb and Cr are already centered in [-128, 127]. These coefficients satisfy
// the original floor intervals for every byte triple (see jpeg-ycbcr.test).
// The largest product sum is bounded by 128 * (1443412 + 2995305) < 2^30.
// Shift before adding integer Y, then saturate on store. For nonnegative
// values floor matches the old truncation and all negative values clamp to 0.
export const writeYcbcrPixel = (
  data: Uint8ClampedArray,
  target: number,
  y: number,
  cb: number,
  cr: number,
): void => {
  data[target] = y + ((11485 * cr) >> 13)
  data[target + 1] = y + ((-1443412 * cb - 2995305 * cr) >> 22)
  data[target + 2] = y + ((3629 * cb) >> 11)
}

// Keep the numerical loop independent of the short-lived JPEG region and render plan.
const renderHalfWidthChromaRows = (
  planes: readonly Uint8Array[],
  startX: number,
  width: number,
  firstLocalY: number,
  height: number,
  output: Uint8Array,
  luminanceWidth: number,
  chromaWidth: number,
  halfHeight: boolean,
  haloRows: number,
): void => {
  const data = new Uint8ClampedArray(output.buffer, output.byteOffset, output.length)
  const [luminancePlane, blueChromaPlane, redChromaPlane] = planes
  if (!luminancePlane || !blueChromaPlane || !redChromaPlane) throw missingColorComponents()
  const chromaRowStep = halfHeight ? chromaWidth : 0
  // Adjacent output pixels interpolate the same two chroma columns in opposite ratios.
  // Keep the vertical sums unrounded until both dimensions have been interpolated.
  const endX = startX + width
  for (let row = 0; row < height; row++) {
    const localY = firstLocalY + row
    const lumaRow = (haloRows + localY) * luminanceWidth
    // 4:2:2 has one chroma row per luma row. Both interpolation taps use that row.
    const chromaY = halfHeight ? Math.floor((localY - 1) / 2) : localY
    const topRow = (haloRows + chromaY) * chromaWidth
    const bottomRow = topRow + chromaRowStep
    const bottomWeight = (localY & 1) === 0 ? 3 : 1
    const topWeight = 4 - bottomWeight

    // An even first x needs the preceding column. In the interior the odd and
    // following even x always use the same two columns, in opposite ratios.
    let column = startX >> 1
    let source = lumaRow + startX
    let target = row * width * 3
    let blueLeft =
      (blueChromaPlane[topRow + column] ?? 0) * topWeight +
      (blueChromaPlane[bottomRow + column] ?? 0) * bottomWeight
    let redLeft =
      (redChromaPlane[topRow + column] ?? 0) * topWeight +
      (redChromaPlane[bottomRow + column] ?? 0) * bottomWeight
    if ((startX & 1) === 0) {
      const previous = Math.max(0, column - 1)
      const bluePrevious =
        (blueChromaPlane[topRow + previous] ?? 0) * topWeight +
        (blueChromaPlane[bottomRow + previous] ?? 0) * bottomWeight
      const redPrevious =
        (redChromaPlane[topRow + previous] ?? 0) * topWeight +
        (redChromaPlane[bottomRow + previous] ?? 0) * bottomWeight
      writeYcbcrPixel(
        data,
        target,
        luminancePlane[source] ?? 0,
        ((3 * blueLeft + bluePrevious + 8) >> 4) - 128,
        ((3 * redLeft + redPrevious + 8) >> 4) - 128,
      )
      source++
      target += 3
    }
    const end = lumaRow + endX
    for (; source + 1 < end; source += 2, target += 6) {
      column++
      const blueRight =
        (blueChromaPlane[topRow + column] ?? 0) * topWeight +
        (blueChromaPlane[bottomRow + column] ?? 0) * bottomWeight
      const redRight =
        (redChromaPlane[topRow + column] ?? 0) * topWeight +
        (redChromaPlane[bottomRow + column] ?? 0) * bottomWeight
      writeYcbcrPixel(
        data,
        target,
        luminancePlane[source] ?? 0,
        ((3 * blueLeft + blueRight + 8) >> 4) - 128,
        ((3 * redLeft + redRight + 8) >> 4) - 128,
      )
      writeYcbcrPixel(
        data,
        target + 3,
        luminancePlane[source + 1] ?? 0,
        ((blueLeft + 3 * blueRight + 8) >> 4) - 128,
        ((redLeft + 3 * redRight + 8) >> 4) - 128,
      )
      blueLeft = blueRight
      redLeft = redRight
    }
    // A final unpaired odd x can reach the padded right edge.
    if (source < end) {
      const last = Math.min(column + 1, chromaWidth - 1)
      const blueRight =
        (blueChromaPlane[topRow + last] ?? 0) * topWeight +
        (blueChromaPlane[bottomRow + last] ?? 0) * bottomWeight
      const redRight =
        (redChromaPlane[topRow + last] ?? 0) * topWeight +
        (redChromaPlane[bottomRow + last] ?? 0) * bottomWeight
      writeYcbcrPixel(
        data,
        target,
        luminancePlane[source] ?? 0,
        ((3 * blueLeft + blueRight + 8) >> 4) - 128,
        ((3 * redLeft + redRight + 8) >> 4) - 128,
      )
    }
  }
}

// The less common sampling layouts interpolate each plane independently.
// Round once after both dimensions, as in the half-width path.
const interpolateSample = (
  plane: Uint8Array,
  width: number,
  y: number,
  left: number,
  right: number,
  xWeight: number,
  yWeight: number,
): number => {
  const top = y * width
  const bottom = top + width
  const a = byte(plane, top + left) * (256 - xWeight) + byte(plane, top + right) * xWeight
  const b = byte(plane, bottom + left) * (256 - xWeight) + byte(plane, bottom + right) * xWeight
  return (a * (256 - yWeight) + b * yWeight + 32768) >> 16
}

const renderYcbcrRows = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  region: JpegRegion,
  rowStart: number,
  first: number,
  height: number,
  output: Uint8Array,
  plan: RenderPlan,
): void => {
  const data = new Uint8ClampedArray(output.buffer, output.byteOffset, output.length)
  const luminance = jpeg.components[0]
  const blueChroma = jpeg.components[1]
  const redChroma = jpeg.components[2]
  const luminancePlane = planes[0]
  const blueChromaPlane = planes[1]
  const redChromaPlane = planes[2]
  if (
    !luminance ||
    !blueChroma ||
    !redChroma ||
    !luminancePlane ||
    !blueChromaPlane ||
    !redChromaPlane
  ) {
    throw missingColorComponents()
  }
  const luminanceWidth = plan.componentWidths[0] ?? 0
  const blueChromaWidth = plan.componentWidths[1] ?? 0
  const redChromaWidth = plan.componentWidths[2] ?? 0
  const luminanceX = plan.componentX[0]
  const blueChromaX = plan.componentX[1]
  const redChromaX = plan.componentX[2]
  const luminanceRightX = plan.componentRightX[0]
  const blueChromaRightX = plan.componentRightX[1]
  const redChromaRightX = plan.componentRightX[2]
  const luminanceXWeights = plan.componentXWeights[0]
  const blueChromaXWeights = plan.componentXWeights[1]
  const redChromaXWeights = plan.componentXWeights[2]
  if (
    !luminanceX ||
    !blueChromaX ||
    !redChromaX ||
    !luminanceRightX ||
    !blueChromaRightX ||
    !redChromaRightX ||
    !luminanceXWeights ||
    !blueChromaXWeights ||
    !redChromaXWeights
  ) {
    throw invalidInput('JPEG color render plan is missing')
  }
  if (
    luminance.horizontalSampling === jpeg.maximumHorizontalSampling &&
    luminance.verticalSampling === jpeg.maximumVerticalSampling &&
    blueChroma.horizontalSampling === jpeg.maximumHorizontalSampling &&
    blueChroma.verticalSampling === jpeg.maximumVerticalSampling &&
    redChroma.horizontalSampling === jpeg.maximumHorizontalSampling &&
    redChroma.verticalSampling === jpeg.maximumVerticalSampling
  ) {
    // At 4:4:4 the three planes share the same stride and integer coordinates.
    let target = 0
    for (let row = 0; row < height; row += 1) {
      let source = (plan.haloRows + first + row - rowStart) * luminanceWidth + region.x
      const end = source + region.width
      for (; source < end; source++, target += 3) {
        const y = luminancePlane[source] ?? 0
        const cb = (blueChromaPlane[source] ?? 0) - 128
        const cr = (redChromaPlane[source] ?? 0) - 128
        writeYcbcrPixel(data, target, y, cb, cr)
      }
    }
    return
  }
  if (
    luminance.horizontalSampling === jpeg.maximumHorizontalSampling &&
    luminance.verticalSampling === jpeg.maximumVerticalSampling &&
    blueChroma.verticalSampling === jpeg.maximumVerticalSampling &&
    redChroma.verticalSampling === jpeg.maximumVerticalSampling
  ) {
    for (let row = 0; row < height; row += 1) {
      const sourceY = plan.haloRows + first + row - rowStart
      const lumaRow = sourceY * luminanceWidth
      const blueRow = sourceY * blueChromaWidth
      const redRow = sourceY * redChromaWidth
      for (let x = 0; x < region.width; x += 1) {
        const y = byte(luminancePlane, lumaRow + (luminanceX[x] ?? 0))
        const blueChromaXWeight = blueChromaXWeights[x] ?? 0
        const redChromaXWeight = redChromaXWeights[x] ?? 0
        const cb =
          ((byte(blueChromaPlane, blueRow + (blueChromaX[x] ?? 0)) * (256 - blueChromaXWeight) +
            byte(blueChromaPlane, blueRow + (blueChromaRightX[x] ?? 0)) * blueChromaXWeight +
            128) >>
            8) -
          128
        const cr =
          ((byte(redChromaPlane, redRow + (redChromaX[x] ?? 0)) * (256 - redChromaXWeight) +
            byte(redChromaPlane, redRow + (redChromaRightX[x] ?? 0)) * redChromaXWeight +
            128) >>
            8) -
          128
        const target = (row * region.width + x) * 3
        writeYcbcrPixel(data, target, y, cb, cr)
      }
    }
    return
  }
  if (
    luminance.horizontalSampling === jpeg.maximumHorizontalSampling &&
    luminance.verticalSampling === jpeg.maximumVerticalSampling
  ) {
    for (let row = 0; row < height; row += 1) {
      const outputY = first + row
      const lumaRow = (plan.haloRows + outputY - rowStart) * luminanceWidth
      const blueChromaPosition =
        ((outputY + 0.5) * blueChroma.verticalSampling) / jpeg.maximumVerticalSampling -
        0.5 -
        (rowStart * blueChroma.verticalSampling) / jpeg.maximumVerticalSampling +
        plan.haloRows
      const redChromaPosition =
        ((outputY + 0.5) * redChroma.verticalSampling) / jpeg.maximumVerticalSampling -
        0.5 -
        (rowStart * redChroma.verticalSampling) / jpeg.maximumVerticalSampling +
        plan.haloRows
      const blueChromaY = Math.floor(blueChromaPosition)
      const redChromaY = Math.floor(redChromaPosition)
      const blueChromaYWeight = Math.round((blueChromaPosition - blueChromaY) * 256)
      const redChromaYWeight = Math.round((redChromaPosition - redChromaY) * 256)
      for (let x = 0; x < region.width; x += 1) {
        const y = byte(luminancePlane, lumaRow + (luminanceX[x] ?? 0))
        const cb =
          interpolateSample(
            blueChromaPlane,
            blueChromaWidth,
            blueChromaY,
            blueChromaX[x] ?? 0,
            blueChromaRightX[x] ?? 0,
            blueChromaXWeights[x] ?? 0,
            blueChromaYWeight,
          ) - 128
        const cr =
          interpolateSample(
            redChromaPlane,
            redChromaWidth,
            redChromaY,
            redChromaX[x] ?? 0,
            redChromaRightX[x] ?? 0,
            redChromaXWeights[x] ?? 0,
            redChromaYWeight,
          ) - 128
        const target = (row * region.width + x) * 3
        writeYcbcrPixel(data, target, y, cb, cr)
      }
    }
    return
  }
  for (let row = 0; row < height; row += 1) {
    const outputY = first + row
    const luminancePosition =
      ((outputY + 0.5) * luminance.verticalSampling) / jpeg.maximumVerticalSampling -
      0.5 -
      (rowStart * luminance.verticalSampling) / jpeg.maximumVerticalSampling +
      plan.haloRows
    const blueChromaPosition =
      ((outputY + 0.5) * blueChroma.verticalSampling) / jpeg.maximumVerticalSampling -
      0.5 -
      (rowStart * blueChroma.verticalSampling) / jpeg.maximumVerticalSampling +
      plan.haloRows
    const redChromaPosition =
      ((outputY + 0.5) * redChroma.verticalSampling) / jpeg.maximumVerticalSampling -
      0.5 -
      (rowStart * redChroma.verticalSampling) / jpeg.maximumVerticalSampling +
      plan.haloRows
    const luminanceY = Math.floor(luminancePosition)
    const blueChromaY = Math.floor(blueChromaPosition)
    const redChromaY = Math.floor(redChromaPosition)
    const luminanceYWeight = Math.round((luminancePosition - luminanceY) * 256)
    const blueChromaYWeight = Math.round((blueChromaPosition - blueChromaY) * 256)
    const redChromaYWeight = Math.round((redChromaPosition - redChromaY) * 256)
    for (let x = 0; x < region.width; x += 1) {
      const y = interpolateSample(
        luminancePlane,
        luminanceWidth,
        luminanceY,
        luminanceX[x] ?? 0,
        luminanceRightX[x] ?? 0,
        luminanceXWeights[x] ?? 0,
        luminanceYWeight,
      )
      const cb =
        interpolateSample(
          blueChromaPlane,
          blueChromaWidth,
          blueChromaY,
          blueChromaX[x] ?? 0,
          blueChromaRightX[x] ?? 0,
          blueChromaXWeights[x] ?? 0,
          blueChromaYWeight,
        ) - 128
      const cr =
        interpolateSample(
          redChromaPlane,
          redChromaWidth,
          redChromaY,
          redChromaX[x] ?? 0,
          redChromaRightX[x] ?? 0,
          redChromaXWeights[x] ?? 0,
          redChromaYWeight,
        ) - 128
      const target = (row * region.width + x) * 3
      writeYcbcrPixel(data, target, y, cb, cr)
    }
  }
}

const renderFourComponentRows = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  region: JpegRegion,
  rowStart: number,
  first: number,
  height: number,
  data: Uint8Array,
  ycck: boolean,
  iccTransform: CmykIccTransform | undefined,
  plan: RenderPlan,
): void => {
  const firstComponent = jpeg.components[0]
  const secondComponent = jpeg.components[1]
  const thirdComponent = jpeg.components[2]
  const blackComponent = jpeg.components[3]
  const firstPlane = planes[0]
  const secondPlane = planes[1]
  const thirdPlane = planes[2]
  const blackPlane = planes[3]
  if (
    !firstComponent ||
    !secondComponent ||
    !thirdComponent ||
    !blackComponent ||
    !firstPlane ||
    !secondPlane ||
    !thirdPlane ||
    !blackPlane
  ) {
    throw invalidInput('JPEG CMYK components are missing')
  }
  const firstWidth = plan.componentWidths[0] ?? 0
  const secondWidth = plan.componentWidths[1] ?? 0
  const thirdWidth = plan.componentWidths[2] ?? 0
  const blackWidth = plan.componentWidths[3] ?? 0
  const firstX = plan.componentX[0]
  const secondX = plan.componentX[1]
  const thirdX = plan.componentX[2]
  const blackX = plan.componentX[3]
  if (!firstX || !secondX || !thirdX || !blackX) {
    throw invalidInput('JPEG CMYK render plan is missing')
  }
  for (let row = 0; row < height; row += 1) {
    const sourceY = first + row - rowStart
    const firstY =
      plan.haloRows +
      Math.floor((sourceY * firstComponent.verticalSampling) / jpeg.maximumVerticalSampling)
    const secondY =
      plan.haloRows +
      Math.floor((sourceY * secondComponent.verticalSampling) / jpeg.maximumVerticalSampling)
    const thirdY =
      plan.haloRows +
      Math.floor((sourceY * thirdComponent.verticalSampling) / jpeg.maximumVerticalSampling)
    const blackY =
      plan.haloRows +
      Math.floor((sourceY * blackComponent.verticalSampling) / jpeg.maximumVerticalSampling)
    for (let x = 0; x < region.width; x += 1) {
      const firstSample = byte(firstPlane, firstY * firstWidth + (firstX[x] ?? 0))
      const secondSample = byte(secondPlane, secondY * secondWidth + (secondX[x] ?? 0))
      const thirdSample = byte(thirdPlane, thirdY * thirdWidth + (thirdX[x] ?? 0))
      const black = byte(blackPlane, blackY * blackWidth + (blackX[x] ?? 0))
      const target = (row * region.width + x) * 3
      if (ycck) {
        const cb = secondSample - 128
        const cr = thirdSample - 128
        const cyan = clamp(firstSample + 1.402 * cr) | 0
        const magenta = clamp(firstSample - 0.3441363 * cb - 0.71413636 * cr) | 0
        const yellow = clamp(firstSample + 1.772 * cb) | 0
        if (iccTransform) {
          writeCmykIcc(iccTransform, cyan, magenta, yellow, 255 - black, data, target)
        } else {
          data[target] = Math.round(((255 - cyan) * black) / 255)
          data[target + 1] = Math.round(((255 - magenta) * black) / 255)
          data[target + 2] = Math.round(((255 - yellow) * black) / 255)
        }
      } else if (iccTransform) {
        writeCmykIcc(
          iccTransform,
          255 - firstSample,
          255 - secondSample,
          255 - thirdSample,
          255 - black,
          data,
          target,
        )
      } else {
        data[target] = Math.round((firstSample * black) / 255)
        data[target + 1] = Math.round((secondSample * black) / 255)
        data[target + 2] = Math.round((thirdSample * black) / 255)
      }
    }
  }
}

const renderRows = (
  jpeg: RenderJpeg,
  planes: readonly Uint8Array[],
  mcuRow: number,
  region: JpegRegion,
  plan: RenderPlan | HalfWidthChromaPlan,
  data: Uint8Array,
  blockSize: number,
  nativeChannels?: number,
): PixelBlock | undefined => {
  const rowStart = mcuRow * jpeg.maximumVerticalSampling * blockSize
  const first = Math.max(region.y, rowStart)
  const last = Math.min(
    region.y + region.height,
    rowStart + jpeg.maximumVerticalSampling * blockSize,
  )
  if (first >= last) return undefined
  const height = last - first
  const bytesPerPixel = nativeChannels ?? 3
  const stride = region.width * bytesPerPixel

  if ('chromaWidth' in plan) {
    renderHalfWidthChromaRows(
      planes,
      region.x,
      region.width,
      first - rowStart,
      height,
      data,
      plan.luminanceWidth,
      plan.chromaWidth,
      plan.halfHeight,
      plan.haloRows,
    )
  } else if (nativeChannels !== undefined) {
    renderNativeComponentRows(
      jpeg,
      planes,
      region,
      rowStart,
      first,
      height,
      data,
      plan,
      nativeChannels,
    )
  } else if (jpeg.colorTransform === 'gray') {
    renderGrayRows(jpeg, planes, region, rowStart, first, height, data, plan)
  } else if (jpeg.colorTransform === 'rgb') {
    renderRgbRows(jpeg, planes, region, rowStart, first, height, data, plan)
  } else if (jpeg.colorTransform === 'ycbcr') {
    renderYcbcrRows(jpeg, planes, region, rowStart, first, height, data, plan)
  } else if (jpeg.colorTransform === 'components') {
    throw invalidInput('JPEG native component streams require the native sample decoder')
  } else {
    renderFourComponentRows(
      jpeg,
      planes,
      region,
      rowStart,
      first,
      height,
      data,
      jpeg.colorTransform === 'ycck',
      jpeg.iccTransform?.kind === 'cmyk' ? jpeg.iccTransform : undefined,
      plan,
    )
  }

  if (nativeChannels === undefined && jpeg.iccTransform?.kind === 'rgb') {
    applyRgbIcc(data, jpeg.iccTransform)
  }
  return {
    x: 0,
    y: first - region.y,
    width: region.width,
    height,
    stride,
    format: 'rgb8',
    data,
  }
}

// Keep just two MCU bands per scale. Each band needs its neighbor for chroma interpolation.
// A consumer may retain the RGB output until it explicitly releases it.
const createBandRenderer = (
  jpeg: RenderJpeg,
  region: JpegRegion,
  blockSize: number,
  nativeChannels?: number,
) => {
  const plan =
    nativeChannels === undefined
      ? createColorRenderPlan(jpeg, region, blockSize)
      : createRenderPlan(jpeg, region, blockSize)
  const recycled: Uint8Array[] = []
  const bytes = region.width * (nativeChannels ?? 3) * jpeg.maximumVerticalSampling * blockSize
  let pending: Uint8Array[] | undefined
  let pendingRow = -1
  const renderer = {
    planes: componentPlanes(jpeg, blockSize),
    advance(row?: number): PixelBlock | undefined {
      const previous = pending
      const previousRow = pendingRow
      if (row === undefined) {
        if (!previous) return
        replicateBottomHalo(jpeg, previous, blockSize)
      } else {
        if (previous) linkPlaneHalos(jpeg, previous, renderer.planes, blockSize)
        else if (row === 0) replicateTopHalo(jpeg, renderer.planes, blockSize)
        pending = renderer.planes
        pendingRow = row
        renderer.planes = previous ?? componentPlanes(jpeg, blockSize)
      }
      if (!previous) return
      const data = recycled.pop() ?? new Uint8Array(bytes)
      const output = renderRows(
        jpeg,
        previous,
        previousRow,
        region,
        plan,
        data,
        blockSize,
        nativeChannels,
      )
      if (row !== undefined) for (const plane of previous) plane.fill(0)
      if (!output) {
        recycled.push(data)
        return
      }
      let released = false
      return {
        ...output,
        release() {
          if (released) return
          released = true
          recycled.push(data)
        },
      }
    },
  }
  return renderer
}

export const decodeBaselineJpeg = async function* (
  jpeg: BaselineJpeg,
  region: JpegRegion,
  scaleDenominator: JpegScaleDenominator = 1,
  metrics?: JpegDecodeMetrics,
  tolerantDecoding = false,
  nativeChannels?: number,
  additionalScales?: readonly JpegScaleDenominator[],
): AsyncGenerator<PixelBlock> {
  const blockSize = outputSizeForScale(scaleDenominator)
  const mcuWidth = jpeg.maximumHorizontalSampling * blockSize
  const mcuHeight = jpeg.maximumVerticalSampling * blockSize
  const firstMcuColumn = Math.floor(region.x / mcuWidth)
  const lastMcuColumn = Math.floor((region.x + region.width - 1) / mcuWidth)
  const firstMcuRow = Math.floor(region.y / mcuHeight)
  const lastMcuRow = Math.floor((region.y + region.height - 1) / mcuHeight)
  const reconstructFirstColumn = Math.max(0, firstMcuColumn - 1)
  const reconstructLastColumn = Math.min(jpeg.mcusPerLine - 1, lastMcuColumn + 1)
  const reconstructFirstRow = Math.max(0, firstMcuRow - 1)
  const reconstructLastRow = Math.min(jpeg.mcusPerColumn - 1, lastMcuRow + 1)
  const scaledWidth = Math.ceil(jpeg.width / scaleDenominator)
  const scaledHeight = Math.ceil(jpeg.height / scaleDenominator)
  const cropped =
    region.x !== 0 ||
    region.y !== 0 ||
    region.width !== scaledWidth ||
    region.height !== scaledHeight
  const targetMcu = reconstructFirstRow * jpeg.mcusPerLine + reconstructFirstColumn
  const entropyIndex =
    cropped && jpeg.source
      ? await indexJpegEntropy(
          jpeg.source,
          jpeg.scanOffset,
          jpeg.restartInterval,
          jpeg.restartInterval > 0
            ? Math.ceil((jpeg.mcusPerLine * jpeg.mcusPerColumn - 1) / jpeg.restartInterval)
            : 0,
          targetMcu,
          tolerantDecoding,
        )
      : undefined
  const restartPoint = entropyIndex?.restart
  const initialMcu = restartPoint?.mcu ?? 0
  let nextRestartMcu =
    jpeg.restartInterval > 0 ? initialMcu + jpeg.restartInterval : Number.MAX_SAFE_INTEGER
  let restart = restartPoint ? restartPoint.marker - 0xd0 + 1 : 0
  const reader = jpeg.source
    ? new JpegEntropyReader(jpeg.source, restartPoint?.offset ?? jpeg.scanOffset, tolerantDecoding)
    : jpeg.memoryReader?.(tolerantDecoding)
  if (!reader) throw invalidInput('JPEG entropy source is missing')
  const predictors = new Int32Array(jpeg.components.length)
  const coefficients = new Int32Array(64)
  const workspace = new Float64Array(64)
  const activeRowIndices = new Uint8Array(8)
  const scaledTables = scaleDenominator === 1 ? jpeg.components.map(prepareIdct) : undefined
  const inverseBlock = inverseDctForScale(scaleDenominator)
  const lastNeededZigZag = lastZigZagForScale(scaleDenominator)
  const renderer = createBandRenderer(jpeg, region, blockSize, nativeChannels)
  // The largest reconstruction retains every frequency needed by smaller IDCTs.
  const additional = additionalScales?.map((scale) => {
    if (scale <= scaleDenominator || jpeg.width % scale || jpeg.height % scale)
      throw invalidInput('Invalid JPEG variant scale')
    const size = outputSizeForScale(scale)
    const bounds = { x: 0, y: 0, width: jpeg.width / scale, height: jpeg.height / scale }
    return {
      size,
      inverse: inverseDctForScale(scale),
      renderer: createBandRenderer(jpeg, bounds, size),
    }
  })

  const totalMcus = jpeg.mcusPerLine * jpeg.mcusPerColumn
  if (metrics) {
    metrics.totalMcus = totalMcus
    metrics.entropyStartMcu = initialMcu
    metrics.entropyMcusDecoded = 0
    metrics.blocksReconstructed = 0
  }
  let entropyEnded = false
  for (let mcu = initialMcu; mcu < totalMcus; mcu += 1) {
    if (metrics) metrics.entropyMcusDecoded += 1
    const mcuRow = Math.floor(mcu / jpeg.mcusPerLine)
    const mcuColumn = mcu % jpeg.mcusPerLine
    const reconstruct =
      mcuRow >= reconstructFirstRow &&
      mcuRow <= reconstructLastRow &&
      mcuColumn >= reconstructFirstColumn &&
      mcuColumn <= reconstructLastColumn
    if (!entropyEnded && reader instanceof JpegEntropyReader && reader.available < 8_192) {
      await reader.refill()
    }
    if (mcu === nextRestartMcu) {
      const marker = reader.restart(restart)
      if (marker === 0xd9) {
        entropyEnded = true
        nextRestartMcu = Number.MAX_SAFE_INTEGER
      } else {
        restart = marker - 0xd0 + 1
        predictors.fill(0)
        nextRestartMcu += jpeg.restartInterval
      }
    }
    if (!entropyEnded) {
      let unexpectedRestart: JpegUnexpectedRestart | undefined
      try {
        for (let componentIndex = 0; componentIndex < jpeg.components.length; componentIndex += 1) {
          const component = jpeg.components[componentIndex]
          const plane = renderer.planes[componentIndex]
          if (!component || !plane) throw missingComponentStorage()
          const planeWidth = jpeg.mcusPerLine * component.horizontalSampling * blockSize
          for (let blockY = 0; blockY < component.verticalSampling; blockY += 1) {
            for (let blockX = 0; blockX < component.horizontalSampling; blockX += 1) {
              const zigZagEnd = decodeBlockLimited(
                reader,
                component,
                byte(predictors, componentIndex),
                coefficients,
                reconstruct ? lastNeededZigZag : 0,
              )
              const dc = coefficients[0] ?? 0
              predictors[componentIndex] = dc
              if (reconstruct) {
                if (metrics) metrics.blocksReconstructed += 1
                if (additional) {
                  for (const extra of additional) {
                    const target = extra.renderer.planes[componentIndex]
                    if (!target) throw missingComponentStorage()
                    extra.inverse(
                      coefficients,
                      component.quantization,
                      workspace,
                      activeRowIndices,
                      undefined,
                      target,
                      jpeg.mcusPerLine * component.horizontalSampling * extra.size,
                      mcuColumn * component.horizontalSampling + blockX,
                      blockY + 1,
                    )
                  }
                }
                if (zigZagEnd === 1) {
                  fillDcBlock(
                    dc,
                    component.quantization[0] ?? 0,
                    plane,
                    planeWidth,
                    mcuColumn * component.horizontalSampling + blockX,
                    blockY + 1,
                  )
                  continue
                }
                if (zigZagEnd <= 10) {
                  inverseDctLowFrequencies(
                    coefficients,
                    component.quantization,
                    plane,
                    planeWidth,
                    mcuColumn * component.horizontalSampling + blockX,
                    blockY + 1,
                  )
                  continue
                }
                inverseBlock(
                  coefficients,
                  component.quantization,
                  workspace,
                  activeRowIndices,
                  scaledTables?.[componentIndex],
                  plane,
                  planeWidth,
                  mcuColumn * component.horizontalSampling + blockX,
                  blockY + 1,
                )
              }
            }
          }
        }
      } catch (error) {
        if (!(error instanceof JpegUnexpectedRestart)) throw error
        unexpectedRestart = error
      }
      if (unexpectedRestart) {
        if (jpeg.restartInterval === 0) {
          throw invalidInput('JPEG restart marker has no restart interval')
        }
        restart = unexpectedRestart.marker - 0xd0 + 1
        predictors.fill(0)
        nextRestartMcu = mcu + 1 + jpeg.restartInterval
      }
    }
    if (mcuColumn !== jpeg.mcusPerLine - 1) continue
    if (mcuRow < reconstructFirstRow) continue
    const output = renderer.advance(mcuRow)
    if (output) yield output
    if (additional) {
      for (const extra of additional) {
        const band = extra.renderer.advance(mcuRow)
        if (band) yield band
      }
    }
    if (mcuRow > lastMcuRow) return
  }
  // Some sequential encoders terminate a complete DRI interval with its RST marker.
  const terminalRestart =
    !entropyEnded && jpeg.restartInterval > 0 && totalMcus % jpeg.restartInterval === 0
      ? 0xd0 + (restart & 7)
      : undefined
  await reader.finish(terminalRestart)
  const output = renderer.advance()
  if (output) yield output
  if (additional) {
    for (const extra of additional) {
      const band = extra.renderer.advance()
      if (band) yield band
    }
  }
}

export const decodeBaselineJpegNative = async (
  jpeg: BaselineJpeg,
  region: JpegRegion,
): Promise<Uint8Array> => {
  const channels = jpeg.components.length
  if (channels < 1) throw invalidInput('JPEG native decode requires at least one component')
  const output = new Uint8Array(region.width * region.height * channels)
  for await (const block of decodeBaselineJpeg(jpeg, region, 1, undefined, false, channels)) {
    const rowBytes = block.width * channels
    if (
      block.x !== 0 ||
      block.width !== region.width ||
      block.stride < rowBytes ||
      block.y < 0 ||
      block.height < 1 ||
      block.y + block.height > region.height
    ) {
      throw invalidInput('JPEG native decoder produced a malformed sample block')
    }
    for (let row = 0; row < block.height; row += 1) {
      const sourceStart = row * block.stride
      output.set(
        block.data.subarray(sourceStart, sourceStart + rowBytes),
        ((block.y + row) * region.width + block.x) * channels,
      )
    }
    block.release?.()
  }
  return output
}

interface ProgressiveFrameComponent extends RenderComponent {
  readonly id: number
  readonly quantizationId: number
  readonly blocksPerLine: number
  readonly blocksPerColumn: number
  readonly blocksPerLineForMcu: number
  readonly blocksPerColumnForMcu: number
  readonly coefficients: Int16Array
  readonly compact?: CompactAc
  readonly successiveBits: Int8Array
}

export interface JpegCoefficientRenderComponent extends RenderComponent {
  readonly coefficientStride?: number
  readonly blocksPerLineForMcu: number
  readonly quantization: Int32Array
  readonly coefficients: Int16Array
}

export interface JpegCoefficientRenderImage extends RenderJpeg {
  readonly width: number
  readonly height: number
  readonly components: readonly JpegCoefficientRenderComponent[]
  readonly mcusPerColumn: number
}

interface ProgressiveComponent extends ProgressiveFrameComponent {
  readonly coefficientStride?: number
  readonly quantization: Int32Array
}

export interface ProgressiveJpeg extends RenderJpeg {
  readonly width: number
  readonly height: number
  readonly components: readonly ProgressiveComponent[]
  readonly mcusPerColumn: number
  readonly progressive: boolean
  readonly restartInterval: number
  readonly scans: readonly JpegCoefficientScan[]
}

export interface JpegCoefficientScanComponent {
  readonly component: number
  readonly id: number
  readonly dcTable: number
  readonly acTable: number
}

export interface JpegCoefficientScan {
  readonly components: readonly JpegCoefficientScanComponent[]
  readonly spectralStart: number
  readonly spectralEnd: number
  readonly successiveHigh: number
  readonly successiveLow: number
}

interface ProgressiveScanComponent {
  readonly component: ProgressiveFrameComponent
  readonly componentIndex: number
  readonly dcTable?: HuffmanTable
  readonly acTable?: HuffmanTable
  readonly dcTableId: number
  readonly acTableId: number
}

interface ProgressiveScan {
  readonly components: readonly ProgressiveScanComponent[]
  readonly spectralStart: number
  readonly spectralEnd: number
  readonly successiveHigh: number
  readonly successiveLow: number
}

const coefficientScan = (scan: ProgressiveScan): JpegCoefficientScan =>
  Object.freeze({
    components: Object.freeze(
      scan.components.map(({ component, componentIndex, dcTableId, acTableId }) =>
        Object.freeze({
          component: componentIndex,
          id: component.id,
          dcTable: dcTableId,
          acTable: acTableId,
        }),
      ),
    ),
    spectralStart: scan.spectralStart,
    spectralEnd: scan.spectralEnd,
    successiveHigh: scan.successiveHigh,
    successiveLow: scan.successiveLow,
  })

interface ProgressiveState {
  eobRun: number
}

const coefficientOffset = (
  component: Readonly<{ readonly blocksPerLineForMcu: number }>,
  blockX: number,
  blockY: number,
): number => (blockY * component.blocksPerLineForMcu + blockX) * 64

const setCoefficient = (coefficients: Int16Array, index: number, value: number): void => {
  if (value < -32_768 || value > 32_767) throw coefficientOverflow()
  coefficients[index] = value
}

const decodeProgressiveDcFirst = (
  reader: JpegBitReader,
  selected: ProgressiveScanComponent,
  predictors: Int32Array,
  blockOffset: number,
  successiveLow: number,
): void => {
  if (!selected.dcTable) throw invalidInput('Progressive JPEG DC table is missing')
  const length = decodeHuffman(reader, selected.dcTable)
  if (length > 11) throw invalidInput('Progressive JPEG DC coefficient is invalid')
  const predictor = (predictors[selected.componentIndex] ?? 0) + reader.receiveAndExtend(length)
  predictors[selected.componentIndex] = predictor
  setCoefficient(selected.component.coefficients, blockOffset, predictor * (1 << successiveLow))
}

const decodeProgressiveDcRefinement = (
  reader: JpegBitReader,
  component: ProgressiveFrameComponent,
  blockOffset: number,
  successiveLow: number,
): void => {
  if (reader.readBit() === 0) return
  const value = component.coefficients[blockOffset] ?? 0
  setCoefficient(component.coefficients, blockOffset, value | (1 << successiveLow))
}

// Positions outside the reduced IDCT still participate in run lengths and
// consume correction bits. Map those positions to -1 and track occupancy in
// scan order. The scanner keeps using logical offsets in units of 64.
interface CompactAc {
  readonly stride: number
  readonly blockLength: number
  readonly positions: Int8Array
  readonly nonzero: Uint32Array
  // Only -32768 can overflow on a subsequent correction after a valid first
  // scan. Remember those positions even when their magnitudes are discarded.
  minimum?: Uint32Array
}

const storeCompactAc = (
  component: ProgressiveFrameComponent,
  compact: CompactAc,
  blockOffset: number,
  spectral: number,
  value: number,
): void => {
  const block = blockOffset / 64
  const word = block * 2 + (spectral >> 5)
  const flag = 0x80000000 >>> spectral
  compact.nonzero[word] = (compact.nonzero[word] ?? 0) | flag
  const position = compact.positions[spectral] ?? -1
  if (position >= 0) {
    setCoefficient(component.coefficients, block * compact.blockLength + position, value)
  } else if (value < -32768 || value > 32767) {
    throw coefficientOverflow()
  } else if (value === -32768) {
    compact.minimum ??= new Uint32Array(compact.nonzero.length)
    compact.minimum[word] = (compact.minimum[word] ?? 0) | flag
  }
}

const refineCompactAc = (
  reader: JpegBitReader,
  selected: ProgressiveScanComponent,
  compact: CompactAc,
  blockOffset: number,
  scan: ProgressiveScan,
  state: ProgressiveState,
): void => {
  if (!selected.acTable) throw missingAcTable()
  const bit = 1 << scan.successiveLow
  const coefficients = selected.component.coefficients
  const block = blockOffset / 64
  const word = block * 2
  // Scan order runs from the most significant bit down. Only coefficients
  // present before this scan need correction bits.
  let low = compact.nonzero[word] ?? 0
  let high = compact.nonzero[word + 1] ?? 0
  let spectral = scan.spectralStart
  if (spectral < 32) low &= 0xffffffff >>> spectral
  else {
    low = 0
    high &= 0xffffffff >>> spectral
  }
  let next = low ? Math.clz32(low) : 32 + Math.clz32(high)
  while (spectral <= scan.spectralEnd) {
    let zeroes = 64
    let newValue = 0
    if (state.eobRun === 0) {
      const symbol = decodeHuffman(reader, selected.acTable)
      const length = symbol & 15
      zeroes = symbol >>> 4
      if (length === 1) {
        newValue = reader.readBit() === 1 ? bit : -bit
      } else if (length !== 0) {
        throw invalidInput('Progressive JPEG AC refinement coefficient is invalid')
      } else if (zeroes === 15) {
        zeroes = 16
      } else {
        state.eobRun = (1 << zeroes) + reader.readBits(zeroes)
        zeroes = 64
      }
    }
    // A ZRL ends immediately after the sixteenth zero. A new value
    // instead skips existing nonzeros until the next empty slot.
    let target = spectral + zeroes
    while (next <= scan.spectralEnd && (next < target || (next === target && newValue !== 0))) {
      if (reader.readBit() !== 0) {
        const position = compact.positions[next] ?? -1
        if (position >= 0) {
          const index = block * compact.blockLength + position
          const value = coefficients[index] ?? 0
          setCoefficient(coefficients, index, value + (value > 0 ? bit : -bit))
        } else if (((compact.minimum?.[word + (next >> 5)] ?? 0) & (0x80000000 >>> next)) !== 0) {
          throw coefficientOverflow()
        }
      }
      if (low) low ^= 0x80000000 >>> next
      else high ^= 0x80000000 >>> next
      next = low ? Math.clz32(low) : 32 + Math.clz32(high)
      target += 1
    }
    spectral = target
    if (newValue !== 0) {
      if (spectral > scan.spectralEnd)
        throw invalidInput('Progressive JPEG AC refinement exceeds its spectral band')
      storeCompactAc(selected.component, compact, blockOffset, spectral, newValue)
      spectral += 1
    }
  }
  if (state.eobRun > 0) state.eobRun -= 1
}

const decodeProgressiveAcFirst = (
  reader: JpegBitReader,
  selected: ProgressiveScanComponent,
  blockOffset: number,
  scan: ProgressiveScan,
  state: ProgressiveState,
): void => {
  if (!selected.acTable) throw missingAcTable()
  if (state.eobRun > 0) {
    state.eobRun -= 1
    return
  }
  let spectral = scan.spectralStart
  while (spectral <= scan.spectralEnd) {
    const packed = reader.readAcPrefix(selected.acTable.packedAc)
    const symbol = packed === 0 ? decodeHuffman(reader, selected.acTable) : (packed >>> 4) & 255
    const zeroes = symbol >>> 4
    const length = symbol & 15
    if (length === 0) {
      if (zeroes === 15) {
        spectral += 16
        continue
      }
      state.eobRun = (1 << zeroes) + reader.readBits(zeroes) - 1
      return
    }
    if (length > 10) throw invalidInput('Progressive JPEG AC coefficient is invalid')
    spectral += zeroes
    if (spectral > scan.spectralEnd)
      throw invalidInput('Progressive JPEG AC coefficient exceeds its spectral band')
    const amplitude = packed >> 12
    const value =
      (amplitude === 0 ? reader.receiveAndExtend(length) : amplitude) * (1 << scan.successiveLow)
    const compact = selected.component.compact
    if (compact) storeCompactAc(selected.component, compact, blockOffset, spectral, value)
    else
      setCoefficient(selected.component.coefficients, blockOffset + (zigZag[spectral] ?? 0), value)
    spectral += 1
  }
}

const refineNonzeroCoefficient = (
  reader: JpegBitReader,
  coefficients: Int16Array,
  index: number,
  bit: number,
  value: number,
): void => {
  // Scan order validation ensures this magnitude bit has not yet been set.
  // A sign mask of -1 negates the correction for a negative coefficient.
  const correction = reader.readBit() * bit
  const sign = value >> 31
  setCoefficient(coefficients, index, value + ((correction ^ sign) - sign))
}

const decodeProgressiveAcRefinement = (
  reader: JpegBitReader,
  selected: ProgressiveScanComponent,
  blockOffset: number,
  scan: ProgressiveScan,
  state: ProgressiveState,
): void => {
  if (!selected.acTable) throw missingAcTable()
  const coefficients = selected.component.coefficients
  const bit = 1 << scan.successiveLow
  let spectral = scan.spectralStart

  if (state.eobRun > 0) {
    for (; spectral <= scan.spectralEnd; spectral += 1) {
      const target = blockOffset + (zigZag[spectral] ?? 0)
      const value = coefficients[target] ?? 0
      if (value !== 0) refineNonzeroCoefficient(reader, coefficients, target, bit, value)
    }
    state.eobRun -= 1
    return
  }

  while (spectral <= scan.spectralEnd) {
    const packed = reader.readAcPrefix(selected.acTable.packedAc)
    const symbol = packed === 0 ? decodeHuffman(reader, selected.acTable) : (packed >>> 4) & 255
    let zeroes = symbol >>> 4
    const length = symbol & 15
    if (length === 0) {
      if (zeroes !== 15) {
        state.eobRun = (1 << zeroes) + reader.readBits(zeroes) - 1
        for (; spectral <= scan.spectralEnd; spectral += 1) {
          const target = blockOffset + (zigZag[spectral] ?? 0)
          const value = coefficients[target] ?? 0
          if (value !== 0) refineNonzeroCoefficient(reader, coefficients, target, bit, value)
        }
        return
      }
      zeroes = 16
      while (spectral <= scan.spectralEnd && zeroes > 0) {
        const target = blockOffset + (zigZag[spectral] ?? 0)
        const value = coefficients[target] ?? 0
        if (value !== 0) {
          refineNonzeroCoefficient(reader, coefficients, target, bit, value)
        } else {
          zeroes -= 1
        }
        spectral += 1
      }
      continue
    }
    if (length !== 1) throw invalidInput('Progressive JPEG AC refinement coefficient is invalid')
    const amplitude = packed >> 12
    const newCoefficient = (amplitude === 0 ? reader.receiveAndExtend(1) : amplitude) * bit

    while (spectral <= scan.spectralEnd) {
      const target = blockOffset + (zigZag[spectral] ?? 0)
      const value = coefficients[target] ?? 0
      if (value !== 0) {
        refineNonzeroCoefficient(reader, coefficients, target, bit, value)
      } else {
        if (zeroes === 0) break
        zeroes -= 1
      }
      spectral += 1
    }
    if (spectral > scan.spectralEnd)
      throw invalidInput('Progressive JPEG AC refinement exceeds its spectral band')
    setCoefficient(coefficients, blockOffset + (zigZag[spectral] ?? 0), newCoefficient)
    spectral += 1
  }
}

const validateProgressiveScan = (scan: ProgressiveScan): void => {
  const { spectralStart, spectralEnd, successiveHigh, successiveLow } = scan
  if (
    spectralStart > spectralEnd ||
    spectralEnd > 63 ||
    successiveHigh > 13 ||
    successiveLow > 13 ||
    (successiveHigh !== 0 && successiveHigh !== successiveLow + 1)
  ) {
    throw invalidInput('Progressive JPEG scan parameters are invalid')
  }
  if (spectralStart === 0 && spectralEnd !== 0)
    throw invalidInput('Progressive JPEG DC scan must contain only coefficient zero')
  if (spectralStart > 0 && scan.components.length !== 1)
    throw invalidInput('Progressive JPEG AC scan must contain one component')

  for (const selected of scan.components) {
    const progression = selected.component.successiveBits
    for (let spectral = spectralStart; spectral <= spectralEnd; spectral += 1) {
      const previous = progression[spectral] ?? -1
      if (
        (successiveHigh === 0 && previous !== -1) ||
        (successiveHigh !== 0 && previous !== successiveHigh)
      ) {
        throw invalidInput('Progressive JPEG scan order is invalid')
      }
      progression[spectral] = successiveLow
    }
  }
}

const decodeProgressiveScan = (
  data: Uint8Array,
  offset: number,
  scan: ProgressiveScan,
  mcusPerLine: number,
  mcusPerColumn: number,
  restartInterval: number,
): number => {
  validateProgressiveScan(scan)
  const reader = new EntropyReader(data, offset)
  const predictors = new Int32Array(
    Math.max(...scan.components.map((selected) => selected.componentIndex)) + 1,
  )
  const state: ProgressiveState = { eobRun: 0 }
  const single = scan.components.length === 1 ? scan.components[0] : undefined
  const scanMcusPerLine = single ? single.component.blocksPerLine : mcusPerLine
  const scanMcusPerColumn = single ? single.component.blocksPerColumn : mcusPerColumn
  let mcu = 0
  let restart = 0

  for (let mcuY = 0; mcuY < scanMcusPerColumn; mcuY += 1) {
    for (let mcuX = 0; mcuX < scanMcusPerLine; mcuX += 1) {
      if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
        reader.restart(restart)
        restart += 1
        predictors.fill(0)
        state.eobRun = 0
      }
      for (const selected of scan.components) {
        const blocksWide = single ? 1 : selected.component.horizontalSampling
        const blocksHigh = single ? 1 : selected.component.verticalSampling
        for (let blockY = 0; blockY < blocksHigh; blockY += 1) {
          for (let blockX = 0; blockX < blocksWide; blockX += 1) {
            const x = single ? mcuX : mcuX * blocksWide + blockX
            const y = single ? mcuY : mcuY * blocksHigh + blockY
            const target = coefficientOffset(selected.component, x, y)
            if (scan.spectralStart === 0) {
              if (scan.successiveHigh === 0) {
                decodeProgressiveDcFirst(reader, selected, predictors, target, scan.successiveLow)
              } else {
                decodeProgressiveDcRefinement(
                  reader,
                  selected.component,
                  target,
                  scan.successiveLow,
                )
              }
            } else if (scan.successiveHigh === 0) {
              decodeProgressiveAcFirst(reader, selected, target, scan, state)
            } else {
              decodeProgressiveAcRefinement(reader, selected, target, scan, state)
            }
          }
        }
      }
      mcu += 1
    }
  }
  return reader.scanEnd()
}

const progressiveFrameComponents = (
  frame: ParsedFrame,
  maximumHorizontalSampling: number,
  maximumVerticalSampling: number,
  mcusPerLine: number,
  mcusPerColumn: number,
  maximumCoefficientBytes = Number.MAX_SAFE_INTEGER,
  scale: JpegScaleDenominator = 1,
): ProgressiveFrameComponent[] => {
  // Keep the same acceptance limit as full reconstruction, including
  // the worst-case refinement masks for a reduced decode.
  let coefficientBytes = 0n
  for (const component of frame.components) {
    coefficientBytes +=
      BigInt(mcusPerLine) *
      BigInt(component.horizontalSampling) *
      BigInt(mcusPerColumn) *
      BigInt(component.verticalSampling) *
      64n *
      2n
  }
  if (coefficientBytes > BigInt(maximumCoefficientBytes)) {
    throw limitExceeded(
      `JPEG coefficient storage is ${coefficientBytes} bytes; limit is ${maximumCoefficientBytes}`,
    )
  }
  const stride = outputSizeForScale(scale)
  const blockLength = stride * stride
  const positions =
    scale === 1
      ? undefined
      : Int8Array.from(zigZag, (index) => {
          const x = index & 7
          const y = index >> 3
          return x < stride && y < stride ? y * stride + x : -1
        })
  return frame.components.map((component) => {
    const blocksPerLine = Math.ceil(
      (Math.ceil(frame.width / 8) * component.horizontalSampling) / maximumHorizontalSampling,
    )
    const blocksPerColumn = Math.ceil(
      (Math.ceil(frame.height / 8) * component.verticalSampling) / maximumVerticalSampling,
    )
    const blocksPerLineForMcu = mcusPerLine * component.horizontalSampling
    const blocksPerColumnForMcu = mcusPerColumn * component.verticalSampling
    const blocks = blocksPerLineForMcu * blocksPerColumnForMcu
    const successiveBits = new Int8Array(64)
    successiveBits.fill(-1)
    return {
      ...component,
      blocksPerLine,
      blocksPerColumn,
      blocksPerLineForMcu,
      blocksPerColumnForMcu,
      coefficients: new Int16Array(blocks * blockLength),
      ...(positions && {
        compact: { stride, blockLength, positions, nonzero: new Uint32Array(blocks * 2) },
      }),
      successiveBits,
    }
  })
}

export const parseProgressiveJpeg = (
  data: Uint8Array,
  validateDimensions: (width: number, height: number) => void,
  applyIcc = true,
): ProgressiveJpeg | undefined => {
  if (data.byteLength < 4 || readUint16(data, 0) !== 0xffd8)
    throw invalidInput('JPEG start marker is missing')
  const quantizationTables = new Map<number, Int32Array>()
  const dcTables = new Map<number, HuffmanTable>()
  const acTables = new Map<number, HuffmanTable>()
  let frame: ParsedFrame | undefined
  let adobeTransform: number | undefined
  const iccChunks: JpegIccChunk[] = []
  let components: ProgressiveFrameComponent[] | undefined
  let maximumHorizontalSampling = 1
  let maximumVerticalSampling = 1
  let mcusPerLine = 0
  let mcusPerColumn = 0
  let restartInterval = 0
  let sawScan = false
  const scans: JpegCoefficientScan[] = []
  let offset = 2

  while (offset < data.byteLength) {
    while (byte(data, offset) === 0xff) offset += 1
    if (offset >= data.byteLength) throw truncatedInput('JPEG marker is truncated')
    const marker = byte(data, offset)
    offset += 1
    if (marker === 0xd9) {
      if (!frame || !components || !sawScan)
        throw invalidInput('Progressive JPEG ended before image data')
      const outputComponents: ProgressiveComponent[] = components.map((component) => {
        const quantization = quantizationTables.get(component.quantizationId)
        if (!quantization)
          throw invalidInput('Progressive JPEG component references a missing quantization table')
        return { ...component, quantization }
      })
      const jpegColorTransform = colorTransform(frame, adobeTransform)
      const iccTransform = applyIcc ? createIccTransform(iccChunks, jpegColorTransform) : undefined
      return {
        width: frame.width,
        height: frame.height,
        components: outputComponents,
        colorTransform: jpegColorTransform,
        ...(iccTransform ? { iccTransform } : {}),
        maximumHorizontalSampling,
        maximumVerticalSampling,
        mcusPerLine,
        mcusPerColumn,
        progressive: true,
        restartInterval,
        scans: Object.freeze(scans),
      }
    }
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8))
      throw invalidInput('JPEG contains an unexpected standalone marker')
    const end = segmentEnd(data, offset)
    const start = offset + 2

    if (marker === 0xdb) parseQuantizationTables(data, start, end, quantizationTables)
    else if (marker === 0xc4) parseHuffmanTables(data, start, end, dcTables, acTables)
    else if (marker === 0xe2) {
      const chunk = parseJpegIccChunk(data, start, end)
      if (chunk) iccChunks.push(chunk)
    } else if (marker === 0xee) {
      adobeTransform = parseAdobeTransform(data, start, end) ?? adobeTransform
    } else if (marker === 0xc0 || marker === 0xc1) return undefined
    else if (isArithmeticFrameMarker(marker))
      throw unsupportedOperation('Arithmetic-coded JPEG images are unsupported')
    else if (marker === 0xc2) {
      if (frame) throw invalidInput('Progressive JPEG contains multiple frames')
      frame = parseFrame(data, start, end)
      validateDimensions(frame.width, frame.height)
      for (const component of frame.components) {
        maximumHorizontalSampling = Math.max(
          maximumHorizontalSampling,
          component.horizontalSampling,
        )
        maximumVerticalSampling = Math.max(maximumVerticalSampling, component.verticalSampling)
      }
      mcusPerLine = Math.ceil(frame.width / (8 * maximumHorizontalSampling))
      mcusPerColumn = Math.ceil(frame.height / (8 * maximumVerticalSampling))
      components = progressiveFrameComponents(
        frame,
        maximumHorizontalSampling,
        maximumVerticalSampling,
        mcusPerLine,
        mcusPerColumn,
      )
    } else if (marker === 0xdd) {
      if (end - start !== 2) throw invalidInput('JPEG restart interval is invalid')
      restartInterval = readUint16(data, start)
    } else if (marker === 0xda) {
      if (!frame || !components) throw invalidInput('JPEG scan appears before its frame')
      const selectorCount = byte(data, start)
      if (
        selectorCount < 1 ||
        selectorCount > components.length ||
        start + 1 + selectorCount * 2 + 3 !== end
      ) {
        throw invalidInput('Progressive JPEG scan header is invalid')
      }
      const selected: ProgressiveScanComponent[] = []
      const selectedIds = new Set<number>()
      for (let index = 0; index < selectorCount; index += 1) {
        const selectorOffset = start + 1 + index * 2
        const selectedId = byte(data, selectorOffset)
        if (selectedIds.has(selectedId))
          throw invalidInput('Progressive JPEG scan repeats a component')
        selectedIds.add(selectedId)
        const component = components.find((candidate) => candidate.id === selectedId)
        if (!component) throw unknownScanComponent()
        const componentIndex = components.indexOf(component)
        const tables = byte(data, selectorOffset + 1)
        const dcTable = dcTables.get(tables >>> 4)
        const acTable = acTables.get(tables & 15)
        selected.push({
          component,
          componentIndex,
          dcTableId: tables >>> 4,
          acTableId: tables & 15,
          ...(dcTable ? { dcTable } : {}),
          ...(acTable ? { acTable } : {}),
        })
      }
      const spectralOffset = start + 1 + selectorCount * 2
      const successive = byte(data, spectralOffset + 2)
      const scan: ProgressiveScan = {
        components: selected,
        spectralStart: byte(data, spectralOffset),
        spectralEnd: byte(data, spectralOffset + 1),
        successiveHigh: successive >>> 4,
        successiveLow: successive & 15,
      }
      scans.push(coefficientScan(scan))
      offset = decodeProgressiveScan(data, end, scan, mcusPerLine, mcusPerColumn, restartInterval)
      sawScan = true
      continue
    }
    offset = end
  }
  throw truncatedInput('Progressive JPEG is missing its end marker')
}

interface ProgressiveSourceScanResult {
  readonly offset: number
  readonly recovered: boolean
}

// AC scans contain one block per MCU. Stay in a synchronous loop until a
// row, restart interval or entropy-buffer refill requires the outer scanner.
const decodeProgressiveAcBlocks = (
  reader: JpegEntropyReader,
  selected: ProgressiveScanComponent,
  first: number,
  count: number,
  scan: ProgressiveScan,
  state: ProgressiveState,
): number => {
  const compact = selected.component.compact
  const end = first + 64 * count
  let offset = first
  if (scan.successiveHigh === 0) {
    do {
      decodeProgressiveAcFirst(reader, selected, offset, scan, state)
      offset += 64
    } while (offset < end && !reader.needsMcuRefill)
  } else if (compact) {
    do {
      refineCompactAc(reader, selected, compact, offset, scan, state)
      offset += 64
    } while (offset < end && !reader.needsMcuRefill)
  } else {
    do {
      decodeProgressiveAcRefinement(reader, selected, offset, scan, state)
      offset += 64
    } while (offset < end && !reader.needsMcuRefill)
  }
  return (offset - first) / 64
}

const decodeProgressiveSourceScan = async (
  reader: JpegEntropyReader,
  scan: ProgressiveScan,
  mcusPerLine: number,
  mcusPerColumn: number,
  restartInterval: number,
  tolerantDecoding = false,
): Promise<ProgressiveSourceScanResult> => {
  validateProgressiveScan(scan)
  const predictors = new Int32Array(
    Math.max(...scan.components.map((selected) => selected.componentIndex)) + 1,
  )
  const state: ProgressiveState = { eobRun: 0 }
  const single = scan.components.length === 1 ? scan.components[0] : undefined
  const scanMcusPerLine = single ? single.component.blocksPerLine : mcusPerLine
  const scanMcusPerColumn = single ? single.component.blocksPerColumn : mcusPerColumn
  let mcu = 0
  let restart = 0

  for (let mcuY = 0; mcuY < scanMcusPerColumn; mcuY += 1) {
    for (let mcuX = 0; mcuX < scanMcusPerLine; mcuX += 1) {
      if (reader.needsMcuRefill) await reader.refill()
      if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
        reader.restart(restart)
        restart += 1
        predictors.fill(0)
        state.eobRun = 0
      }
      try {
        if (single && scan.spectralStart > 0) {
          const rowRemaining = scanMcusPerLine - mcuX
          const count =
            restartInterval > 0
              ? Math.min(rowRemaining, restartInterval - (mcu % restartInterval))
              : rowRemaining
          const consumed = decodeProgressiveAcBlocks(
            reader,
            single,
            coefficientOffset(single.component, mcuX, mcuY),
            count,
            scan,
            state,
          )
          mcuX += consumed - 1
          mcu += consumed - 1
        } else {
          for (const selected of scan.components) {
            const blocksWide = single ? 1 : selected.component.horizontalSampling
            const blocksHigh = single ? 1 : selected.component.verticalSampling
            for (let blockY = 0; blockY < blocksHigh; blockY += 1) {
              for (let blockX = 0; blockX < blocksWide; blockX += 1) {
                const x = single ? mcuX : mcuX * blocksWide + blockX
                const y = single ? mcuY : mcuY * blocksHigh + blockY
                const offset = coefficientOffset(selected.component, x, y)
                const compact = selected.component.compact
                const target = compact ? (offset / 64) * compact.blockLength : offset
                if (scan.successiveHigh === 0) {
                  decodeProgressiveDcFirst(reader, selected, predictors, target, scan.successiveLow)
                } else {
                  decodeProgressiveDcRefinement(
                    reader,
                    selected.component,
                    target,
                    scan.successiveLow,
                  )
                }
              }
            }
          }
        }
      } catch (error) {
        if (
          !tolerantDecoding ||
          !(error instanceof JpegUnexpectedScanBoundary) ||
          (error.marker !== 0xc4 && error.marker !== 0xda && error.marker !== 0xd9)
        ) {
          throw error
        }
        return { offset: error.offset, recovered: true }
      }
      mcu += 1
    }
  }
  if (reader.available === 0) await reader.refill()
  return { offset: reader.scanEnd(), recovered: false }
}

const decodeSequentialSourceScan = async (
  source: ImageSource,
  offset: number,
  scan: ProgressiveScan,
  mcusPerLine: number,
  mcusPerColumn: number,
  restartInterval: number,
  quantizationTables: ReadonlyMap<number, Int32Array>,
): Promise<number> => {
  if (
    scan.spectralStart !== 0 ||
    scan.spectralEnd !== 63 ||
    scan.successiveHigh !== 0 ||
    scan.successiveLow !== 0
  ) {
    throw invalidInput('Sequential JPEG scan parameters are invalid')
  }
  const selectedComponents = scan.components.map((selected) => {
    const quantization = quantizationTables.get(selected.component.quantizationId)
    if (!quantization || !selected.dcTable || !selected.acTable) {
      throw invalidInput('Sequential JPEG scan references a missing coding table')
    }
    return {
      selected,
      decoder: {
        id: selected.component.id,
        horizontalSampling: selected.component.horizontalSampling,
        verticalSampling: selected.component.verticalSampling,
        quantization,
        dcTable: selected.dcTable,
        acTable: selected.acTable,
      } satisfies FrameComponent,
    }
  })
  const reader = new JpegEntropyReader(source, offset)
  const predictors = new Int32Array(
    Math.max(...scan.components.map((selected) => selected.componentIndex)) + 1,
  )
  const coefficients = new Int32Array(64)
  const single = selectedComponents.length === 1 ? selectedComponents[0] : undefined
  const scanMcusPerLine = single ? single.selected.component.blocksPerLine : mcusPerLine
  const scanMcusPerColumn = single ? single.selected.component.blocksPerColumn : mcusPerColumn
  let mcu = 0
  let restart = 0
  for (let mcuY = 0; mcuY < scanMcusPerColumn; mcuY += 1) {
    for (let mcuX = 0; mcuX < scanMcusPerLine; mcuX += 1) {
      if (reader.available < 8_192) await reader.refill()
      if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
        reader.restart(restart)
        restart += 1
        predictors.fill(0)
      }
      for (const entry of selectedComponents) {
        const blocksWide = single ? 1 : entry.selected.component.horizontalSampling
        const blocksHigh = single ? 1 : entry.selected.component.verticalSampling
        for (let blockY = 0; blockY < blocksHigh; blockY += 1) {
          for (let blockX = 0; blockX < blocksWide; blockX += 1) {
            const x = single ? mcuX : mcuX * blocksWide + blockX
            const y = single ? mcuY : mcuY * blocksHigh + blockY
            decodeBlock(
              reader,
              entry.decoder,
              predictors[entry.selected.componentIndex] ?? 0,
              coefficients,
            )
            predictors[entry.selected.componentIndex] = coefficients[0] ?? 0
            const target = coefficientOffset(entry.selected.component, x, y)
            for (let coefficient = 0; coefficient < 64; coefficient += 1) {
              setCoefficient(
                entry.selected.component.coefficients,
                target + coefficient,
                coefficients[coefficient] ?? 0,
              )
            }
          }
        }
      }
      mcu += 1
    }
  }
  if (reader.available === 0) await reader.refill()
  return reader.scanEnd()
}

export const parseCoefficientJpegSource = async (
  source: ImageSource,
  validateDimensions: (width: number, height: number) => void,
  applyIcc = true,
  maximumCoefficientBytes = Number.MAX_SAFE_INTEGER,
  tolerantDecoding = false,
  plannedScale?: DecodeScalePlan[typeof plannedDecodeScale],
  budget?: JpegFrameCheck,
): Promise<ProgressiveJpeg | undefined> => {
  let reader = new SourceReader(source)
  const signature = await reader.read(2)
  if (readUint16(signature, 0) !== 0xffd8) throw invalidInput('JPEG start marker is missing')
  const quantizationTables = new Map<number, Int32Array>()
  const dcTables = new Map<number, HuffmanTable>()
  const acTables = new Map<number, HuffmanTable>()
  let frame: ParsedFrame | undefined
  let progressive = false
  let adobeTransform: number | undefined
  const iccChunks: JpegIccChunk[] = []
  let components: ProgressiveFrameComponent[] | undefined
  let maximumHorizontalSampling = 1
  let maximumVerticalSampling = 1
  let mcusPerLine = 0
  let mcusPerColumn = 0
  let restartInterval = 0
  let scanCount = 0
  let progressiveReader: JpegEntropyReader | undefined
  let recoveredProgressiveScan = false
  const scans: JpegCoefficientScan[] = []
  const sequentialSeen = new Set<number>()

  while (reader.position < source.size) {
    const marker = await nextSourceMarker(reader, tolerantDecoding && scanCount > 0)
    if (marker === 0xd9) {
      if (!frame || !components || scanCount === 0) {
        throw invalidInput('JPEG ended before complete image data')
      }
      if (!progressive && sequentialSeen.size !== components.length) {
        throw invalidInput('Sequential JPEG is missing component scans')
      }
      const outputComponents: ProgressiveComponent[] = components.map((component) => {
        const quantization = quantizationTables.get(component.quantizationId)
        if (!quantization) {
          throw invalidInput('JPEG component references a missing quantization table')
        }
        // Drop both scan masks before emitting any pixels.
        const { compact, ...render } = component
        return { ...render, quantization, coefficientStride: compact?.stride ?? 8 }
      })
      const jpegColorTransform = colorTransform(frame, adobeTransform)
      let iccTransform: JpegIccTransform | undefined
      if (applyIcc) {
        try {
          iccTransform = createIccTransform(iccChunks, jpegColorTransform)
        } catch (error) {
          if (
            !recoveredProgressiveScan ||
            !(error instanceof ImageError) ||
            (error.code !== 'INVALID_INPUT' && error.code !== 'TRUNCATED_INPUT')
          ) {
            throw error
          }
        }
      }
      return {
        width: frame.width,
        height: frame.height,
        components: outputComponents,
        colorTransform: jpegColorTransform,
        ...(iccTransform ? { iccTransform } : {}),
        maximumHorizontalSampling,
        maximumVerticalSampling,
        mcusPerLine,
        mcusPerColumn,
        progressive,
        restartInterval,
        scans: Object.freeze(scans),
      }
    }
    const payload = await sourceSegment(reader)
    const end = payload.byteLength
    if (marker === 0xdb) parseQuantizationTables(payload, 0, end, quantizationTables)
    else if (marker === 0xc4) parseHuffmanTables(payload, 0, end, dcTables, acTables)
    else if (marker === 0xe2) {
      const chunk = parseJpegIccChunk(payload, 0, end, !!budget)
      if (chunk) iccChunks.push(chunk)
    } else if (marker === 0xee) {
      adobeTransform = parseAdobeTransform(payload, 0, end) ?? adobeTransform
    } else if (isArithmeticFrameMarker(marker)) {
      throw unsupportedOperation('Arithmetic-coded JPEG images are unsupported')
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (frame) throw invalidInput('JPEG contains multiple frames')
      progressive = marker === 0xc2
      frame = parseFrame(payload, 0, end)
      validateDimensions(frame.width, frame.height)
      for (const component of frame.components) {
        maximumHorizontalSampling = Math.max(
          maximumHorizontalSampling,
          component.horizontalSampling,
        )
        maximumVerticalSampling = Math.max(maximumVerticalSampling, component.verticalSampling)
      }
      mcusPerLine = Math.ceil(frame.width / (8 * maximumHorizontalSampling))
      mcusPerColumn = Math.ceil(frame.height / (8 * maximumVerticalSampling))
      if (budget) {
        budget.check({ ...frame, storage: progressive ? 'progressive' : 'sequential' })
        if (budget.inspectOnly) return undefined
      }
      components = progressiveFrameComponents(
        frame,
        maximumHorizontalSampling,
        maximumVerticalSampling,
        mcusPerLine,
        mcusPerColumn,
        maximumCoefficientBytes,
        progressive && plannedScale
          ? plannedScale(frame.width, frame.height, true, subsampling(frame.components))
          : 1,
      )
    } else if (marker >= 0xc3 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8) {
      return undefined
    } else if (marker === 0xdd) {
      if (end !== 2) throw invalidInput('JPEG restart interval is invalid')
      restartInterval = readUint16(payload, 0)
    } else if (marker === 0xda) {
      if (!frame || !components) throw invalidInput('JPEG scan appears before its frame')
      scanCount += 1
      if (scanCount > 1_024) throw invalidInput('JPEG scan count exceeds 1024')
      const selectorCount = byte(payload, 0)
      if (
        selectorCount < 1 ||
        selectorCount > components.length ||
        1 + selectorCount * 2 + 3 !== end
      ) {
        throw invalidInput('JPEG scan header is invalid')
      }
      const selected: ProgressiveScanComponent[] = []
      const selectedIds = new Set<number>()
      for (let index = 0; index < selectorCount; index += 1) {
        const selectorOffset = 1 + index * 2
        const selectedId = byte(payload, selectorOffset)
        if (selectedIds.has(selectedId)) throw invalidInput('JPEG scan repeats a component')
        if (!progressive && sequentialSeen.has(selectedId)) {
          throw invalidInput('Sequential JPEG repeats a component scan')
        }
        selectedIds.add(selectedId)
        const component = components.find((candidate) => candidate.id === selectedId)
        if (!component) throw unknownScanComponent()
        const componentIndex = components.indexOf(component)
        const tables = byte(payload, selectorOffset + 1)
        const dcTable = dcTables.get(tables >>> 4)
        const acTable = acTables.get(tables & 15)
        selected.push({
          component,
          componentIndex,
          dcTableId: tables >>> 4,
          acTableId: tables & 15,
          ...(dcTable ? { dcTable } : {}),
          ...(acTable ? { acTable } : {}),
        })
      }
      const spectralOffset = 1 + selectorCount * 2
      const successive = byte(payload, spectralOffset + 2)
      const scan: ProgressiveScan = {
        components: selected,
        spectralStart: byte(payload, spectralOffset),
        spectralEnd: byte(payload, spectralOffset + 1),
        successiveHigh: successive >>> 4,
        successiveLow: successive & 15,
      }
      scans.push(coefficientScan(scan))
      let nextOffset: number
      if (progressive) {
        if (progressiveReader) {
          progressiveReader.startScan(reader.position)
        } else {
          progressiveReader = new JpegEntropyReader(
            source,
            reader.position,
            false,
            tolerantDecoding,
          )
        }
        const result = await decodeProgressiveSourceScan(
          progressiveReader,
          scan,
          mcusPerLine,
          mcusPerColumn,
          restartInterval,
          tolerantDecoding,
        )
        nextOffset = result.offset
        recoveredProgressiveScan ||= result.recovered
      } else {
        nextOffset = await decodeSequentialSourceScan(
          source,
          reader.position,
          scan,
          mcusPerLine,
          mcusPerColumn,
          restartInterval,
          quantizationTables,
        )
      }
      if (!progressive) for (const id of selectedIds) sequentialSeen.add(id)
      reader = new SourceReader(source, nextOffset)
    }
  }
  throw truncatedInput('JPEG is missing its end marker')
}

export const decodeJpegCoefficientImage = async function* (
  jpeg: JpegCoefficientRenderImage,
  region: JpegRegion,
  scaleDenominator: JpegScaleDenominator = 1,
): AsyncGenerator<PixelBlock> {
  const coefficientStride = jpeg.components[0]?.coefficientStride ?? 8
  const blockLength = coefficientStride * coefficientStride
  if (outputSizeForScale(scaleDenominator) > coefficientStride)
    throw invalidInput('JPEG decoder requires a reduced scale')
  const workspace = new Float64Array(64)
  const activeRowIndices = new Uint8Array(8)
  const scaledTables = scaleDenominator === 1 ? jpeg.components.map(prepareIdct) : undefined
  const blockSize = outputSizeForScale(scaleDenominator)
  const inverseBlock = inverseDctForScale(scaleDenominator)
  const renderer = createBandRenderer(jpeg, region, blockSize)
  const mcuWidth = jpeg.maximumHorizontalSampling * blockSize
  const mcuHeight = jpeg.maximumVerticalSampling * blockSize
  const firstMcuColumn = Math.max(0, Math.floor(region.x / mcuWidth) - 1)
  const lastMcuColumn = Math.min(
    jpeg.mcusPerLine - 1,
    Math.floor((region.x + region.width - 1) / mcuWidth) + 1,
  )
  const firstMcuRow = Math.max(0, Math.floor(region.y / mcuHeight) - 1)
  const lastOutputMcuRow = Math.floor((region.y + region.height - 1) / mcuHeight)
  const lastMcuRow = Math.min(jpeg.mcusPerColumn - 1, lastOutputMcuRow + 1)
  for (let mcuRow = firstMcuRow; mcuRow <= lastMcuRow; mcuRow += 1) {
    for (let componentIndex = 0; componentIndex < jpeg.components.length; componentIndex += 1) {
      const component = jpeg.components[componentIndex]
      const plane = renderer.planes[componentIndex]
      if (!component || !plane) throw missingComponentStorage()
      const planeWidth = jpeg.mcusPerLine * component.horizontalSampling * blockSize
      for (let blockY = 0; blockY < component.verticalSampling; blockY += 1) {
        const sourceBlockY = mcuRow * component.verticalSampling + blockY
        for (let mcuColumn = firstMcuColumn; mcuColumn <= lastMcuColumn; mcuColumn += 1) {
          for (let blockX = 0; blockX < component.horizontalSampling; blockX += 1) {
            const sourceBlockX = mcuColumn * component.horizontalSampling + blockX
            inverseBlock(
              component.coefficients,
              component.quantization,
              workspace,
              activeRowIndices,
              scaledTables?.[componentIndex],
              plane,
              planeWidth,
              sourceBlockX,
              blockY + 1,
              (sourceBlockY * component.blocksPerLineForMcu + sourceBlockX) * blockLength,
              coefficientStride,
            )
          }
        }
      }
    }
    const output = renderer.advance(mcuRow)
    if (output) yield output
    if (mcuRow > lastOutputMcuRow) return
  }
  const output = renderer.advance()
  if (output) yield output
}

export const decodeProgressiveJpeg = decodeJpegCoefficientImage
