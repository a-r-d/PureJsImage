import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { defaultImageLimits } from '../../limits.ts'
import type { ImageSink } from '../../sink.ts'
import type { FitsHeaderValue } from './fits.ts'
import { encodeFitsRice, fitsDither } from './fits-compression.ts'
import { checkFitsHcompressTile, encodeFitsHcompress } from './fits-hcompress.ts'
import { checkFitsPlioTile, encodeFitsPlio } from './fits-plio.ts'
import {
  copySamples,
  encodeFits,
  type FitsBinaryExtension,
  type FitsImageWriteOptions,
  type FitsWriteOptions,
  type ImagePlan,
  nativeLittleEndian,
  planImage,
  sampleStrips,
  storage,
  writeFits,
} from './fits-writer.ts'

export type FitsTileCompression = 'RICE_1' | 'GZIP_1' | 'GZIP_2' | 'HCOMPRESS_1' | 'PLIO_1'

/** Lossy. The step is in stored sample units before BSCALE and BZERO. */
export type FitsQuantizationOptions = { readonly step: number } & (
  | { readonly mode: 'NO_DITHER'; readonly seed?: never }
  | { readonly mode: 'SUBTRACTIVE_DITHER_1' | 'SUBTRACTIVE_DITHER_2'; readonly seed: number }
)

export type FitsCompressedWriteOptions = FitsImageWriteOptions &
  AbortOptions & {
    readonly compression: FitsTileCompression
    /** [width, height] in XY pixels. Each higher-axis index starts a fresh tile grid. */
    readonly tile?: readonly [number, number]
    /** Explicit opt-in for floating-point Rice compression. */
    readonly quantization?: FitsQuantizationOptions
    /** Bound stored samples in one tile. Defaults to 8 MiB. */
    readonly maxTileBytes?: number
    /** Per-band bound for asynchronous raster input. Defaults to 8 MiB. */
    readonly maxTileBandBytes?: number
    /** Bounds descriptor rows and compressor invocations. Defaults to one million. */
    readonly maxTiles?: number
    /** Bounds the compressed extension body and the final padded file. Defaults to 128 MiB. */
    readonly maxOutputBytes?: number
  }

const positive = (n: number, name: string): number => {
  if (!Number.isSafeInteger(n) || n < 1)
    throw invalidInput(`FITS ${name} must be a positive safe integer`)
  return n
}

const checkCompression = (
  compression: FitsTileCompression,
  bitpix: number,
  q: FitsQuantizationOptions | undefined,
): void => {
  if (!['RICE_1', 'GZIP_1', 'GZIP_2', 'HCOMPRESS_1', 'PLIO_1'].includes(compression))
    throw unsupportedOperation('Unknown FITS tile compression')
  if (q !== undefined) {
    if (bitpix >= 0 || compression !== 'RICE_1')
      throw unsupportedOperation('FITS quantization requires floating-point Rice input')
    if (!q || !Number.isFinite(q.step) || q.step <= 0)
      throw invalidInput('FITS quantization step must be positive and finite')
    if (q.mode === 'NO_DITHER') {
      if (q.seed !== undefined) throw invalidInput('FITS NO_DITHER cannot have a seed')
    } else if (q.mode === 'SUBTRACTIVE_DITHER_1' || q.mode === 'SUBTRACTIVE_DITHER_2') {
      if (!Number.isInteger(q.seed) || q.seed < 1 || q.seed > 10000)
        throw invalidInput('FITS dither seed must be an integer between 1 and 10000')
    } else throw unsupportedOperation('Unknown FITS quantization mode')
  } else if (
    (bitpix < 0 || bitpix === 64) &&
    compression !== 'GZIP_1' &&
    compression !== 'GZIP_2'
  ) {
    throw unsupportedOperation(
      'Use GZIP_1 or GZIP_2 for lossless FITS floating-point or 64-bit storage',
    )
  }
}

// FITS 4.0 §10.2 eqs. (12)-(14). Center the int32 range on the tile.
// Keep the source intact for the lossless fallback if a single value fails.
const quantize = (bytes: Uint8Array, width: number, tile: number, q: FitsQuantizationOptions) => {
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const valueAt = (offset: number) =>
    width === 4 ? input.getFloat32(offset) : input.getFloat64(offset)
  let min = Infinity
  let max = -Infinity
  for (let offset = 0; offset < bytes.length; offset += width) {
    const v = valueAt(offset)
    if (Number.isNaN(v)) continue
    if (!Number.isFinite(v)) return undefined
    min = Math.min(min, v)
    max = Math.max(max, v)
  }
  const zero = min === Infinity ? 0 : min / 2 + max / 2
  const random = fitsDither(tile, q.seed)
  const encoded = new Uint8Array((bytes.length / width) * 4)
  const output = new DataView(encoded.buffer)
  for (let i = 0; i < bytes.length / width; i++) {
    const v = valueAt(i * width)
    const r = random?.() ?? 0.5
    let code: number
    if (Number.isNaN(v)) code = -2147483648
    // CFITSIO and Astropy recognize this reserved value for exact zero.
    else if (v === 0 && q.mode === 'SUBTRACTIVE_DITHER_2') code = -2147483646
    else {
      code = Math.round((v - zero) / q.step + r - 0.5)
      if (!Number.isInteger(code) || code < -2147483638 || code > 2147483647) return undefined
      const restored = (code - r + 0.5) * q.step + zero
      if (!Number.isFinite(width === 4 ? Math.fround(restored) : restored)) return undefined
    }
    output.setInt32(i * 4, code)
  }
  return { encoded, zero }
}

const gzipStream = (): CompressionStream => {
  try {
    return new CompressionStream('gzip')
  } catch {
    throw unsupportedOperation('This runtime does not provide gzip CompressionStream')
  }
}

/** Stream a complete .fits.gz to a sink. The FITS file and gzip stream have separate byte limits. */
export const writeFitsGzip = async (
  options: FitsWriteOptions & { readonly maxGzipBytes?: number },
  sink: ImageSink,
): Promise<void> => {
  throwIfAborted(options.signal)
  const limit = positive(options.maxGzipBytes ?? defaultImageLimits.maxInputBytes, 'maxGzipBytes')
  const stream = gzipStream()
  const writer = stream.writable.getWriter()
  let size = 0
  const drain = stream.readable.pipeTo(
    new WritableStream<Uint8Array>({
      async write(chunk) {
        size += chunk.length
        if (size > limit) throw limitExceeded('FITS gzip exceeds maxGzipBytes')
        await sink.write(chunk)
      },
    }),
    options.signal === undefined ? {} : { signal: options.signal },
  )
  // A sink failure can arrive before the next call to writer.write.
  void drain.catch(() => undefined)
  try {
    await writeFits(options, {
      write: (chunk) => writer.write(Uint8Array.from(chunk)),
      close: () => writer.close(),
      abort: (reason) => writer.abort(reason),
    })
    await drain
    throwIfAborted(options.signal)
    await sink.close()
  } catch (error) {
    await writer.abort(error).catch(() => undefined)
    await drain.catch(() => undefined)
    await sink.abort(error).catch(() => undefined)
    throw error
  } finally {
    writer.releaseLock()
  }
}

// Keep the table and heap together. Grow geometrically so that millions of
// small tiles do not leave millions of compressed arrays pinned in memory.
class TileTable {
  data: Uint8Array<ArrayBuffer>
  length: number
  readonly limit: number
  constructor(bytes: number, limit: number) {
    if (!Number.isSafeInteger(bytes) || bytes >= limit)
      throw limitExceeded('FITS tile table exceeds maxOutputBytes or descriptor limit')
    this.data = new Uint8Array(bytes)
    this.length = bytes
    this.limit = limit
  }
  append(chunk: Uint8Array): void {
    const end = this.length + chunk.length
    if (end > this.limit)
      throw limitExceeded('FITS tile heap exceeds maxOutputBytes or descriptor limit')
    if (end > this.data.length) {
      const next = new Uint8Array(Math.min(this.limit, Math.max(end, 2 * this.data.length)))
      next.set(this.data)
      this.data = next
    }
    this.data.set(chunk, this.length)
    this.length = end
  }
  async gzip(bytes: Uint8Array<ArrayBuffer>, bytePix: number, signal?: AbortSignal): Promise<void> {
    let source = bytes
    if (bytePix > 1) {
      source = new Uint8Array(bytes.length)
      let offset = 0
      for (let byte = 0; byte < bytePix; byte++) {
        for (let i = byte; i < bytes.length; i += bytePix) source[offset++] = bytes[i] ?? 0
      }
    }
    const stream = new Blob([source]).stream().pipeThrough(gzipStream())
    await stream.pipeTo(
      new WritableStream<Uint8Array>({ write: (chunk) => this.append(chunk) }),
      signal === undefined ? {} : { signal },
    )
  }
}

interface Tile {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array<ArrayBuffer>
}

// Native arrays can be sampled directly. For asynchronous input, sampleStrips
// first resolves partial-width input tiles, then we gather one output band.
async function* imageTiles(
  image: ImagePlan,
  tileWidth: number,
  tileHeight: number,
  bytes: number,
  bandLimit: number,
  signal?: AbortSignal,
): AsyncGenerator<Tile> {
  const { width, height, source, flipSign } = image
  const rowBytes = width * bytes
  const native = ArrayBuffer.isView(source)
  const little = native && nativeLittleEndian
  const scratch = new Uint8Array(tileWidth * tileHeight * bytes)
  function* tiles(data: Uint8Array, rows: number): Generator<Tile> {
    for (let x = 0; x < width; x += tileWidth) {
      throwIfAborted(signal)
      if (data.length < rowBytes * rows) throw invalidInput('FITS input array changed size')
      const cols = Math.min(width - x, tileWidth)
      for (let y = 0; y < rows; y++) {
        const start = y * rowBytes + x * bytes
        copySamples(
          scratch,
          y * cols * bytes,
          data.subarray(start, start + cols * bytes),
          bytes,
          little,
          flipSign,
        )
      }
      yield { width: cols, height: rows, data: scratch.subarray(0, rows * cols * bytes) }
    }
  }
  if (native) {
    const input = new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    for (let plane = 0; plane < image.rows; plane += height) {
      for (let y = 0; y < height; y += tileHeight) {
        if (input.length !== image.length) throw invalidInput('FITS input array changed size')
        yield* tiles(input.subarray((plane + y) * rowBytes), Math.min(tileHeight, height - y))
      }
    }
    return
  }
  const bandBytes = rowBytes * tileHeight
  if (bandBytes > bandLimit || bandBytes > 0xffff_ffff)
    throw limitExceeded('FITS output band exceeds maxTileBandBytes')
  const band = new Uint8Array(bandBytes)
  let row = 0
  for await (const strip of sampleStrips(image, bandLimit, undefined, signal)) {
    for (let start = 0; start < strip.length; ) {
      const top = (row % height) % tileHeight
      const rows = Math.min(tileHeight - top, height - (row % height))
      const count = Math.min(rows, (strip.length - start) / rowBytes)
      band.set(strip.subarray(start, start + count * rowBytes), top * rowBytes)
      row += count
      start += count * rowBytes
      if (rows === count) yield* tiles(band, top + count)
    }
  }
}

type Card = readonly [string, FitsHeaderValue]

/** Build a BINTABLE image extension for encodeFits or writeFits. The compressed heap stays in memory. */
export const createFitsCompressedExtension = async (
  options: FitsCompressedWriteOptions,
): Promise<FitsBinaryExtension> => {
  if (!options || typeof options !== 'object')
    throw invalidInput('FITS compression requires image options')
  const { compression, signal, tile, bzero, bscale, blank } = options
  const q = options.quantization === undefined ? undefined : { ...options.quantization }
  throwIfAborted(signal)
  const image = planImage(options, [], false, false)
  if (options.dimensions.length > 99)
    throw unsupportedOperation('FITS compressed arrays support up to 99 dimensions')
  const dimensions = [...options.dimensions]
  const { width, height } = image
  const { bitpix, offset } = storage(image.sampleType)
  const bytes = Math.abs(bitpix) / 8
  checkCompression(compression, bitpix, q)
  const plio = compression === 'PLIO_1'
  const hcompress = compression === 'HCOMPRESS_1'
  if (plio && (offset !== undefined || (bitpix === 16 && bzero === 32768)))
    throw unsupportedOperation('Use uint8, int16 or int32 for PLIO masks')
  if (bitpix === 64 && (blank !== undefined || (bscale ?? 1) !== 1 || (bzero ?? 0) !== 0))
    throw unsupportedOperation('FITS 64-bit integer tiles require unscaled values without BLANK')
  if (tile !== undefined && (!Array.isArray(tile) || tile.length !== 2))
    throw invalidInput('FITS tile requires width and height')
  const tw = Math.min(
    width,
    positive(tile === undefined ? (hcompress ? width : 256) : tile[0], 'tile width'),
  )
  const th = Math.min(
    height,
    positive(tile === undefined ? (hcompress ? height : 256) : tile[1], 'tile height'),
  )
  if (plio) checkFitsPlioTile(tw * th, bytes)
  if (hcompress) {
    checkFitsHcompressTile(tw, th, bytes)
    checkFitsHcompressTile(width % tw || tw, height % th || th, bytes)
  }
  if (
    tw * th * bytes >
    Math.min(positive(options.maxTileBytes ?? 8 * 1024 * 1024, 'maxTileBytes'), 0x3fff_ffff)
  )
    throw limitExceeded('FITS tile exceeds maxTileBytes or allocation limit')
  const bandLimit = positive(options.maxTileBandBytes ?? 8 * 1024 * 1024, 'maxTileBandBytes')
  const count = Math.ceil(width / tw) * Math.ceil(height / th) * (image.rows / height)
  if (count > positive(options.maxTiles ?? 1_000_000, 'maxTiles'))
    throw limitExceeded('FITS exceeds maxTiles')
  const rowBytes = q ? 32 : 8
  const tableBytes = count * rowBytes
  const limit = Math.min(
    positive(options.maxOutputBytes ?? defaultImageLimits.maxInputBytes, 'maxOutputBytes'),
    0x7fff_ffff,
  )
  const body = new TileTable(tableBytes, limit)
  let maxCount = 0
  let maxFallback = 0
  let index = 0
  for await (const part of imageTiles(image, tw, th, bytes, bandLimit, signal)) {
    throwIfAborted(signal)
    const start = body.length
    const quantized = q ? quantize(part.data, bytes, index, q) : undefined
    const fallback = q !== undefined && !quantized
    if (compression === 'RICE_1' && !fallback) {
      body.append(encodeFitsRice(quantized?.encoded ?? part.data, q ? 4 : bytes, 32))
    } else if (plio) {
      body.append(encodeFitsPlio(part.data, bytes, signal))
    } else if (hcompress) {
      body.append(encodeFitsHcompress(part.data, part.width, part.height, bytes, signal))
    } else {
      await body.gzip(part.data, compression === 'GZIP_2' ? bytes : 1, signal)
    }
    const row = new DataView(body.data.buffer, rowBytes * index, rowBytes)
    const length = (body.length - start) / (plio ? 2 : 1)
    if (fallback) maxFallback = Math.max(length, maxFallback)
    else maxCount = Math.max(length, maxCount)
    const pointer = fallback ? 24 : 0
    row.setInt32(pointer, length)
    row.setInt32(pointer + 4, start - tableBytes)
    if (q && quantized) {
      row.setFloat64(8, q.step)
      row.setFloat64(16, quantized.zero)
    }
    index++
  }
  throwIfAborted(signal)
  if (index !== count) throw invalidInput('FITS tile count changed during encoding')
  const cards: Card[] = [
    ['BITPIX', 8],
    ['NAXIS', 2],
    ['NAXIS1', rowBytes],
    ['NAXIS2', count],
    ['PCOUNT', body.length - tableBytes],
    ['GCOUNT', 1],
    ['TFIELDS', q ? 4 : 1],
    ['TTYPE1', 'COMPRESSED_DATA'],
    ['TFORM1', `1P${plio ? 'I' : 'B'}(${maxCount})`],
    ['ZIMAGE', true],
    ['ZBITPIX', bitpix],
    ['ZNAXIS', dimensions.length],
    ['ZCMPTYPE', compression],
  ]
  for (const [i, length] of dimensions.entries())
    cards.push([`ZNAXIS${i + 1}`, length], [`ZTILE${i + 1}`, i === 0 ? tw : i === 1 ? th : 1])
  if (compression === 'RICE_1')
    cards.push(
      ['ZNAME1', 'BLOCKSIZE'],
      ['ZVAL1', 32],
      ['ZNAME2', 'BYTEPIX'],
      ['ZVAL2', q ? 4 : bytes],
    )
  if (hcompress) cards.push(['ZNAME1', 'SCALE'], ['ZVAL1', 0], ['ZNAME2', 'SMOOTH'], ['ZVAL2', 0])
  if (q) {
    cards.push(
      ['TTYPE2', 'ZSCALE'],
      ['TFORM2', '1D'],
      ['TTYPE3', 'ZZERO'],
      ['TFORM3', '1D'],
      ['TTYPE4', 'GZIP_COMPRESSED_DATA'],
      ['TFORM4', `1PB(${maxFallback})`],
      ['ZQUANTIZ', q.mode],
      ['ZBLANK', -2147483648],
    )
    if (q.seed !== undefined) cards.push(['ZDITHER0', q.seed])
  } else if (bitpix < 0) cards.push(['ZQUANTIZ', 'NONE'])
  if (offset !== undefined) cards.push(['BSCALE', 1], ['BZERO', offset])
  if (bscale !== undefined) cards.push(['BSCALE', bscale])
  if (bzero !== undefined) cards.push(['BZERO', bzero])
  if (blank !== undefined) cards.push(['BLANK', blank])
  return {
    kind: 'binary-extension',
    cards,
    data: body.data.subarray(0, body.length),
    ...(options.header === undefined ? {} : { header: options.header }),
    ...(options.comments === undefined ? {} : { comments: options.comments }),
    ...(options.history === undefined ? {} : { history: options.history }),
  }
}

/** Empty primary array followed by one compressed image extension. */
export const encodeFitsCompressed = async (
  options: FitsCompressedWriteOptions & {
    readonly maxHeaderBlocks?: number
    readonly checksum?: boolean
  },
): Promise<Uint8Array<ArrayBuffer>> => {
  const extension = await createFitsCompressedExtension(options)
  return encodeFits({
    extensions: [extension],
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
    ...(options.maxHeaderBlocks === undefined ? {} : { maxHeaderBlocks: options.maxHeaderBlocks }),
    ...(options.checksum === undefined ? {} : { checksum: options.checksum }),
  })
}
