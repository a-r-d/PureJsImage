import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { defaultImageLimits } from '../../limits.ts'
import { type RasterBlock, type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import type { ImageSink } from '../../sink.ts'
import { validateRasterBlock } from '../samples.ts'
import type { FitsHeaderValue } from './fits.ts'
import { encodeFitsChecksum, fitsChecksum } from './fits-checksum.ts'
import { type FitsTableWriteOptions, planFitsTable } from './fits-table-writer.ts'

const blockBytes = 2_880
const pageBytes = 16 * blockBytes
export const nativeLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

export type FitsImageValues =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | BigUint64Array
  | BigInt64Array
  | Float32Array
  | Float64Array

export interface FitsHeaderOptions {
  /** Explicit nonstructural value cards. Supply coordinates appropriate to the output image. */
  readonly header?: Readonly<Record<string, FitsHeaderValue>>
  readonly comments?: readonly string[]
  readonly history?: readonly string[]
}

/** Samples in FITS axis order, with NAXIS1 (X) varying fastest. */
export type FitsImageWriteOptions = FitsHeaderOptions & {
  readonly dimensions: readonly number[]
  /** Physical value = bzero + bscale * stored value. No inverse scaling or rounding is performed. */
  readonly bscale?: number
  readonly bzero?: number
  /** Undefined integer sentinel in stored FITS units, before applying any BZERO or BSCALE. */
  readonly blank?: number | bigint
} & (
    | {
        /** Native typed array. Int8 and unsigned 16/32/64-bit arrays select their standard BZERO. */
        readonly values: FitsImageValues
        readonly sampleType?: never
        readonly blocks?: never
      }
    | {
        /** Scalar strips or tiles in FITS order, repeating the same XY region for each plane. */
        readonly blocks: AsyncIterable<RasterBlock>
        readonly sampleType: RasterSampleType
        readonly values?: never
      }
  )

export interface FitsBinaryExtension extends FitsHeaderOptions {
  readonly kind: 'binary-extension'
  readonly cards: readonly (readonly [string, FitsHeaderValue])[]
  readonly data: Uint8Array
}

export type FitsExtension = FitsImageWriteOptions | FitsTableWriteOptions | FitsBinaryExtension

export type FitsWriteOptions = AbortOptions & {
  /** Add DATASUM and CHECKSUM to every HDU. The sequential sink buffers one HDU at a time. */
  readonly checksum?: boolean
  /** Maximum padded HDU when writing checksums to a sequential sink. Defaults to 8 MiB. */
  readonly maxChecksumBufferBytes?: number
  /** Total padded file size, including every header. Defaults to 128 MiB. */
  readonly maxOutputBytes?: number
  /** Total 2880-byte header blocks across all HDUs. Defaults to 1024. */
  readonly maxHeaderBlocks?: number
  /** Maximum bytes in one horizontal band of partial-width tiles. Defaults to 8 MiB. */
  readonly maxTileBandBytes?: number
} & (
    | (FitsImageWriteOptions & { readonly extensions?: readonly FitsExtension[] })
    | (FitsHeaderOptions & {
        /** Omit the primary image to put all data in extensions. */
        readonly extensions: readonly FitsExtension[]
        readonly dimensions?: never
        readonly values?: never
        readonly blocks?: never
        readonly sampleType?: never
        readonly bscale?: never
        readonly bzero?: never
        readonly blank?: never
      })
  )

const typedSampleType = (values: FitsImageValues): RasterSampleType => {
  if (values instanceof Uint8Array) return 'uint8'
  if (values instanceof Int8Array) return 'int8'
  if (values instanceof Uint16Array) return 'uint16'
  if (values instanceof Int16Array) return 'int16'
  if (values instanceof Uint32Array) return 'uint32'
  if (values instanceof Int32Array) return 'int32'
  if (values instanceof BigUint64Array) return 'uint64'
  if (values instanceof BigInt64Array) return 'int64'
  if (values instanceof Float32Array) return 'float32'
  if (values instanceof Float64Array) return 'float64'
  throw invalidInput('FITS values must be a numeric typed array')
}

export const storage = (type: RasterSampleType): { bitpix: number; offset?: number | bigint } => {
  switch (type) {
    case 'uint8':
      return { bitpix: 8 }
    case 'int8':
      return { bitpix: 8, offset: -128 }
    case 'int16':
      return { bitpix: 16 }
    case 'uint16':
      return { bitpix: 16, offset: 32_768 }
    case 'int32':
      return { bitpix: 32 }
    case 'uint32':
      return { bitpix: 32, offset: 2_147_483_648 }
    case 'int64':
      return { bitpix: 64 }
    case 'uint64':
      return { bitpix: 64, offset: 1n << 63n }
    case 'float32':
      return { bitpix: -32 }
    case 'float64':
      return { bitpix: -64 }
    default:
      throw unsupportedOperation('FITS requires integer or float32/float64 samples')
  }
}

const positiveInteger = (value: number, name: string): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`FITS ${name} must be a positive safe integer`)
  }
  return value
}

const allocate = (length: number): Uint8Array<ArrayBuffer> => {
  try {
    return new Uint8Array(length)
  } catch {
    throw limitExceeded('FITS output exceeds the byte array limit')
  }
}

const ascii = (value: string, maximum: number): string => {
  if (typeof value !== 'string' || value.length > maximum || /[^ -~]/u.test(value)) {
    throw invalidInput('FITS metadata must be printable ASCII that fits one 80-byte card')
  }
  return value
}

const valueCard = (keyword: string, value: FitsHeaderValue): string => {
  const key = `${keyword.padEnd(8)}= `
  if (typeof value === 'string') {
    const escaped = ascii(value, 68).replaceAll("'", "''")
    if (escaped.length > 68) throw invalidInput('FITS escaped string exceeds one header card')
    return `${key}'${escaped.length === 0 ? '' : escaped.padEnd(8)}'`
  }
  let text: string
  if (typeof value === 'boolean') text = value ? 'T' : 'F'
  else if (typeof value === 'number' && Number.isFinite(value)) {
    // Keep large floating-point numbers distinguishable from exact integer cards.
    text =
      Number.isInteger(value) && !Number.isSafeInteger(value)
        ? value.toExponential().toUpperCase()
        : String(value).toUpperCase()
  } else if (typeof value === 'bigint' && value >= -(1n << 63n) && value < 1n << 64n) {
    text = String(value)
  } else throw invalidInput(`FITS ${keyword} requires a string, boolean or finite numeric value`)
  return key + text.padStart(20)
}

const reservedKeyword =
  /^(?:SIMPLE|XTENSION|BITPIX|NAXIS\d*|EXTEND|PCOUNT|GCOUNT|GROUPS|END|BSCALE|BZERO|BLANK|CHECKSUM|DATASUM|COMMENT|HISTORY|CONTINUE|HIERARCH|LONGSTRN|TFIELDS|THEAP|ZIMAGE|ZCMPTYPE)$/u

// Reserve the tile-compression and table layout cards, but allow scientific
// keywords such as the source redshift ZSOURCE and its alternate WCS variants.
const reservedTableKeyword =
  /^(?:Z(?:SIMPLE|TENSION|BITPIX|NAXIS\d*|EXTEND|PCOUNT|GCOUNT|BLOCKED|HECKSUM|DATASUM|TILE\d+|NAME\d+|VAL\d+|QUANTIZ|DITHER0|BLANK|SCALE|ZERO|TABLE)|T(?:FORM|TYPE|BCOL|UNIT|NULL|SCAL|ZERO|DIM|DISP)\d+)$/u

const encodeHeader = (
  cards: string[],
  options: FitsHeaderOptions,
  availableBlocks: number,
  availableBytes: number,
  table: boolean,
): Uint8Array => {
  const availableCards = Math.floor(availableBytes / blockBytes) * 36
  const append = (card: string): void => {
    if (cards.length >= availableBlocks * 36) throw limitExceeded('FITS exceeds maxHeaderBlocks')
    if (cards.length >= availableCards) throw limitExceeded('FITS exceeds maxOutputBytes')
    cards.push(card)
  }
  const header = options.header
  if (header !== undefined) {
    if (typeof header !== 'object' || header === null || Array.isArray(header)) {
      throw invalidInput('FITS header must be a keyword record')
    }
    for (const keyword in header) {
      if (!Object.hasOwn(header, keyword)) continue
      const value = header[keyword]
      if (
        !/^[A-Z0-9_-]{1,8}$/u.test(keyword) ||
        reservedKeyword.test(keyword) ||
        (table && reservedTableKeyword.test(keyword)) ||
        value === undefined
      ) {
        throw invalidInput(`Invalid or reserved FITS header keyword ${keyword}`)
      }
      if (['EXTNAME', 'BUNIT', 'ORIGIN'].includes(keyword) && typeof value !== 'string') {
        throw invalidInput(`FITS ${keyword} must be a string`)
      }
      if (['EXTVER', 'EXTLEVEL'].includes(keyword) && !Number.isSafeInteger(value)) {
        throw invalidInput(`FITS ${keyword} must be an integer`)
      }
      append(valueCard(keyword, value))
    }
  }
  for (const [keyword, entries] of [
    ['COMMENT', options.comments],
    ['HISTORY', options.history],
  ] as const) {
    if (entries === undefined) continue
    if (!Array.isArray(entries)) throw invalidInput(`FITS ${keyword} requires a list of strings`)
    for (const entry of entries) append(keyword.padEnd(8) + ascii(entry, 72))
  }
  append('END')
  const output = allocate(Math.ceil(cards.length / 36) * blockBytes).fill(0x20)
  const encoder = new TextEncoder()
  for (const [index, card] of cards.entries()) {
    encoder.encodeInto(card, output.subarray(index * 80))
  }
  return output
}

const addScaling = (
  cards: string[],
  image: FitsImageWriteOptions,
  bitpix: number,
  offset: number | bigint | undefined,
): void => {
  const { bscale, bzero, blank } = image
  if (offset !== undefined) {
    if (bscale !== undefined || bzero !== undefined) {
      throw invalidInput(
        'FITS signed bytes and unsigned 16/32/64-bit samples select their own BZERO and BSCALE',
      )
    }
    cards.push(valueCard('BSCALE', 1), valueCard('BZERO', offset))
  } else {
    if (bscale !== undefined) {
      if (!Number.isFinite(bscale) || bscale === 0)
        throw invalidInput('FITS bscale must be finite and nonzero')
      cards.push(valueCard('BSCALE', bscale))
    }
    if (bzero !== undefined) {
      if (!Number.isFinite(bzero)) throw invalidInput('FITS bzero must be finite')
      cards.push(valueCard('BZERO', bzero))
    }
  }
  if (blank !== undefined) {
    if (bitpix < 0 || (typeof blank !== 'bigint' && !Number.isSafeInteger(blank))) {
      throw invalidInput('FITS blank requires an integer sentinel for an integer image')
    }
    const minimum = bitpix === 8 ? 0n : -(1n << BigInt(bitpix - 1))
    if (blank < minimum || blank >= minimum + (1n << BigInt(bitpix))) {
      throw invalidInput('FITS blank exceeds the stored integer range')
    }
    cards.push(valueCard('BLANK', blank))
  }
  if (bitpix === 64 && (blank !== undefined || (bscale ?? 1) !== 1 || (bzero ?? 0) !== 0))
    throw unsupportedOperation('FITS 64-bit integer images require unscaled values without BLANK')
}

export interface ImagePlan {
  readonly sampleType: RasterSampleType
  readonly width: number
  readonly height: number
  readonly rows: number
  readonly length: number
  readonly flipSign: boolean
  readonly source: FitsImageValues | AsyncIterable<RasterBlock>
}

export const planImage = (
  image: FitsImageWriteOptions,
  cards: string[],
  primary: boolean,
  extend: boolean,
): ImagePlan => {
  const { dimensions, values, blocks } = image
  if (!Array.isArray(dimensions) || dimensions.length < 1 || dimensions.length > 999) {
    throw invalidInput('FITS images require between 1 and 999 dimensions')
  }
  if (values !== undefined && (blocks !== undefined || image.sampleType !== undefined)) {
    throw invalidInput('FITS typed arrays and raster block sources cannot be combined')
  }
  const source = values ?? blocks
  if (values === undefined && (!blocks || typeof blocks[Symbol.asyncIterator] !== 'function')) {
    throw invalidInput('FITS requires values or an asynchronous raster block source')
  }
  const sampleType = values === undefined ? image.sampleType : typedSampleType(values)
  const { bitpix, offset } = storage(sampleType)
  cards.push(valueCard('BITPIX', bitpix), valueCard('NAXIS', dimensions.length))
  let samples = 1
  for (let axis = 0; axis < dimensions.length; axis += 1) {
    const keyword = `NAXIS${axis + 1}`
    const size = positiveInteger(dimensions[axis] ?? 0, keyword)
    samples *= size
    if (!Number.isSafeInteger(samples))
      throw limitExceeded('FITS sample count exceeds safe integer range')
    cards.push(valueCard(keyword, size))
  }
  if (!primary) cards.push(valueCard('PCOUNT', 0), valueCard('GCOUNT', 1))
  else if (extend) cards.push(valueCard('EXTEND', true))
  addScaling(cards, image, bitpix, offset)
  const length = samples * rasterSampleBytes(sampleType)
  if (!Number.isSafeInteger(length))
    throw limitExceeded('FITS data size exceeds safe integer range')
  if (values !== undefined && values.length !== samples) {
    throw invalidInput('FITS values length does not match dimensions')
  }
  const width = dimensions[0] ?? 0
  return {
    sampleType,
    width,
    height: dimensions[1] ?? 1,
    rows: samples / width,
    length,
    flipSign: offset !== undefined,
    source,
  }
}

interface HduPlan {
  readonly header: Uint8Array
  readonly image: ImagePlan | undefined
  readonly paddedLength: number
  readonly table: Uint8Array | undefined
  readonly asciiTable: boolean
  readonly checksumOffset: number | undefined
}

// Only the tiled image writer supplies pre-encoded binary extensions.
const compressedCards = (hdu: FitsBinaryExtension, cards: string[], remaining: number): void => {
  const required = ['BITPIX', 'NAXIS', 'NAXIS1', 'NAXIS2', 'PCOUNT', 'GCOUNT', 'TFIELDS']
  if (!Array.isArray(hdu.cards) || !(hdu.data instanceof Uint8Array)) {
    throw invalidInput('FITS requires compressed image cards and bytes')
  }
  if (hdu.cards.length >= remaining * 36) throw limitExceeded('FITS exceeds maxHeaderBlocks')
  const values = new Map<string, FitsHeaderValue>()
  for (const [index, pair] of hdu.cards.entries()) {
    if (!Array.isArray(pair) || pair.length !== 2)
      throw invalidInput('Invalid compressed image card')
    const [key, value] = pair
    if (
      typeof key !== 'string' ||
      values.has(key) ||
      (index < required.length
        ? key !== required[index]
        : !/^(?:Z[A-Z0-9_-]{1,7}|T(?:TYPE|FORM)\d{1,3}|BSCALE|BZERO|BLANK)$/u.test(key))
    ) {
      throw invalidInput('Invalid compressed FITS structural keyword')
    }
    values.set(key, value)
    cards.push(valueCard(key, value))
  }
  const size = (key: string): number => {
    const value = values.get(key)
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
      throw invalidInput('Invalid compressed FITS table dimensions')
    return value
  }
  if (
    size('BITPIX') !== 8 ||
    size('NAXIS') !== 2 ||
    size('GCOUNT') !== 1 ||
    !size('TFIELDS') ||
    size('TFIELDS') > 999 ||
    values.get('ZIMAGE') !== true ||
    size('NAXIS1') * size('NAXIS2') + size('PCOUNT') !== hdu.data.length
  ) {
    throw invalidInput('Inconsistent compressed FITS extension')
  }
}

const planFile = (
  options: FitsWriteOptions,
): { hdus: HduPlan[]; length: number; maxTileBandBytes: number } => {
  if (!options || typeof options !== 'object') throw invalidInput('FITS requires write options')
  throwIfAborted(options.signal)
  if (options.checksum !== undefined && typeof options.checksum !== 'boolean') {
    throw invalidInput('FITS checksum must be a boolean')
  }
  const maxBytes = positiveInteger(
    options.maxOutputBytes ?? defaultImageLimits.maxInputBytes,
    'maxOutputBytes',
  )
  const maxTileBandBytes = positiveInteger(
    options.maxTileBandBytes ?? 8 * 1024 * 1024,
    'maxTileBandBytes',
  )
  let remaining = positiveInteger(options.maxHeaderBlocks ?? 1024, 'maxHeaderBlocks')
  if (options.extensions !== undefined && !Array.isArray(options.extensions)) {
    throw invalidInput('FITS extensions must be an array')
  }
  const extensions: readonly FitsExtension[] = options.extensions ?? []
  if (extensions.length >= remaining) throw limitExceeded('FITS exceeds maxHeaderBlocks')
  let length = 0
  const hdus: HduPlan[] = []
  for (let index = 0; index <= extensions.length; index += 1) {
    const primary = index === 0
    const hdu: FitsWriteOptions | FitsExtension | undefined = primary
      ? options
      : extensions[index - 1]
    if (!hdu || typeof hdu !== 'object')
      throw invalidInput('FITS requires an image for each extension')
    const cards = [primary ? valueCard('SIMPLE', true) : valueCard('XTENSION', 'IMAGE')]
    let image: ImagePlan | undefined
    let table: Uint8Array | undefined
    let asciiTable = false
    if ('kind' in hdu) {
      if (primary || 'dimensions' in hdu)
        throw invalidInput('FITS tables must be separate extensions')
      asciiTable = hdu.kind === 'ascii'
      cards[0] = valueCard('XTENSION', asciiTable ? 'TABLE' : 'BINTABLE')
      if (hdu.kind === 'binary-extension') {
        compressedCards(hdu, cards, remaining)
        table = hdu.data
      } else {
        const plan = planFitsTable(hdu, maxBytes - length - blockBytes, options.signal)
        for (const [key, value] of plan.cards) cards.push(valueCard(key, value))
        table = plan.data
      }
    } else if (hdu.dimensions === undefined) {
      if (
        !primary ||
        extensions.length === 0 ||
        hdu.values !== undefined ||
        hdu.blocks !== undefined ||
        hdu.sampleType !== undefined ||
        hdu.bscale !== undefined ||
        hdu.bzero !== undefined ||
        hdu.blank !== undefined
      ) {
        throw invalidInput('FITS requires dimensions for each image')
      }
      cards.push(valueCard('BITPIX', 8), valueCard('NAXIS', 0), valueCard('EXTEND', true))
    } else {
      image = planImage(hdu, cards, primary, extensions.length > 0)
    }
    const paddedLength = Math.ceil((image?.length ?? table?.length ?? 0) / blockBytes) * blockBytes
    if (length + paddedLength + blockBytes > maxBytes)
      throw limitExceeded('FITS exceeds maxOutputBytes')
    const checksumOffset = options.checksum ? cards.length * 80 : undefined
    if (options.checksum)
      cards.push(valueCard('DATASUM', '0'), valueCard('CHECKSUM', '0'.repeat(16)))
    const header = encodeHeader(
      cards,
      hdu,
      remaining,
      maxBytes - length - paddedLength,
      table !== undefined,
    )
    remaining -= header.length / blockBytes
    length += header.length + paddedLength
    hdus.push({ header, image, paddedLength, table, asciiTable, checksumOffset })
  }
  return { hdus, length, maxTileBandBytes }
}

// Raster blocks already use FITS byte order. Read native arrays as raw words so
// NaN payloads and 64-bit integers survive without a round trip through Number.
export const copySamples = (
  target: Uint8Array,
  offset: number,
  source: Uint8Array,
  bytes: number,
  littleEndian: boolean,
  flipSign: boolean,
): void => {
  if (!littleEndian || bytes === 1) {
    if (source.buffer !== target.buffer || source.byteOffset !== target.byteOffset + offset) {
      target.set(source, offset)
    }
    if (flipSign) {
      for (let index = offset; index < offset + source.length; index += bytes) {
        target[index] = (target[index] ?? 0) ^ 0x80
      }
    }
    return
  }
  const input = new DataView(source.buffer, source.byteOffset, source.byteLength)
  const output = new DataView(target.buffer, target.byteOffset + offset, source.byteLength)
  // Toggling the high bit applies the exact signed/unsigned offset in one pass.
  if (bytes === 2) {
    const mask = flipSign ? 0x8000 : 0
    for (let i = 0; i < source.length; i += 2) output.setUint16(i, input.getUint16(i, true) ^ mask)
  } else if (bytes === 4) {
    const mask = flipSign ? 0x80000000 : 0
    for (let i = 0; i < source.length; i += 4) output.setUint32(i, input.getUint32(i, true) ^ mask)
  } else {
    const mask = flipSign ? 0x80000000 : 0
    for (let i = 0; i < source.length; i += 8) {
      output.setUint32(i, input.getUint32(i + 4, true) ^ mask)
      output.setUint32(i + 4, input.getUint32(i, true))
    }
  }
}

// The tiled reader walks left to right, possibly yielding several strips
// down one tile before advancing to the right. The first tile fixes the band
// height. Every other tile in this band must cover exactly the same rows.
class TileBand {
  x = 0
  width = 0
  filled = 0
  height = 0
  data: Uint8Array

  constructor(data: Uint8Array | undefined) {
    this.data = data ?? new Uint8Array(0)
  }

  append(
    block: RasterBlock,
    x: number,
    y: number,
    rowBytes: number,
    bytes: number,
    maximum: number,
  ): boolean {
    if (this.width === 0) this.width = block.width
    if (x === this.x + this.width && this.filled > 0) {
      if (this.height && this.filled !== this.height) throw invalidInput('FITS tile leaves a gap')
      this.height = this.filled
      this.x = x
      this.width = block.width
      this.filled = 0
    }
    const bottom = y + block.height
    if (
      x !== this.x ||
      y !== this.filled ||
      block.width !== this.width ||
      (this.height && bottom > this.height)
    ) {
      throw invalidInput('FITS tiles must be contiguous and in row-major tile order')
    }
    const required = bottom * rowBytes
    if (required > maximum) throw limitExceeded('FITS tiles exceed maxTileBandBytes')
    if (required > this.data.length) {
      const next = allocate(Math.min(maximum, Math.max(required, this.data.length * 2)))
      next.set(this.data)
      this.data = next
    }
    for (let row = 0; row < block.height; row++) {
      const start = row * block.stride
      this.data.set(
        block.data.subarray(start, start + block.width * bytes),
        (row + y) * rowBytes + x * bytes,
      )
    }
    this.filled = bottom
    return (x + this.width) * bytes === rowBytes && bottom === this.height
  }
}

export async function* sampleStrips(
  image: ImagePlan,
  maxTileBandBytes: number,
  target: Uint8Array | undefined,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const { source, width, height, sampleType } = image
  if (ArrayBuffer.isView(source)) {
    if (source.byteLength !== image.length) throw invalidInput('FITS sample array changed size')
    yield new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    return
  }
  let rows = 0
  let band: TileBand | undefined
  let scratch: Uint8Array | undefined
  let originX: number | undefined
  let originY: number | undefined
  for await (const block of source) {
    if (!block || typeof block !== 'object') throw invalidInput('FITS requires raster blocks')
    try {
      throwIfAborted(signal)
      if (!block.format || typeof block.format.planar !== 'boolean')
        throw invalidInput('Invalid FITS raster block format')
      if (block.format.channels !== 1)
        throw unsupportedOperation('FITS requires single-channel raster blocks')
      if (block.format.sampleType !== sampleType || !(block.data instanceof Uint8Array)) {
        throw invalidInput(
          'FITS raster block sample type or bytes do not match the declared format',
        )
      }
      const { bytesPerSample } = validateRasterBlock(block)
      originX ??= block.x
      originY ??= block.y
      const top = rows % height
      const x = block.x - originX
      const y = block.y - originY - top
      if (
        !Number.isSafeInteger(block.x) ||
        !Number.isSafeInteger(block.y) ||
        !Number.isSafeInteger(block.x + block.width) ||
        !Number.isSafeInteger(block.y + block.height) ||
        originX < 0 ||
        originY < 0 ||
        x < 0 ||
        y < 0 ||
        x + block.width > width ||
        top + y + block.height > height ||
        rows >= image.rows
      ) {
        throw invalidInput('FITS raster block is outside the selected plane')
      }
      const rowBytes = width * bytesPerSample
      if (block.width === width && !band) {
        if (y !== 0) throw invalidInput('FITS raster rows are out of order')
        if (block.stride === rowBytes) yield block.data.subarray(0, block.height * rowBytes)
        else {
          for (let row = 0; row < block.height; row += 1) {
            const start = row * block.stride
            yield block.data.subarray(start, start + rowBytes)
          }
        }
        rows += block.height
      } else {
        if (!band) {
          band = new TileBand(target?.subarray(rows * rowBytes) ?? scratch)
          scratch = undefined
        }
        if (band.append(block, x, y, rowBytes, bytesPerSample, maxTileBandBytes)) {
          yield band.data.subarray(0, band.height * rowBytes)
          rows += band.height
          if (!target) scratch = band.data
          band = undefined
        }
      }
    } finally {
      block.release?.()
    }
    throwIfAborted(signal)
  }
  if (rows !== image.rows)
    throw invalidInput('FITS raster blocks ended before the image was complete')
}

const emitFile = async (
  hdus: readonly HduPlan[],
  output: ImageSink | Uint8Array,
  maxTileBandBytes: number,
  signal?: AbortSignal,
): Promise<void> => {
  let offset = 0
  for (const { header, image, paddedLength, table, asciiTable } of hdus) {
    throwIfAborted(signal)
    if (output instanceof Uint8Array) output.set(header, offset)
    else {
      for (let start = 0; start < header.length; start += pageBytes) {
        // A worker sink can transfer a chunk's buffer. Keep later pages independent.
        await output.write(
          header.length <= pageBytes ? header : header.slice(start, start + pageBytes),
        )
        throwIfAborted(signal)
      }
    }
    offset += header.length
    if (table) {
      for (let start = 0; start < paddedLength; start += pageBytes) {
        throwIfAborted(signal)
        const end = Math.min(start + pageBytes, paddedLength)
        const page =
          output instanceof Uint8Array
            ? output.subarray(offset + start, offset + end)
            : allocate(end - start)
        page.set(table.subarray(start, end))
        if (asciiTable && end > table.length) page.fill(32, table.length - start)
        if (!(output instanceof Uint8Array)) await output.write(page)
      }
      offset += paddedLength
      continue
    }
    if (!image) continue
    const bytes = rasterSampleBytes(image.sampleType)
    const littleEndian = nativeLittleEndian && ArrayBuffer.isView(image.source)
    let written = 0
    let page =
      output instanceof Uint8Array
        ? output.subarray(offset, offset + paddedLength)
        : new Uint8Array(Math.min(pageBytes, paddedLength))
    let used = 0
    for await (const strip of sampleStrips(
      image,
      maxTileBandBytes,
      output instanceof Uint8Array ? page : undefined,
      signal,
    )) {
      throwIfAborted(signal)
      if (written + used + strip.length > image.length)
        throw invalidInput('FITS raster exceeds image size')
      for (let start = 0; start < strip.length; ) {
        const count = Math.min(page.length - used, strip.length - start)
        copySamples(
          page,
          used,
          strip.subarray(start, start + count),
          bytes,
          littleEndian,
          image.flipSign,
        )
        used += count
        start += count
        if (used === page.length && !(output instanceof Uint8Array)) {
          await output.write(page)
          throwIfAborted(signal)
          written += used
          used = 0
          page = new Uint8Array(Math.min(pageBytes, paddedLength - written))
        }
      }
    }
    throwIfAborted(signal)
    if (written + used !== image.length)
      throw invalidInput('FITS image byte count changed while writing')
    // The last page already has zeroes through the next 2880-byte boundary.
    if (used > 0 && !(output instanceof Uint8Array)) await output.write(page)
    offset += paddedLength
  }
  throwIfAborted(signal)
}

const fillChecksums = (hdus: readonly HduPlan[], output: Uint8Array): void => {
  let start = 0
  const encoder = new TextEncoder()
  for (const { header, paddedLength, checksumOffset } of hdus) {
    if (checksumOffset === undefined) return
    const body = start + header.length
    const end = body + paddedLength
    const dataSum = fitsChecksum(output.subarray(body, end))
    encoder.encodeInto(
      valueCard('DATASUM', String(dataSum)),
      output.subarray(start + checksumOffset),
    )
    const sum = fitsChecksum(output.subarray(start, body), dataSum)
    encoder.encodeInto(encodeFitsChecksum(sum), output.subarray(start + checksumOffset + 80 + 11))
    start = end
  }
}

/** Encode a primary array and image or table extensions into one pre-sized output. */
export const encodeFits = async (options: FitsWriteOptions): Promise<Uint8Array<ArrayBuffer>> => {
  const { hdus, length, maxTileBandBytes } = planFile(options)
  const output = allocate(length)
  await emitFile(hdus, output, maxTileBandBytes, options.signal)
  if (hdus[0]?.checksumOffset !== undefined) fillChecksums(hdus, output)
  return output
}

/**
 * Validate all headers before touching the sink. After writing starts, close on
 * success or abort on failure. Partial-width tiles also require one horizontal
 * band of scratch space. Full-width strips go straight to the output page.
 */
export const writeFits = async (options: FitsWriteOptions, sink: ImageSink): Promise<void> => {
  const { hdus, maxTileBandBytes } = planFile(options)
  const checksum = options.checksum
  if (checksum) {
    const limit = positiveInteger(
      options.maxChecksumBufferBytes ?? 8 * 1024 * 1024,
      'maxChecksumBufferBytes',
    )
    if (hdus.some((hdu) => hdu.header.length + hdu.paddedLength > limit))
      throw limitExceeded('FITS HDU exceeds maxChecksumBufferBytes')
  }
  try {
    if (!checksum) await emitFile(hdus, sink, maxTileBandBytes, options.signal)
    else {
      // A forward-only sink cannot backpatch headers after reading a one-shot source.
      for (const hdu of hdus) {
        throwIfAborted(options.signal)
        const buffer = allocate(hdu.header.length + hdu.paddedLength)
        await emitFile([hdu], buffer, maxTileBandBytes, options.signal)
        fillChecksums([hdu], buffer)
        for (let start = 0; start < buffer.length; start += pageBytes) {
          await sink.write(buffer.slice(start, start + pageBytes))
          throwIfAborted(options.signal)
        }
      }
    }
    await sink.close()
  } catch (error) {
    try {
      await sink.abort(error)
    } catch {
      // Preserve the source or write failure.
    }
    throw error
  }
}
