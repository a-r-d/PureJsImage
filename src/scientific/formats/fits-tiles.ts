import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ImageLimits } from '../../limits.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { fitsTileDecoders } from '../astronomy/fits-tiles.ts'
import type { FitsHeaderValue } from './fits.ts'
import { decodeFitsGzip, decodeFitsRice, fitsDither } from './fits-compression.ts'
import { readFitsBinaryWidth, readFitsHeapDescriptor } from './fits-tables.ts'

type Header = ReadonlyMap<string, FitsHeaderValue>

interface Pointer {
  readonly offset: number
  readonly descriptor: 'P' | 'Q'
  readonly maximum: number | undefined
}

interface Scalar {
  readonly offset: number
  readonly type: 'D' | 'E' | 'J'
}

interface Quantization {
  readonly scale: Scalar
  readonly zero: Scalar
  readonly blank: Scalar | number | undefined
  readonly seed: number | undefined
  readonly preserveZero: boolean
}

interface Rice {
  readonly blockSize: number
  readonly bytePix: 1 | 2 | 4
}

export interface FitsTileLayout {
  readonly decoders: typeof fitsTileDecoders | undefined
  readonly dimensions: readonly number[]
  readonly shape: readonly number[]
  readonly tableOffset: number
  readonly rowBytes: number
  readonly heapOffset: number
  readonly heapLength: number
  readonly pixelBytes: number
  readonly compressed: Pointer
  readonly fallback: Pointer | undefined
  readonly rawFallback: boolean
  readonly rice: Rice | undefined
  readonly compression: string
  readonly quantization: Quantization | undefined
}

const integer = (values: Header, key: string, fallback?: number): number => {
  const value = values.get(key) ?? fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw invalidInput(`FITS ${key} must be a safe integer`)
  return value
}

const parametersFor = (values: Header): Header => {
  const parameters = new Map<string, FitsHeaderValue>()
  for (const [key, name] of values) {
    if (!/^ZNAME\d+$/u.test(key) || typeof name !== 'string') continue
    const value = values.get(`ZVAL${key.slice(5)}`)
    if (value === undefined || parameters.has(name))
      throw invalidInput('FITS tile parameters are incomplete or ambiguous')
    parameters.set(name, value)
  }
  return parameters
}

const riceParameters = (values: Header, pixelBytes: number): Rice => {
  const parameters = parametersFor(values)
  const blockSize = integer(parameters, 'BLOCKSIZE', 32)
  const bytePix = integer(parameters, 'BYTEPIX', 4)
  if (blockSize !== 16 && blockSize !== 32)
    throw unsupportedOperation('FITS Rice supports block sizes 16 and 32')
  if (bytePix !== 1 && bytePix !== 2 && bytePix !== 4)
    throw unsupportedOperation('FITS Rice supports 8-, 16- and 32-bit pixels')
  if (bytePix !== pixelBytes && !(bytePix === 4 && pixelBytes < 4))
    throw unsupportedOperation('FITS Rice BYTEPIX is incompatible with ZBITPIX')
  return Object.freeze({ blockSize, bytePix })
}

interface Field {
  readonly offset: number
  readonly form: string
}

const tileFields = (values: Header, rowBytes: number): ReadonlyMap<string, Field> => {
  const count = integer(values, 'TFIELDS')
  if (count < 1 || count > 999) throw invalidInput('FITS tiled image requires 1 to 999 columns')
  const fields = new Map<string, Field>()
  let offset = 0
  for (let i = 1; i <= count; i++) {
    const form = values.get(`TFORM${i}`)
    const name = values.get(`TTYPE${i}`)
    if (typeof form !== 'string') throw invalidInput(`Missing FITS TFORM${i}`)
    if (typeof name === 'string') {
      const key = name.trim().toUpperCase()
      if (fields.has(key)) throw invalidInput(`Ambiguous FITS tile column ${key}`)
      fields.set(key, { offset, form })
      if (values.has(`TSCAL${i}`) || values.has(`TZERO${i}`) || values.has(`TNULL${i}`))
        throw unsupportedOperation('Scaled or nullable FITS tile columns are unsupported')
    }
    offset += readFitsBinaryWidth(form)
    if (offset > rowBytes) throw invalidInput('FITS tile columns exceed NAXIS1')
  }
  if (offset !== rowBytes) throw invalidInput('FITS tile columns do not fill NAXIS1')
  return fields
}

const pointer = (field: Field | undefined, expected: string): Pointer => {
  const match = field?.form.match(/^1?([PQ])([A-Z])(?:\((\d*)\))?$/u)
  const descriptor = match?.[1]
  if (field === undefined || (descriptor !== 'P' && descriptor !== 'Q') || match?.[2] !== expected)
    throw invalidInput('FITS tile data requires a matching P or Q array descriptor')
  const maximum = match[3] ? Number(match[3]) : undefined
  if (maximum !== undefined && !Number.isSafeInteger(maximum))
    throw limitExceeded('FITS tile descriptor maximum is unsafe')
  return Object.freeze({ offset: field.offset, descriptor, maximum })
}

const scalar = (field: Field | undefined, isBlank = false): Scalar => {
  const type = field?.form.replace(/^1/u, '')
  if (
    field === undefined ||
    (type !== 'D' && type !== 'E' && type !== 'J') ||
    (type === 'J') !== isBlank
  )
    throw unsupportedOperation('FITS tile scales require E/D columns and ZBLANK requires J')
  return Object.freeze({ offset: field.offset, type })
}

const quantizationFor = (
  values: Header,
  fields: ReadonlyMap<string, Field>,
  bitpix: number,
): Quantization | undefined => {
  const mode = values.get('ZQUANTIZ')
  if (values.has('ZSCALE') || values.has('ZZERO'))
    throw unsupportedOperation('FITS header-wide tile scaling is unsupported')
  if (!fields.has('ZSCALE') && !fields.has('ZZERO')) {
    if (fields.has('ZBLANK') || values.has('ZBLANK') || (mode !== undefined && mode !== 'NONE'))
      throw unsupportedOperation('FITS quantized tiles require ZSCALE and ZZERO')
    return undefined
  }
  if (bitpix >= 0 || !fields.has('ZSCALE') || !fields.has('ZZERO'))
    throw unsupportedOperation('FITS ZSCALE and ZZERO require a floating-point tiled image')
  if (
    mode !== undefined &&
    mode !== 'NO_DITHER' &&
    mode !== 'SUBTRACTIVE_DITHER_1' &&
    mode !== 'SUBTRACTIVE_DITHER_2'
  )
    throw unsupportedOperation('FITS tile quantization mode is unsupported')
  const seed = mode === undefined || mode === 'NO_DITHER' ? undefined : integer(values, 'ZDITHER0')
  if (seed !== undefined && (seed < 1 || seed > 10000))
    throw invalidInput('FITS ZDITHER0 is outside 1 to 10000')
  if (fields.has('ZBLANK') && values.has('ZBLANK')) throw invalidInput('Ambiguous FITS ZBLANK')
  const blank = fields.has('ZBLANK')
    ? scalar(fields.get('ZBLANK'), true)
    : values.has('ZBLANK')
      ? integer(values, 'ZBLANK')
      : undefined
  if (typeof blank === 'number' && (blank < -2147483648 || blank > 2147483647))
    throw invalidInput('FITS ZBLANK is outside int32')
  return Object.freeze({
    scale: scalar(fields.get('ZSCALE')),
    zero: scalar(fields.get('ZZERO')),
    blank,
    seed,
    preserveZero: mode === 'SUBTRACTIVE_DITHER_2',
  })
}

/** FITS 4.0 section 10. Validate all table geometry without following a heap pointer. */
export const parseFitsTileLayout = (
  values: Header,
  dimensions: readonly number[],
  bitpix: number,
  compression: string,
  dataOffset: number,
  dataLength: number,
  decoders?: typeof fitsTileDecoders,
): FitsTileLayout => {
  if (
    compression !== 'RICE_1' &&
    compression !== 'RICE_ONE' &&
    compression !== 'GZIP_1' &&
    compression !== 'GZIP_2' &&
    compression !== 'HCOMPRESS_1' &&
    compression !== 'PLIO_1'
  )
    throw unsupportedOperation(`Unsupported FITS tile compression ${compression}`)
  if (integer(values, 'ZPCOUNT', 0) !== 0 || integer(values, 'ZGCOUNT', 1) !== 1)
    throw unsupportedOperation('FITS compressed random groups are unsupported')
  const rowBytes = integer(values, 'NAXIS1')
  const rows = integer(values, 'NAXIS2')
  let rowCount = 1n
  const shape = dimensions.map((length, axis) => {
    const size = integer(values, `ZTILE${axis + 1}`, axis === 0 ? length : 1)
    if (size < 1) throw invalidInput('FITS ZTILE dimensions must be positive')
    rowCount *= 1n + (BigInt(length) - 1n) / BigInt(size)
    return Math.min(size, length)
  })
  if (rowCount !== BigInt(rows)) throw invalidInput('FITS tile grid does not match NAXIS2')
  const tableLength = rowBytes * rows
  const heap = integer(values, 'THEAP', tableLength)
  if (heap < tableLength || heap > dataLength)
    throw invalidInput('FITS tiled image THEAP lies outside the heap')
  const fields = tileFields(values, rowBytes)
  if (fields.has('NULL_PIXEL_MASK') || values.has('ZMASKCMP'))
    throw unsupportedOperation('FITS tile null masks are unsupported')
  const plio = compression === 'PLIO_1'
  if (plio || compression === 'HCOMPRESS_1') {
    if (!decoders || typeof decoders[plio ? 'PLIO_1' : 'HCOMPRESS_1'] !== 'function')
      throw unsupportedOperation(
        'Include fitsTileDecoders from purejsimage/scientific/astronomy to read HCOMPRESS or PLIO',
      )
    if (bitpix !== 8 && bitpix !== 16 && bitpix !== 32)
      throw unsupportedOperation(`FITS ${compression} requires 8-, 16- or 32-bit integers`)
    if (plio) {
      if (bitpix === 16 && values.get('BZERO') === 32768)
        throw unsupportedOperation('Unsigned FITS PLIO masks wider than 8 bits are unsupported')
    } else {
      const parameters = parametersFor(values)
      if ((parameters.get('SCALE') ?? 0) !== 0 || (parameters.get('SMOOTH') ?? 0) !== 0)
        throw unsupportedOperation('FITS HCOMPRESS requires lossless, unsmoothed tiles')
      if (
        shape.length < 2 ||
        shape.slice(0, 2).some((size, axis) => ((dimensions[axis] ?? 1) % size || size) < 4) ||
        shape.slice(2).some((n) => n !== 1)
      )
        throw unsupportedOperation('FITS HCOMPRESS requires XY tiles at least 4 by 4')
    }
  }
  const compressed = pointer(fields.get('COMPRESSED_DATA'), plio ? 'I' : 'B')
  const rawFallback = fields.has('UNCOMPRESSED_DATA')
  const gzipFallback = fields.has('GZIP_COMPRESSED_DATA')
  if (rawFallback && gzipFallback) throw invalidInput('Ambiguous FITS tile fallback columns')
  const rawType =
    bitpix === 8
      ? 'B'
      : bitpix === 16
        ? 'I'
        : bitpix === 32
          ? 'J'
          : bitpix === 64
            ? 'K'
            : bitpix === -32
              ? 'E'
              : 'D'
  const fallback = rawFallback
    ? pointer(fields.get('UNCOMPRESSED_DATA'), rawType)
    : gzipFallback
      ? pointer(fields.get('GZIP_COMPRESSED_DATA'), 'B')
      : undefined
  const pixelBytes = Math.abs(bitpix) / 8
  const quantization = quantizationFor(values, fields, bitpix)
  const useRice = compression === 'RICE_1' || compression === 'RICE_ONE'
  if (useRice && bitpix < 0 && !quantization)
    throw unsupportedOperation('FITS Rice floating-point images require quantization')
  return Object.freeze({
    dimensions,
    decoders,
    shape: Object.freeze(shape),
    tableOffset: dataOffset,
    rowBytes,
    heapOffset: dataOffset + heap,
    heapLength: dataLength - heap,
    pixelBytes,
    compressed,
    fallback,
    rawFallback,
    rice: useRice ? riceParameters(values, quantization ? 4 : pixelBytes) : undefined,
    compression,
    quantization,
  })
}

const scalarValue = (row: DataView, field: Scalar): number => {
  if (field.type === 'J') return row.getInt32(field.offset)
  const value = field.type === 'D' ? row.getFloat64(field.offset) : row.getFloat32(field.offset)
  if (!Number.isFinite(value)) throw invalidInput('FITS tile scaling must be finite')
  return value
}

const restoreFloating = (
  bytes: Uint8Array,
  pixelBytes: number,
  tile: number,
  scale: number,
  zero: number,
  blank: number | undefined,
  quantization: Quantization,
): Uint8Array => {
  const output = pixelBytes === 4 ? bytes : new Uint8Array(bytes.length * 2)
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const result = new DataView(output.buffer, output.byteOffset, output.length)
  const random = fitsDither(tile, quantization.seed)
  for (let i = 0; i < bytes.length / 4; i++) {
    const integer = input.getInt32(i * 4)
    let value = random ? integer - random() + 0.5 : integer
    value =
      integer === blank
        ? Number.NaN
        : // FITS 4.0 reserves -2147483647. Astropy/CFITSIO also emits -2147483646.
          quantization.preserveZero && (integer === -2147483647 || integer === -2147483646)
          ? 0
          : value * scale + zero
    if (pixelBytes === 4) result.setFloat32(i * 4, value)
    else result.setFloat64(i * 8, value)
  }
  return output
}

const narrowRice = (bytes: Uint8Array, pixelBytes: number): Uint8Array => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  for (let i = 0; i < bytes.length / 4; i++) {
    const value = view.getInt32(i * 4)
    if (pixelBytes === 1) {
      if (value < 0 || value > 255) throw invalidInput('FITS Rice sample exceeds uint8')
      view.setUint8(i, value)
    } else {
      if (value < -32768 || value > 32767) throw invalidInput('FITS Rice sample exceeds int16')
      view.setInt16(i * 2, value)
    }
  }
  return bytes.subarray(0, (bytes.length / 4) * pixelBytes)
}

const descriptor = (view: DataView, pointer: Pointer) => {
  const result = readFitsHeapDescriptor(view, pointer.offset, pointer.descriptor)
  if (pointer.maximum !== undefined && result.count > pointer.maximum)
    throw invalidInput('FITS tile count exceeds TFORM maximum')
  return result
}

const readTile = async (
  source: ImageSource,
  layout: FitsTileLayout,
  tile: number,
  width: number,
  height: number,
  limits: Readonly<ImageLimits>,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  const { pixelBytes, rice, rowBytes, quantization, compression } = layout
  const pixels = width * height
  const sampleBytes = quantization ? 4 : pixelBytes
  // The H-transform needs additional coefficient and significance buffers.
  const bytes =
    pixels *
    (compression === 'HCOMPRESS_1' ? pixelBytes + 10 : Math.max(pixelBytes, rice?.bytePix ?? 0))
  if (
    !Number.isSafeInteger(bytes) ||
    bytes > Math.min(0xffff_ffff, limits.maxDecodedBytes) ||
    pixels > limits.maxPixels
  )
    throw limitExceeded('FITS tile exceeds the decoded pixel or byte limit')
  if (rowBytes > Math.min(limits.maxInputBytes, 0xffff_ffff))
    throw limitExceeded('FITS tile descriptor row exceeds the input limit')
  const options = signal === undefined ? {} : { signal }
  const row = await readExactly(source, layout.tableOffset + tile * rowBytes, rowBytes, options)
  const view = new DataView(row.buffer, row.byteOffset, row.length)
  const main = descriptor(view, layout.compressed)
  const fallback = layout.fallback && descriptor(view, layout.fallback)
  if ((main.count === 0) === ((fallback?.count ?? 0) === 0))
    throw invalidInput('FITS tile must have exactly one payload')
  const selected = main.count > 0 ? main : fallback
  if (!selected) throw invalidInput('Missing FITS tile data')
  const raw = main.count === 0 && layout.rawFallback
  if (raw && selected.count !== pixels) throw invalidInput('FITS raw tile pixel count mismatch')
  // PLIO descriptors count 16-bit words. Offsets and gzip fallback counts are bytes.
  const length = raw
    ? pixels * pixelBytes
    : selected.count * (main.count && compression === 'PLIO_1' ? 2 : 1)
  if (!Number.isSafeInteger(length)) throw limitExceeded('FITS tile byte length is unsafe')
  if (selected.offset > layout.heapLength - length)
    throw invalidInput('FITS tile pointer lies outside the heap')
  if (length > Math.min(limits.maxInputBytes, 0xffff_ffff))
    throw limitExceeded('FITS tile exceeds maxInputBytes')
  // A source may reuse its buffer as soon as the heap read begins.
  const scale = quantization && main.count ? scalarValue(view, quantization.scale) : 1
  const zero = quantization && main.count ? scalarValue(view, quantization.zero) : 0
  const blank =
    typeof quantization?.blank === 'object'
      ? scalarValue(view, quantization.blank)
      : quantization?.blank
  if (scale === 0) throw invalidInput('FITS quantized tile has zero scale')
  const payload = await readExactly(source, layout.heapOffset + selected.offset, length, options)
  if (raw) return Uint8Array.from(payload)
  if (main.count === 0)
    return decodeFitsGzip(payload, pixels * pixelBytes, pixelBytes, false, signal)
  if (layout.decoders && compression === 'PLIO_1')
    return layout.decoders.PLIO_1(payload, pixels, pixelBytes, signal)
  if (layout.decoders && compression === 'HCOMPRESS_1')
    return layout.decoders.HCOMPRESS_1(payload, width, height, pixelBytes, signal)
  const data = rice
    ? decodeFitsRice(payload, pixels, rice.bytePix, rice.blockSize)
    : await decodeFitsGzip(
        payload,
        pixels * sampleBytes,
        sampleBytes,
        compression === 'GZIP_2',
        signal,
      )
  if (quantization) return restoreFloating(data, pixelBytes, tile, scale, zero, blank, quantization)
  return rice && rice.bytePix !== pixelBytes ? narrowRice(data, pixelBytes) : data
}

interface Region {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface TileIntersection extends Region {
  readonly stride: number
  readonly data: Uint8Array
}

/** Visit intersecting tiles in FITS order. Keep at most one decompressed tile live. */
export async function* readFitsTiles(
  source: ImageSource,
  layout: FitsTileLayout,
  higherAxes: readonly number[],
  region: Region,
  limits: Readonly<ImageLimits>,
  signal?: AbortSignal,
): AsyncGenerator<TileIntersection> {
  const { shape, dimensions, pixelBytes } = layout
  const width = dimensions[0] ?? 1
  const height = dimensions[1] ?? 1
  const tileWidth = shape[0] ?? 1
  const tileHeight = shape[1] ?? 1
  const columns = Math.ceil(width / tileWidth)
  let tileBase = 0
  let tileStride = columns * Math.ceil(height / tileHeight)
  let plane = 0
  let planeCount = 1
  for (let axis = 2; axis < dimensions.length; axis++) {
    const size = shape[axis] ?? 1
    const length = dimensions[axis] ?? 1
    const index = higherAxes[axis - 2] ?? 0
    const cell = Math.floor(index / size)
    tileBase += tileStride * cell
    tileStride *= Math.ceil(length / size)
    plane += planeCount * (index % size)
    planeCount *= Math.min(size, length - cell * size)
    if (!Number.isSafeInteger(planeCount) || planeCount > limits.maxPixels)
      throw limitExceeded('FITS tile depth exceeds maxPixels')
  }

  const endX = region.x + region.width
  const endY = region.y + region.height
  for (let top = Math.floor(region.y / tileHeight) * tileHeight; top < endY; top += tileHeight) {
    const rows = Math.min(tileHeight, height - top)
    const y = Math.max(region.y, top)
    for (let left = Math.floor(region.x / tileWidth) * tileWidth; left < endX; left += tileWidth) {
      throwIfAborted(signal)
      const cols = Math.min(tileWidth, width - left)
      const x = Math.max(region.x, left)
      const tile = tileBase + (top / tileHeight) * columns + left / tileWidth
      const bytes = await readTile(source, layout, tile, cols, rows * planeCount, limits, signal)
      throwIfAborted(signal)
      const offset = ((plane * rows + y - top) * cols + x - left) * pixelBytes
      yield {
        x,
        y,
        width: Math.min(endX, left + cols) - x,
        height: Math.min(endY, top + rows) - y,
        stride: cols * pixelBytes,
        data: bytes.subarray(offset),
      }
    }
  }
}
