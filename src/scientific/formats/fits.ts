import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../../errors.ts'
import type { ImageLimitOptions, ImageLimits } from '../../limits.ts'
import { resolveLimits, validateImageDimensions } from '../../limits.ts'
import { type RasterBlock, type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import {
  createImageSource,
  type ImageInput,
  type ImageSource,
  type ImageSourceReadOptions,
  MemorySource,
  readExactly,
} from '../../source.ts'
import type {
  MultidimensionalRasterDataset,
  RasterChannelInfo,
  RasterPlaneRequest,
} from '../legacy-dataset.ts'
import { openFitsGzip } from './fits-compression.ts'
import { type FitsTable, openFitsTable } from './fits-tables.ts'
import { type FitsTileLayout, parseFitsTileLayout, readFitsTiles } from './fits-tiles.ts'

const cardBytes = 80
const blockBytes = 2_880
const supportedBitpix = new Set([8, 16, 32, 64, -32, -64])

export type FitsHeaderValue = string | boolean | number | bigint

/** One immutable 80-byte FITS header card. Repeated COMMENT, HISTORY and string ORIGIN cards retain their order. */
export interface FitsHeaderCard {
  readonly keyword: string
  readonly kind: 'value' | 'comment' | 'history' | 'blank' | 'end' | 'other'
  readonly value?: FitsHeaderValue
  readonly comment?: string
  readonly text?: string
  readonly raw: string
}

/** Inspectable metadata for one FITS Header/Data Unit. */
export interface FitsHdu {
  readonly index: number
  readonly primary: boolean
  readonly extensionType?: string
  /** For a tiled image these are the logical image BITPIX and axes. The cards describe the table. */
  readonly bitpix: number
  readonly dimensions: readonly number[]
  readonly compression?: string
  readonly tileDimensions?: readonly number[]
  readonly dataByteOffset: number
  readonly dataByteLength: number
  readonly canOpenRaster: boolean
  /** True when the image can be opened as one or more lazy two-dimensional scientific slices. */
  readonly canOpenScientificRaster: boolean
  readonly cards: readonly FitsHeaderCard[]
}

export interface FitsOpenOptions extends ImageLimitOptions, AbortOptions {
  /** Explicit HCOMPRESS_1 and PLIO_1 support from purejsimage/scientific/astronomy. */
  readonly tileDecoders?: NonNullable<FitsTileLayout['decoders']>
  readonly rowsPerBlock?: number
  /** Total 2880-byte header blocks across all HDUs. Defaults to 1024. */
  readonly maxHeaderBlocks?: number
}

/** A FITS primary array, IMAGE extension or tiled image exposed as a lazy numeric raster. */
export interface FitsDataset extends MultidimensionalRasterDataset {
  readonly format: 'fits'
  readonly hdu: FitsHdu
  readonly bitpix: number
  readonly bscale: number
  readonly bzero: number
  readonly blank?: number
  readonly storedSampleType: RasterSampleType
  readonly sourceBytesRead: number
}

/**
 * Header and table inspection with lazy image access. Whole-file gzip first
 * inflates the file into bounded memory. Tiled images retain direct range reads.
 */
export interface FitsDocument {
  readonly hdus: readonly FitsHdu[]
  readonly sourceBytesRead: number
  openTable(index: number): Promise<FitsTable>
  openImage(index: number): Promise<FitsDataset>
  /** Open one XY slice while preserving higher-axis selection in the caller's descriptor. */
  openImageSlice(index: number, higherAxisIndices: readonly number[]): Promise<FitsDataset>
}

interface ParsedHdu extends FitsHdu {
  readonly pcount: number
  readonly gcount: number
  readonly tiles?: FitsTileLayout
  readonly unsupportedReason?: string
}

class CountingSource implements ImageSource {
  readonly size: number
  readonly #source: ImageSource
  #bytesRead: number
  readonly #compressed: boolean
  #firstHeader: Uint8Array | undefined

  constructor(source: ImageSource, prefetched: Uint8Array | number) {
    this.#source = source
    this.size = source.size
    this.#compressed = typeof prefetched === 'number'
    this.#bytesRead = typeof prefetched === 'number' ? prefetched : prefetched.byteLength
    this.#firstHeader = typeof prefetched === 'number' ? undefined : prefetched
  }

  get bytesRead(): number {
    return this.#bytesRead
  }

  async read(
    offset: number,
    length: number,
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array> {
    if (this.#firstHeader && offset === 0 && length === this.#firstHeader.byteLength) {
      const first = this.#firstHeader
      this.#firstHeader = undefined
      return first
    }
    const data = await this.#source.read(offset, length, options)
    if (!this.#compressed) this.#bytesRead += data.byteLength
    return data
  }
}

const alignBlock = (value: bigint): bigint =>
  ((value + BigInt(blockBytes - 1)) / BigInt(blockBytes)) * BigInt(blockBytes)

const safeNumber = (value: bigint, label: string): number => {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw limitExceeded(`FITS ${label} exceeds the safe integer range`)
  }
  return Number(value)
}

const positiveIntegerOption = (name: string, value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${name} must be a positive safe integer`)
  }
  return value
}

const splitValueComment = (
  field: string,
): { readonly value: string; readonly comment?: string } => {
  let quoted = false
  for (let index = 0; index < field.length; index += 1) {
    const character = field[index]
    if (character === "'") {
      if (quoted && field[index + 1] === "'") {
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (character === '/' && !quoted) {
      const comment = field.slice(index + 1).trim()
      return {
        value: field.slice(0, index).trim(),
        ...(comment.length === 0 ? {} : { comment }),
      }
    }
  }
  if (quoted) throw invalidInput('FITS header contains an unterminated quoted string')
  return { value: field.trim() }
}

const parseQuotedString = (raw: string): string => {
  let result = ''
  let index = 1
  while (index < raw.length) {
    const character = raw[index]
    if (character === "'") {
      if (raw[index + 1] === "'") {
        result += "'"
        index += 2
        continue
      }
      if (raw.slice(index + 1).trim().length !== 0) {
        throw invalidInput('FITS string value contains data after its closing quote')
      }
      return result.replace(/ +$/u, '')
    }
    result += character
    index += 1
  }
  throw invalidInput('FITS header contains an unterminated quoted string')
}

const parseHeaderValue = (raw: string): FitsHeaderValue => {
  if (raw.startsWith("'")) return parseQuotedString(raw)
  if (raw === 'T') return true
  if (raw === 'F') return false
  if (/^[+-]?[0-9]+$/u.test(raw)) {
    const integer = BigInt(raw)
    return integer >= BigInt(Number.MIN_SAFE_INTEGER) && integer <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(integer)
      : integer
  }
  if (/^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[ED][+-]?[0-9]+)?$/iu.test(raw)) {
    const value = Number(raw.replace(/[dD]/u, 'E'))
    if (!Number.isFinite(value))
      throw invalidInput('FITS floating-point header value is not finite')
    return value
  }
  throw invalidInput(`FITS header value ${raw} is unsupported or malformed`)
}

const parseCard = (raw: string): FitsHeaderCard => {
  const keywordField = raw.slice(0, 8)
  const keyword = keywordField.trimEnd()
  if (keyword.length === 0) {
    return Object.freeze({ keyword: '', kind: 'blank', text: raw.slice(8).trimEnd(), raw })
  }
  if (!/^[A-Z0-9_-]+$/u.test(keyword) || keywordField !== keyword.padEnd(8, ' ')) {
    throw invalidInput(`FITS header keyword ${keyword} is malformed`)
  }
  if (keyword === 'END') {
    if (raw.slice(8).trim().length !== 0)
      throw invalidInput('FITS END card must be blank after END')
    return Object.freeze({ keyword, kind: 'end', raw })
  }
  if (keyword === 'COMMENT' || keyword === 'HISTORY') {
    return Object.freeze({
      keyword,
      kind: keyword === 'COMMENT' ? 'comment' : 'history',
      text: raw.slice(8).trimEnd(),
      raw,
    })
  }
  if (raw.slice(8, 10) !== '= ') {
    return Object.freeze({ keyword, kind: 'other', text: raw.slice(8).trimEnd(), raw })
  }
  const split = splitValueComment(raw.slice(10))
  return Object.freeze({
    keyword,
    kind: 'value',
    // A blank FITS value field denotes an undefined value, including before a comment.
    ...(split.value.length === 0 ? {} : { value: parseHeaderValue(split.value) }),
    ...(split.comment === undefined ? {} : { comment: split.comment }),
    raw,
  })
}

const valueCards = (cards: readonly FitsHeaderCard[]): ReadonlyMap<string, FitsHeaderValue> => {
  const values = new Map<string, FitsHeaderValue>()
  let ambiguousOrigin = false
  for (const card of cards) {
    if (card.kind !== 'value' || card.value === undefined) continue
    const previous = values.get(card.keyword)
    if (previous !== undefined) {
      // Some Hubble files name multiple processing systems. FITS 4.0 §4.1.2.3
      // leaves a conflicting value indeterminate. Keep every original card.
      if (
        card.keyword === 'ORIGIN' &&
        typeof previous === 'string' &&
        typeof card.value === 'string'
      ) {
        if (previous !== card.value) ambiguousOrigin = true
        continue
      }
      throw invalidInput(`FITS header repeats ${card.keyword}`)
    }
    values.set(card.keyword, card.value)
  }
  if (ambiguousOrigin) values.delete('ORIGIN')
  return values
}

const requiredNumber = (values: ReadonlyMap<string, FitsHeaderValue>, keyword: string): number => {
  const value = values.get(keyword)
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw invalidInput(`FITS ${keyword} must be a safe integer`)
  }
  return value
}

const optionalNumber = (
  values: ReadonlyMap<string, FitsHeaderValue>,
  keyword: string,
  fallback: number,
): number => {
  const value = values.get(keyword)
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidInput(`FITS ${keyword} must be numeric`)
  }
  return value
}

const requiredOrder = (cards: readonly FitsHeaderCard[], primary: boolean, naxis: number): void => {
  const expected = [primary ? 'SIMPLE' : 'XTENSION', 'BITPIX', 'NAXIS']
  for (let axis = 1; axis <= naxis; axis += 1) expected.push(`NAXIS${axis}`)
  if (!primary) expected.push('PCOUNT', 'GCOUNT')
  for (let index = 0; index < expected.length; index += 1) {
    if (cards[index]?.keyword !== expected[index]) {
      throw invalidInput(`FITS required card ${expected[index]} is out of order or missing`)
    }
  }
}

const readHeader = async (
  source: ImageSource,
  offset: number,
  maxHeaderBlocks: number,
  options: Readonly<AbortOptions>,
): Promise<{ readonly cards: readonly FitsHeaderCard[]; readonly nextOffset: number }> => {
  const cards: FitsHeaderCard[] = []
  for (let block = 0; block < maxHeaderBlocks; block += 1) {
    const blockOffset = offset + block * blockBytes
    if (blockOffset + blockBytes > source.size)
      throw truncatedInput('FITS header is truncated or missing END')
    const bytes = await readExactly(source, blockOffset, blockBytes, options)
    for (const byte of bytes) {
      if (byte < 0x20 || byte > 0x7e) throw invalidInput('FITS header contains non-ASCII content')
    }
    const text = new TextDecoder('ascii').decode(bytes)
    for (let card = 0; card < blockBytes / cardBytes; card += 1) {
      const parsed = parseCard(text.slice(card * cardBytes, (card + 1) * cardBytes))
      cards.push(parsed)
      if (parsed.kind === 'end') {
        return {
          cards: Object.freeze(cards),
          nextOffset: blockOffset + blockBytes,
        }
      }
    }
  }
  throw limitExceeded('FITS exceeds maxHeaderBlocks')
}

const parseHdu = async (
  source: ImageSource,
  index: number,
  offset: number,
  maxHeaderBlocks: number,
  options: Readonly<AbortOptions>,
  decoders?: FitsTileLayout['decoders'],
): Promise<{ readonly hdu: ParsedHdu; readonly nextOffset: number }> => {
  const header = await readHeader(source, offset, maxHeaderBlocks, options)
  const primary = index === 0
  const values = valueCards(header.cards)
  if (primary && values.get('SIMPLE') !== true)
    throw invalidInput('FITS primary HDU requires SIMPLE = T')
  const extensionValue = primary ? undefined : values.get('XTENSION')
  if (!primary && typeof extensionValue !== 'string') {
    throw invalidInput('FITS extension requires a string XTENSION value')
  }
  const extensionType = typeof extensionValue === 'string' ? extensionValue.trim() : undefined
  let bitpix = requiredNumber(values, 'BITPIX')
  if (!supportedBitpix.has(bitpix)) throw invalidInput(`FITS BITPIX ${bitpix} is invalid`)
  const naxis = requiredNumber(values, 'NAXIS')
  if (naxis < 0 || naxis > 999) throw invalidInput('FITS NAXIS must be between 0 and 999')
  requiredOrder(header.cards, primary, naxis)
  let dimensions: number[] = []
  for (let axis = 1; axis <= naxis; axis += 1) {
    const dimension = requiredNumber(values, `NAXIS${axis}`)
    if (dimension < 0) throw invalidInput(`FITS NAXIS${axis} must be non-negative`)
    dimensions.push(dimension)
  }
  const pcount = primary ? 0 : requiredNumber(values, 'PCOUNT')
  const gcount = primary ? 1 : requiredNumber(values, 'GCOUNT')
  if (pcount < 0 || gcount < 1) throw invalidInput('FITS PCOUNT/GCOUNT values are invalid')
  if (primary && values.get('GROUPS') === true) {
    throw unsupportedOperation('FITS random groups are unsupported')
  }
  const arrayValues =
    naxis === 0 || dimensions.some((dimension) => dimension === 0)
      ? 0n
      : dimensions.reduce((product, dimension) => product * BigInt(dimension), 1n)
  const bytesPerValue = BigInt(Math.abs(bitpix) / 8)
  const dataLength = bytesPerValue * BigInt(gcount) * (BigInt(pcount) + arrayValues)
  const dataByteLength = safeNumber(dataLength, 'data length')
  const dataByteOffset = header.nextOffset
  const paddedEnd = alignBlock(BigInt(dataByteOffset) + dataLength)
  if (paddedEnd > BigInt(source.size)) throw truncatedInput('FITS data unit is truncated')
  let tiles: FitsTileLayout | undefined
  let compression: string | undefined
  let unsupportedReason: string | undefined
  if (extensionType === 'BINTABLE' && values.get('ZIMAGE') === true) {
    if (bitpix !== 8 || naxis !== 2 || gcount !== 1)
      throw invalidInput('FITS tiled image requires a two-axis binary table')
    const method = values.get('ZCMPTYPE')
    if (typeof method !== 'string' || !method) throw invalidInput('Missing FITS ZCMPTYPE')
    compression = method
    bitpix = requiredNumber(values, 'ZBITPIX')
    if (!supportedBitpix.has(bitpix)) throw invalidInput('Invalid FITS ZBITPIX')
    const rank = requiredNumber(values, 'ZNAXIS')
    if (rank < 1 || rank > 99) throw invalidInput('FITS ZNAXIS must be between 1 and 99')
    dimensions = []
    for (let axis = 1; axis <= rank; axis++) {
      const length = requiredNumber(values, `ZNAXIS${axis}`)
      if (length < 1) throw invalidInput('FITS ZNAXIS dimensions must be positive')
      dimensions.push(length)
    }
    try {
      tiles = parseFitsTileLayout(
        values,
        dimensions,
        bitpix,
        compression,
        dataByteOffset,
        dataByteLength,
        decoders,
      )
    } catch (error) {
      // Unsupported compression in one HDU must not hide other images or tables.
      if (!(error instanceof ImageError) || error.code !== 'UNSUPPORTED_OPERATION') throw error
      unsupportedReason = error.message
    }
  }
  if (
    bitpix === 64 &&
    ((values.get('BSCALE') ?? 1) !== 1 ||
      ((values.get('BZERO') ?? 0) !== 0 && values.get('BZERO') !== 1n << 63n) ||
      values.has('BLANK'))
  )
    unsupportedReason =
      'FITS BITPIX=64 requires exact signed or pseudo-unsigned samples without BLANK'
  const canOpenScientificRaster =
    (primary ||
      (extensionType === 'IMAGE' && pcount === 0 && gcount === 1) ||
      tiles !== undefined) &&
    unsupportedReason === undefined &&
    dimensions.length >= 1 &&
    dimensions.every((dimension) => dimension > 0)
  const hdu = Object.freeze({
    index,
    primary,
    ...(extensionType === undefined ? {} : { extensionType }),
    ...(compression === undefined ? {} : { compression }),
    ...(tiles === undefined ? {} : { tiles, tileDimensions: tiles.shape }),
    ...(unsupportedReason === undefined ? {} : { unsupportedReason }),
    bitpix,
    dimensions: Object.freeze(dimensions),
    dataByteOffset,
    dataByteLength,
    canOpenRaster: canOpenScientificRaster && dimensions.length <= 3,
    canOpenScientificRaster,
    cards: header.cards,
    pcount,
    gcount,
  })
  return { hdu, nextOffset: safeNumber(paddedEnd, 'next HDU offset') }
}

const cardValue = (hdu: FitsHdu, keyword: string): FitsHeaderValue | undefined =>
  hdu.cards.find((card) => card.keyword === keyword && card.kind === 'value')?.value

const storedSampleType = (bitpix: number): RasterSampleType => {
  if (bitpix === 8) return 'uint8'
  if (bitpix === 16) return 'int16'
  if (bitpix === 32) return 'int32'
  if (bitpix === -32) return 'float32'
  if (bitpix === -64) return 'float64'
  return 'int64'
}

const outputSampleType = (
  bitpix: number,
  bscale: number,
  bzero: number,
  blank: number | undefined,
): RasterSampleType => {
  if (blank !== undefined) return 'float64'
  if (bscale === 1 && bzero === 0) return storedSampleType(bitpix)
  if (bscale === 1 && bitpix === 16 && bzero === 32_768) return 'uint16'
  if (bscale === 1 && bitpix === 32 && bzero === 2_147_483_648) return 'uint32'
  if (bscale === 1 && bitpix === 64 && bzero === 2 ** 63) return 'uint64'
  if (bscale === 1 && bitpix === 8 && bzero === -128) return 'int8'
  return 'float64'
}

const validateRequest = (
  request: Readonly<RasterPlaneRequest>,
  width: number,
  height: number,
  depth: number,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } => {
  if (!Number.isSafeInteger(request.z) || request.z < 0 || request.z >= depth || request.t !== 0) {
    throw invalidInput('FITS Z/T plane coordinate is outside the image array')
  }
  if (request.resolutionLevel !== undefined && request.resolutionLevel !== 0) {
    throw invalidInput('FITS resolutionLevel must be 0')
  }
  const channels =
    request.c === undefined ? [0] : typeof request.c === 'number' ? [request.c] : request.c
  if (channels.length !== 1 || channels[0] !== 0)
    throw invalidInput('FITS channel selection must be 0')
  const x = request.x ?? 0
  const y = request.y ?? 0
  const selectedWidth = request.width ?? width - x
  const selectedHeight = request.height ?? height - y
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(selectedWidth) ||
    !Number.isSafeInteger(selectedHeight) ||
    x < 0 ||
    y < 0 ||
    selectedWidth < 1 ||
    selectedHeight < 1 ||
    x + selectedWidth > width ||
    y + selectedHeight > height
  ) {
    throw invalidInput('FITS raster region is outside the image array')
  }
  return { x, y, width: selectedWidth, height: selectedHeight }
}

const storedValue = (view: DataView, offset: number, bitpix: number): number => {
  if (bitpix === 8) return view.getUint8(offset)
  if (bitpix === 16) return view.getInt16(offset, false)
  if (bitpix === 32) return view.getInt32(offset, false)
  if (bitpix === -32) return view.getFloat32(offset, false)
  return view.getFloat64(offset, false)
}

const writeConverted = (
  output: DataView,
  offset: number,
  sampleType: RasterSampleType,
  value: number,
): void => {
  if (sampleType === 'int8') output.setInt8(offset, value)
  else if (sampleType === 'uint16') output.setUint16(offset, value, false)
  else if (sampleType === 'uint32') output.setUint32(offset, value, false)
  else output.setFloat64(offset, value, false)
}

class FitsRasterDataset implements FitsDataset {
  readonly format = 'fits' as const
  readonly hdu: FitsHdu
  readonly bitpix: number
  readonly bscale: number
  readonly bzero: number
  readonly blank?: number
  readonly storedSampleType: RasterSampleType
  readonly sampleType: RasterSampleType
  readonly sizeX: number
  readonly sizeY: number
  readonly sizeZ: number
  readonly sizeC = 1
  readonly sizeT = 1
  readonly dimensionOrder = 'XYZCT'
  readonly channels: readonly RasterChannelInfo[]
  readonly metadata: Readonly<Record<string, string>>
  readonly #source: CountingSource
  readonly #limits: Readonly<ImageLimits>
  readonly #rowsPerBlock: number
  readonly #tiles: FitsTileLayout | undefined
  readonly #higherAxes: readonly number[] | undefined

  constructor(
    source: CountingSource,
    hdu: ParsedHdu,
    limits: Readonly<ImageLimits>,
    rowsPerBlock: number,
    higherAxes?: readonly number[],
  ) {
    this.#source = source
    this.#limits = limits
    this.#rowsPerBlock = rowsPerBlock
    this.hdu = hdu
    this.#tiles = hdu.tiles
    this.#higherAxes = higherAxes === undefined ? undefined : Object.freeze([...higherAxes])
    this.bitpix = hdu.bitpix
    this.storedSampleType = storedSampleType(hdu.bitpix)
    const values = valueCards(hdu.cards)
    this.bscale = optionalNumber(values, 'BSCALE', 1)
    this.bzero =
      hdu.bitpix === 64 && values.get('BZERO') === 1n << 63n
        ? 2 ** 63
        : optionalNumber(values, 'BZERO', 0)
    const blankValue = cardValue(hdu, 'BLANK')
    if (blankValue !== undefined) {
      if (hdu.bitpix < 0 || typeof blankValue !== 'number' || !Number.isSafeInteger(blankValue)) {
        throw invalidInput('FITS BLANK is allowed only as an integer value for integer arrays')
      }
      // Ignore an out-of-range sentinel (e.g. -9999 in an unsigned byte HDU).
      // No stored sample can equal it, so it cannot require NaN promotion.
      const minimum = hdu.bitpix === 8 ? 0 : -(2 ** (hdu.bitpix - 1))
      const maximum = hdu.bitpix === 8 ? 255 : 2 ** (hdu.bitpix - 1) - 1
      if (blankValue >= minimum && blankValue <= maximum) this.blank = blankValue
    }
    this.sampleType = outputSampleType(hdu.bitpix, this.bscale, this.bzero, this.blank)
    this.sizeX = hdu.dimensions[0] ?? 0
    this.sizeY = hdu.dimensions[1] ?? 1
    this.sizeZ = hdu.dimensions[2] ?? 1
    const unit = cardValue(hdu, 'BUNIT')
    this.channels = Object.freeze([
      Object.freeze({ samplesPerPixel: 1, ...(typeof unit === 'string' ? { unit } : {}) }),
    ])
    this.metadata = Object.freeze(
      Object.fromEntries(Array.from(values, ([keyword, value]) => [keyword, String(value)])),
    )
  }

  get sourceBytesRead(): number {
    return this.#source.bytesRead
  }

  #copyRow(
    output: Uint8Array,
    outputView: DataView,
    targetOffset: number,
    input: Uint8Array,
    inputBytes: number,
    outputBytes: number,
  ): void {
    // Scaled Float64 data has the same stored and output type.
    if (this.bscale === 1 && this.bzero === 0 && this.blank === undefined) {
      output.set(input, targetOffset)
      return
    }
    if (this.sampleType === 'uint64') {
      // Adding 2^63 to a two's-complement word flips just the sign bit.
      output.set(input, targetOffset)
      for (let i = targetOffset; i < targetOffset + input.length; i += 8)
        output[i] = (output[i] ?? 0) ^ 0x80
      return
    }
    const inputView = new DataView(input.buffer, input.byteOffset, input.byteLength)
    for (let i = 0, j = targetOffset; i < input.length; i += inputBytes, j += outputBytes) {
      const stored = storedValue(inputView, i, this.bitpix)
      const physical =
        this.blank !== undefined && stored === this.blank
          ? Number.NaN
          : this.bzero + this.bscale * stored
      writeConverted(outputView, j, this.sampleType, physical)
    }
  }

  async *readPlane(request: Readonly<RasterPlaneRequest>): AsyncGenerator<RasterBlock> {
    throwIfAborted(request.signal)
    const region = validateRequest(request, this.sizeX, this.sizeY, this.sizeZ)
    const inputBytes = Math.abs(this.bitpix) / 8
    const outputBytes = rasterSampleBytes(this.sampleType)
    const rowBytes = region.width * outputBytes
    if (rowBytes > this.#limits.maxDecodedBytes) {
      throw limitExceeded('FITS selected raster row exceeds maxDecodedBytes')
    }
    const rowsPerBlock = Math.min(
      this.#rowsPerBlock,
      Math.max(1, Math.floor(this.#limits.maxDecodedBytes / rowBytes)),
    )
    const format = Object.freeze({ sampleType: this.sampleType, channels: 1, planar: false })
    if (this.#tiles) {
      const axes = this.#higherAxes ?? [request.z]
      for await (const tile of readFitsTiles(
        this.#source,
        this.#tiles,
        axes,
        region,
        this.#limits,
        request.signal,
      )) {
        const stride = tile.width * outputBytes
        for (let localY = 0; localY < tile.height; localY += rowsPerBlock) {
          throwIfAborted(request.signal)
          const height = Math.min(rowsPerBlock, tile.height - localY)
          const data = new Uint8Array(stride * height)
          const view = new DataView(data.buffer)
          for (let row = 0; row < height; row++) {
            const start = (localY + row) * tile.stride
            const input = tile.data.subarray(start, start + tile.width * inputBytes)
            this.#copyRow(data, view, row * stride, input, inputBytes, outputBytes)
          }
          yield { x: tile.x, y: tile.y + localY, width: tile.width, height, data, stride, format }
        }
      }
      return
    }
    for (let localY = 0; localY < region.height; localY += rowsPerBlock) {
      const blockHeight = Math.min(rowsPerBlock, region.height - localY)
      const output = new Uint8Array(rowBytes * blockHeight)
      const outputView = new DataView(output.buffer)
      for (let row = 0; row < blockHeight; row += 1) {
        const sampleIndex =
          request.z * this.sizeX * this.sizeY + (region.y + localY + row) * this.sizeX + region.x
        const inputOffset = this.hdu.dataByteOffset + sampleIndex * inputBytes
        const input = await readExactly(this.#source, inputOffset, region.width * inputBytes, {
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        })
        this.#copyRow(output, outputView, row * rowBytes, input, inputBytes, outputBytes)
      }
      yield {
        x: region.x,
        y: region.y + localY,
        width: region.width,
        height: blockHeight,
        stride: rowBytes,
        format,
        data: output,
      }
    }
  }
}

class ParsedFitsDocument implements FitsDocument {
  readonly hdus: readonly ParsedHdu[]
  readonly #source: CountingSource
  readonly #limits: Readonly<ImageLimits>
  readonly #rowsPerBlock: number

  constructor(
    source: CountingSource,
    hdus: readonly ParsedHdu[],
    limits: Readonly<ImageLimits>,
    rowsPerBlock: number,
  ) {
    this.#source = source
    this.hdus = hdus
    this.#limits = limits
    this.#rowsPerBlock = rowsPerBlock
  }

  get sourceBytesRead(): number {
    return this.#source.bytesRead
  }

  #hdu(index: number): ParsedHdu {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.hdus.length) {
      throw invalidInput('FITS HDU index is outside the document')
    }
    const hdu = this.hdus[index]
    if (!hdu) throw invalidInput('FITS HDU index is outside the document')
    return hdu
  }

  async openTable(index: number): Promise<FitsTable> {
    return openFitsTable(this.#source, this.#hdu(index), this.#limits)
  }

  async openImage(index: number): Promise<FitsDataset> {
    const hdu = this.#hdu(index)
    if (hdu.unsupportedReason) throw unsupportedOperation(hdu.unsupportedReason)
    if (!hdu.primary && hdu.extensionType !== 'IMAGE' && !hdu.tiles) {
      throw unsupportedOperation(
        `FITS ${hdu.extensionType ?? 'unknown'} extension is not an image array`,
      )
    }
    if (hdu.dimensions.length === 0 || hdu.dimensions.some((dimension) => dimension === 0)) {
      throw unsupportedOperation('FITS HDU has no image array')
    }
    if (hdu.dimensions.length > 3) {
      throw unsupportedOperation('FITS image arrays with more than three axes are unsupported')
    }
    if (!hdu.canOpenRaster) throw unsupportedOperation('FITS HDU cannot be opened as a raster')
    const width = hdu.dimensions[0] ?? 0
    const height = hdu.dimensions[1] ?? 1
    const depth = hdu.dimensions[2] ?? 1
    validateImageDimensions(width, height, depth, this.#limits)
    return new FitsRasterDataset(this.#source, hdu, this.#limits, this.#rowsPerBlock)
  }

  async openImageSlice(index: number, higherAxisIndices: readonly number[]): Promise<FitsDataset> {
    const hdu = this.#hdu(index)
    if (hdu.unsupportedReason) throw unsupportedOperation(hdu.unsupportedReason)
    if (!hdu.canOpenScientificRaster) {
      throw unsupportedOperation('FITS HDU cannot be opened as a scientific raster')
    }
    const higherDimensions = hdu.dimensions.slice(2)
    if (higherAxisIndices.length !== higherDimensions.length) {
      throw invalidInput('FITS higher-axis selection does not match the image rank')
    }
    let plane = 0n
    let stride = 1n
    for (let index = 0; index < higherDimensions.length; index += 1) {
      const length = higherDimensions[index] ?? 0
      const selected = higherAxisIndices[index]
      if (
        !Number.isSafeInteger(selected) ||
        selected === undefined ||
        selected < 0 ||
        selected >= length
      ) {
        throw invalidInput(`FITS higher-axis ${index + 3} index is outside the image array`)
      }
      plane += BigInt(selected) * stride
      stride *= BigInt(length)
    }
    const width = hdu.dimensions[0] ?? 0
    const height = hdu.dimensions[1] ?? 1
    validateImageDimensions(width, height, 1, this.#limits)
    if (hdu.tiles) {
      const slice = Object.freeze({
        ...hdu,
        dimensions: Object.freeze([width, height]),
        canOpenRaster: true,
      })
      return new FitsRasterDataset(
        this.#source,
        slice,
        this.#limits,
        this.#rowsPerBlock,
        higherAxisIndices,
      )
    }
    const inputBytes = BigInt(Math.abs(hdu.bitpix) / 8)
    const planeBytes = BigInt(width) * BigInt(height) * inputBytes
    const dataByteOffset = safeNumber(
      BigInt(hdu.dataByteOffset) + plane * planeBytes,
      'slice data offset',
    )
    const sliceHdu: ParsedHdu = Object.freeze({
      ...hdu,
      dimensions: Object.freeze([width, height]),
      dataByteOffset,
      dataByteLength: safeNumber(planeBytes, 'slice data length'),
      canOpenRaster: true,
      canOpenScientificRaster: true,
    })
    return new FitsRasterDataset(this.#source, sliceHdu, this.#limits, this.#rowsPerBlock)
  }
}

/**
 * Parses a FITS document from any `ImageInput`. Header blocks are read eagerly
 * so callers can inspect all HDUs. Image and table payloads remain lazy except
 * for whole-file gzip, which requires a full inflate capped by maxDecodedBytes.
 */
export const openFits = async (
  input: ImageInput,
  options: Readonly<FitsOpenOptions> = {},
): Promise<FitsDocument> => {
  const limits = resolveLimits(options)
  const rowsPerBlock = positiveIntegerOption('rowsPerBlock', options.rowsPerBlock ?? 16)
  let remainingHeaderBlocks = positiveIntegerOption(
    'maxHeaderBlocks',
    options.maxHeaderBlocks ?? 1_024,
  )
  const readOptions = options.signal === undefined ? {} : { signal: options.signal }
  throwIfAborted(options.signal)
  // The FITS reader already selects aligned headers, descriptor rows and heap
  // spans. Read-ahead here would fetch unrelated tiles or table rows.
  const raw = await createImageSource(input, limits, { buffering: 'none', ...readOptions })
  const first = await readExactly(raw, 0, Math.min(raw.size, blockBytes), readOptions)
  let source: CountingSource
  if (first[0] === 0x1f && first[1] === 0x8b) {
    const complete = first.length === raw.size
    const inflated = await openFitsGzip(
      complete ? new MemorySource(first) : raw,
      limits,
      options.signal,
    )
    source = new CountingSource(inflated, complete ? raw.size : raw.size + first.length)
  } else {
    source = new CountingSource(raw, first)
  }
  const hdus: ParsedHdu[] = []
  let offset = 0
  while (offset < source.size) {
    const parsed = await parseHdu(
      source,
      hdus.length,
      offset,
      remainingHeaderBlocks,
      readOptions,
      options.tileDecoders,
    )
    remainingHeaderBlocks -= (parsed.hdu.dataByteOffset - offset) / blockBytes
    hdus.push(parsed.hdu)
    offset = parsed.nextOffset
  }
  if (hdus.length === 0) throw truncatedInput('FITS document contains no primary HDU')
  return new ParsedFitsDocument(source, Object.freeze(hdus), limits, rowsPerBlock)
}
