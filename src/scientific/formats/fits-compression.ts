import { throwIfAborted } from '../../abort.ts'
import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../../errors.ts'
import type { ImageLimits } from '../../limits.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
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

// Whole-file gzip has no tile index. Feed bounded compressed ranges to the
// inflater and retain fixed-size decoded pages for subsequent range reads.
// This avoids allocating a second copy of the entire file at either end.
export const openFitsGzip = async (
  source: ImageSource,
  limits: Readonly<ImageLimits>,
  signal?: AbortSignal,
): Promise<ImageSource> => {
  throwIfAborted(signal)
  if (source.size > Math.min(maxArrayBytes, limits.maxInputBytes))
    throw limitExceeded('FITS gzip exceeds maxInputBytes')
  const options = signal === undefined ? {} : { signal }
  const maximum = Math.min(maxArrayBytes, limits.maxDecodedBytes)
  const pageSize = 256 * 1024
  const pages: Uint8Array[] = []
  let size = 0
  let offset = 0
  let inflater: DecompressionStream
  try {
    inflater = new DecompressionStream('gzip')
  } catch {
    throw unsupportedOperation('This runtime does not provide gzip decompression')
  }
  let readError: unknown
  const compressed = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      throwIfAborted(signal)
      if (offset === source.size) {
        controller.close()
        return
      }
      const count = Math.min(65536, source.size - offset)
      try {
        const data = await readExactly(source, offset, count, options)
        offset += count
        controller.enqueue(Uint8Array.from(data))
      } catch (error) {
        readError = error
        throw error
      }
    },
  })
  try {
    await compressed.pipeThrough(inflater).pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (size + chunk.length > maximum)
            throw limitExceeded('FITS gzip exceeds maxDecodedBytes')
          for (let i = 0; i < chunk.length; ) {
            const start = size % pageSize
            if (start === 0) pages.push(new Uint8Array(Math.min(maximum - size, pageSize)))
            const count = Math.min(pageSize - start, chunk.length - i)
            pages[pages.length - 1]?.set(chunk.subarray(i, i + count), start)
            i += count
            size += count
          }
        },
      }),
      options,
    )
  } catch (error) {
    throwIfAborted(signal)
    if (readError !== undefined) throw readError
    if (error instanceof ImageError) throw error
    throw invalidInput('FITS gzip stream is invalid or truncated')
  }
  return {
    size,
    async read(start, length, request) {
      throwIfAborted(request?.signal)
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 0)
        throw invalidInput('Invalid FITS gzip read range')
      const count = Math.max(0, Math.min(length, size - start))
      const page = pages[Math.floor(start / pageSize)]
      const local = start % pageSize
      if (page && local + count <= pageSize) return page.subarray(local, local + count)
      const result = new Uint8Array(count)
      for (let i = 0; i < count; ) {
        const pos = start + i
        const from = pos % pageSize
        const bytes = Math.min(pageSize - from, count - i)
        const part = pages[Math.floor(pos / pageSize)]
        if (!part) throw truncatedInput('Missing FITS gzip page')
        result.set(part.subarray(from, from + bytes), i)
        i += bytes
      }
      return result
    },
  }
}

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

// The FITS subtractive dither sequence uses a single-precision table and an
// exact integer recurrence. Allocate it only for images that require dithering.
let ditherValues: Float32Array | undefined
const ditherSequence = (): Float32Array => {
  if (ditherValues !== undefined) return ditherValues
  const values = new Float32Array(10000)
  let state = 1
  for (let i = 0; i < values.length; i++) {
    state = (16807 * state) % 2147483647
    values[i] = state / 2147483647
  }
  ditherValues = values
  return values
}

// FITS 4.0 §10.2.1. Call once per pixel, including NaN and preserved zero.
// The header seed is one-based. Our tile index is zero-based.
export const fitsDither = (tile: number, seed: number | undefined): (() => number) | undefined => {
  if (seed === undefined) return undefined
  const random = ditherSequence()
  let offset = (tile + seed - 1) % 10000
  let index = Math.floor((random[offset] ?? 0) * 500)
  return () => {
    const value = random[index++] ?? 0
    if (index === 10000) {
      offset = (offset + 1) % 10000
      index = Math.floor((random[offset] ?? 0) * 500)
    }
    return value
  }
}

// The bit cost of a split k is n(k+1) + sum(floor(d / 2^k)). Minimize
// this exactly, including the direct-code option. Raising k saves
// sum(ceil(floor(d / 2^k) / 2)) unary bits at a cost of n low bits.
// If m = floor(log2(mean d)), this always helps below m-1 and never
// helps above m. Only three candidates can be optimal (clip to legal k).
const riceSplit = (
  differences: Uint32Array,
  count: number,
  sum: number,
  width: number,
  maxSplit: number,
): number => {
  const m = 31 - Math.clz32(sum / count)
  let best = width
  let cost = count * width
  for (let k = Math.max(0, Math.min(m - 1, maxSplit)); k <= Math.min(maxSplit, m + 1); k++) {
    let bits = count * (k + 1)
    for (let i = 0; i < count; i++) bits += (differences[i] ?? 0) >>> k
    if (bits < cost) {
      best = k
      cost = bits
    }
  }
  return best
}

/** FITS 4.0 §10.4.1. Input is contiguous stored big-endian image data. */
export const encodeFitsRice = (
  data: Uint8Array,
  bytePix: number,
  blockSize: 16 | 32,
): Uint8Array => {
  if (bytePix !== 1 && bytePix !== 2 && bytePix !== 4)
    throw unsupportedOperation('FITS Rice supports 8-, 16- and 32-bit integers')
  checkTileBytes(data.length)
  if (data.length % bytePix !== 0 || (blockSize !== 16 && blockSize !== 32))
    throw invalidInput('Invalid FITS Rice block or sample width')
  const pixels = data.length / bytePix
  const width = bytePix * 8
  const codeBits = bytePix === 1 ? 3 : bytePix === 2 ? 4 : 5
  const directCode = bytePix === 4 ? 26 : (1 << codeBits) - 1
  // Even a direct-coded tile fits, including the initial predictor and headers.
  const capacity = data.length + bytePix + Math.ceil((Math.ceil(pixels / blockSize) * codeBits) / 8)
  checkTileBytes(capacity)
  const output = new Uint8Array(capacity)
  output.set(data.subarray(0, bytePix))
  let bit = width
  const put = (word: number, bits: number): void => {
    while (bits > 0) {
      const room = 8 - (bit % 8)
      const take = Math.min(bits, room)
      const pos = Math.floor(bit / 8)
      bits -= take
      output[pos] = (output[pos] ?? 0) | (((word >>> bits) & ((1 << take) - 1)) << (room - take))
      bit += take
    }
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const sample = (i: number): number =>
    bytePix === 1 ? view.getUint8(i) : bytePix === 2 ? view.getUint16(i * 2) : view.getUint32(i * 4)
  let last = sample(0)
  const differences = new Uint32Array(blockSize)
  for (let start = 0; start < pixels; start += blockSize) {
    const count = Math.min(blockSize, pixels - start)
    let sum = 0
    for (let i = 0; i < count; i++) {
      const next = sample(start + i)
      // Wrap before sign-folding, including the INT_MIN to INT_MAX transition.
      const diff = ((next - last) << (32 - width)) >> (32 - width)
      const value = ((diff << 1) ^ (diff >> 31)) >>> 0
      differences[i] = value
      sum += value
      last = next
    }
    if (sum === 0) {
      bit += codeBits
      continue
    }
    const k = riceSplit(differences, count, sum, width, directCode - 2)
    if (k === width) {
      put(directCode, codeBits)
      for (let i = 0; i < count; i++) put(differences[i] ?? 0, width)
    } else {
      put(k + 1, codeBits)
      for (let i = 0; i < count; i++) {
        const value = differences[i] ?? 0
        bit += value >>> k
        put(value | (1 << k), k + 1)
      }
    }
  }
  return output.subarray(0, Math.ceil(bit / 8))
}
