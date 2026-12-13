import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import type { ImageLimits } from '../../limits.ts'
import { type ImageSource, MemorySource } from '../../source.ts'
import { boundedGzipSource } from '../readers/interchange-shared.ts'

// Tiles must fit in one typed array. The HDU reader also checks the configured
// byte limits before fetching the compressed payload.
const maxArrayBytes = 0xffff_ffff

const checkTileBytes = (length: number): void => {
  if (!Number.isSafeInteger(length) || length > maxArrayBytes)
    throw limitExceeded('FITS tile exceeds the byte array limit')
  if (length < 1) throw invalidInput('FITS tile must contain at least one pixel')
}

/** FITS Rice codes are packed most significant bit first, even across block boundaries. */
class RiceBits {
  readonly #bytes: Uint8Array
  #next = 0
  #byte = 0
  #remaining = 0

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
  }

  #refill(): void {
    const byte = this.#bytes[this.#next++]
    if (byte === undefined) throw truncatedInput('FITS Rice tile ended inside a code')
    this.#byte = byte
    this.#remaining = 8
  }

  read(width: number): number {
    let result = 0
    while (width > 0) {
      if (this.#remaining === 0) this.#refill()
      const take = Math.min(width, this.#remaining)
      this.#remaining -= take
      result = (result << take) | ((this.#byte >>> this.#remaining) & ((1 << take) - 1))
      width -= take
    }
    return result >>> 0
  }

  quotient(maximum: number): number {
    let count = 0
    for (;;) {
      if (this.#remaining === 0) this.#refill()
      const bits = this.#byte & ((1 << this.#remaining) - 1)
      const zeros = Math.clz32(bits) - (32 - this.#remaining)
      count += zeros
      if (count > maximum) throw invalidInput('FITS Rice difference exceeds the sample width')
      this.#remaining -= zeros
      if (bits !== 0) {
        this.#remaining -= 1
        return count
      }
    }
  }

  finish(): void {
    if (this.#next !== this.#bytes.length || (this.#byte & ((1 << this.#remaining) - 1)) !== 0)
      throw invalidInput('FITS Rice tile contains trailing data')
  }
}

/** Decode RICE_1 integer differences to the original big-endian FITS sample bytes. */
export const decodeFitsRice = (
  data: Uint8Array,
  pixelCount: number,
  bytePix: 1 | 2 | 4,
  blockSize: number,
): Uint8Array => {
  if (blockSize !== 16 && blockSize !== 32)
    throw unsupportedOperation('FITS Rice requires a block size of 16 or 32')
  if (bytePix !== 1 && bytePix !== 2 && bytePix !== 4)
    throw unsupportedOperation('FITS Rice supports 8-, 16- and 32-bit integers')
  if (!Number.isSafeInteger(pixelCount) || pixelCount < 1)
    throw invalidInput('FITS Rice tile pixel count is invalid')
  const length = pixelCount * bytePix
  checkTileBytes(length)
  const width = bytePix * 8
  const codeBits = bytePix === 1 ? 3 : bytePix === 2 ? 4 : 5
  const directCode = bytePix === 4 ? 26 : (1 << codeBits) - 1
  const maxDifference = 0xffff_ffff >>> (32 - width)
  if (Math.ceil(pixelCount / blockSize) * codeBits > (data.length - bytePix) * 8)
    throw truncatedInput('FITS Rice tile is missing block headers')

  const bits = new RiceBits(data)
  let pixel = bits.read(width)
  const differences = new Uint32Array(blockSize)
  const output = new Uint8Array(length)
  let offset = 0
  for (let start = 0; start < pixelCount; start += blockSize) {
    const count = Math.min(blockSize, pixelCount - start)
    const code = bits.read(codeBits)
    if (code === 0) {
      differences.fill(0)
    } else if (code === directCode) {
      for (let i = 0; i < count; i += 1) differences[i] = bits.read(width)
    } else {
      if (code > directCode) throw invalidInput('FITS Rice block has a reserved code')
      const lowBits = code - 1
      const maxQuotient = maxDifference >>> lowBits
      for (let i = 0; i < count; i += 1) {
        const high = bits.quotient(maxQuotient)
        differences[i] = (high << lowBits) | bits.read(lowBits)
      }
    }

    // The initial pixel is the predictor for itself. Differences use even
    // codes for nonnegative values and odd codes for negative values.
    if (start === 0 && differences[0] !== 0)
      throw invalidInput('FITS Rice tile has a nonzero initial difference')
    for (let i = 0; i < count; i += 1) {
      const mapped = differences[i] ?? 0
      pixel = (pixel + ((mapped >>> 1) ^ -(mapped & 1))) | 0
      for (let shift = width - 8; shift >= 0; shift -= 8) output[offset++] = pixel >>> shift
    }
  }
  bits.finish()
  return output
}

/** Decode one GZIP_1 or GZIP_2 tile without reading other heap records. */
export const decodeFitsGzip = async (
  data: Uint8Array,
  expectedBytes: number,
  bytePix: number,
  shuffled: boolean,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  checkTileBytes(expectedBytes)
  if (![1, 2, 4, 8].includes(bytePix) || expectedBytes % bytePix !== 0)
    throw invalidInput('FITS gzip tile is not aligned to its sample width')
  if (data.byteLength < 18) throw truncatedInput('FITS gzip tile is missing its header or trailer')
  const trailer = new DataView(data.buffer, data.byteOffset + data.byteLength - 4, 4)
  // Check ISIZE up front, but enforce the bound on actual inflation too.
  if (trailer.getUint32(0, true) !== expectedBytes)
    throw invalidInput('FITS gzip tile size does not match its dimensions')
  const source = await boundedGzipSource(new MemorySource(data), data.length, expectedBytes, signal)
  if (source.size !== expectedBytes)
    throw invalidInput('FITS gzip tile size does not match its dimensions')
  const bytes = await source.read(0, expectedBytes)
  if (!shuffled || bytePix === 1) return bytes

  // GZIP_2 stores all most-significant bytes first, then the next byte of
  // every sample, continuing down to the least-significant bytes.
  const output = new Uint8Array(expectedBytes)
  let index = 0
  for (let byte = 0; byte < bytePix; byte += 1) {
    for (let offset = byte; offset < expectedBytes; offset += bytePix) {
      output[offset] = bytes[index++] ?? 0
    }
  }
  return output
}

/** Whole-file gzip has no tile index. Retain the bounded inflated file for subsequent range reads. */
export const openFitsGzip = (
  source: ImageSource,
  limits: Readonly<ImageLimits>,
  signal?: AbortSignal,
): Promise<ImageSource> =>
  boundedGzipSource(
    source,
    Math.min(maxArrayBytes, limits.maxInputBytes),
    Math.min(maxArrayBytes, limits.maxDecodedBytes),
    signal,
  )

/** A probe may end in the middle of the gzip stream. Only inspect the first FITS card. */
export const probeFitsGzip = async (
  input: Uint8Array,
  signal?: AbortSignal,
): Promise<Uint8Array | undefined> => {
  throwIfAborted(signal)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    reader = new Blob([Uint8Array.from(input.subarray(0, 4096))])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'))
      .getReader()
    const card = new Uint8Array(80)
    let offset = 0
    while (offset < card.length) {
      const chunk = await reader.read()
      throwIfAborted(signal)
      if (chunk.done) return undefined
      const count = Math.min(card.length - offset, chunk.value.length)
      card.set(chunk.value.subarray(0, count), offset)
      offset += count
    }
    return card
  } catch {
    throwIfAborted(signal)
    return undefined
  } finally {
    await reader?.cancel().catch(() => undefined)
    reader?.releaseLock()
  }
}
