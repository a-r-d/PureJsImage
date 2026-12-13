import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import { transformFitsHcompress } from './fits-hcompress-transform.ts'

const headerBytes = 25

export const checkFitsHcompressTile = (width: number, height: number, pixelBytes: number): void => {
  if (pixelBytes !== 1 && pixelBytes !== 2 && pixelBytes !== 4)
    throw unsupportedOperation('FITS HCOMPRESS requires 8-, 16- or 32-bit integers')
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 4 || height < 4)
    throw unsupportedOperation('FITS HCOMPRESS needs at least 4 by 4 pixels per tile')
  // Bound the scaled Haar coefficients for exact integer arithmetic. CFITSIO
  // decodes short images using signed 32-bit intermediates.
  const maxSide = pixelBytes === 2 ? 8192 : 262144
  if (width > maxSide || height > maxSide || width * height > 2 ** 24)
    throw limitExceeded('FITS HCOMPRESS tile exceeds the coefficient or pixel limit')
}

// Fixed Huffman alphabet of the HCOMPRESS quadtree. Symbols are 2x2 occupancy
// masks, ordered from the high bit (top left) to the low bit (bottom right).
const codes = [62, 0, 1, 8, 2, 9, 26, 27, 3, 28, 10, 29, 11, 30, 63, 12]
const lengths = [6, 3, 3, 4, 3, 4, 5, 5, 3, 5, 4, 5, 4, 5, 6, 4]
const symbols = [1, 2, 4, 8, 3, 5, 10, 12, 15, 6, 7, 9, 11, 13, 0, 14]

class Reader {
  readonly bytes: Uint8Array
  position = headerBytes * 8

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }

  read(count: number): number {
    const i = this.position >>> 3
    const shift = 16 - (this.position & 7) - count
    this.position += count
    if (this.position > this.bytes.length * 8) throw truncatedInput('Truncated FITS HCOMPRESS tile')
    const window = ((this.bytes[i] ?? 0) << 8) | (this.bytes[i + 1] ?? 0)
    return (window >>> shift) & ((1 << count) - 1)
  }

  symbol(): number {
    let prefix = this.read(3)
    if (prefix < 4) return symbols[prefix] ?? 0
    prefix = 2 * prefix + this.read(1)
    if (prefix < 13) return symbols[prefix - 4] ?? 0
    prefix = 2 * prefix + this.read(1)
    if (prefix < 31) return symbols[prefix - 17] ?? 0
    return this.read(1) ? 14 : 0
  }

  align(): void {
    const padding = (8 - (this.position % 8)) % 8
    if (padding && this.read(padding)) throw invalidInput('Nonzero FITS HCOMPRESS padding')
  }
}

class Writer {
  readonly bytes: Uint8Array<ArrayBuffer>
  position = headerBytes * 8

  constructor(length: number) {
    this.bytes = new Uint8Array(length)
  }

  write(value: number, count: number): void {
    const i = this.position >>> 3
    const shift = 8 - (this.position & 7) - count
    this.position += count
    if (shift >= 0) this.bytes[i] = (this.bytes[i] ?? 0) | (value << shift)
    else {
      this.bytes[i] = (this.bytes[i] ?? 0) | (value >>> -shift)
      this.bytes[i + 1] = value << (shift + 8)
    }
  }
}

interface Quadrant {
  readonly origin: number
  readonly width: number
  readonly height: number
  readonly group: number
}

const quadrants = (width: number, height: number): Quadrant[] => {
  const x = Math.ceil(width / 2)
  const y = Math.ceil(height / 2)
  return [
    { origin: 0, width: x, height: y, group: 0 },
    { origin: x, width: width - x, height: y, group: 1 },
    { origin: y * width, width: x, height: height - y, group: 1 },
    { origin: y * width + x, width: width - x, height: height - y, group: 2 },
  ]
}

const maskCount = (q: Quadrant): number => Math.ceil(q.width / 2) * Math.ceil(q.height / 2)

// Within a quadrant each bitplane is either literal nibbles or a hierarchy of
// masks. In a tree only the nonempty children have codes, in reverse scan order.
const readMasks = (input: Reader, q: Quadrant, masks: Uint8Array): void => {
  const mode = input.read(4)
  if (mode === 0) {
    const count = maskCount(q)
    for (let i = 0; i < count; i++) masks[i] = input.read(4)
    return
  }
  if (mode !== 15) throw invalidInput('Unknown FITS HCOMPRESS coding mode')
  masks[0] = input.symbol()
  const levels = Math.ceil(Math.log2(Math.max(q.width, q.height)))
  for (let level = levels - 1; level >= 1; level--) {
    const width = Math.ceil(q.width / 2 ** level)
    const height = Math.ceil(q.height / 2 ** level)
    const columns = Math.ceil(width / 2)
    // Iterate from high indices to low. This safely expands parents in place.
    for (let y = height - 1; y >= 0; y--) {
      for (let x = width - 1; x >= 0; x--) {
        const parent = masks[(y >> 1) * columns + (x >> 1)] ?? 0
        const bit = 8 >> ((x & 1) + 2 * (y & 1))
        const present = parent & bit
        const mask = present ? input.symbol() : 0
        if (present && mask === 0) throw invalidInput('Empty FITS HCOMPRESS child node')
        if (
          (x === width - 1 && !(x & 1) && parent & 5) ||
          (y === height - 1 && !(y & 1) && parent & 3)
        )
          throw invalidInput('FITS HCOMPRESS tree extends outside the quadrant')
        masks[y * width + x] = mask
      }
    }
  }
}

const readPlane = (
  input: Reader,
  data: Float64Array,
  stride: number,
  q: Quadrant,
  masks: Uint8Array,
  value: number,
): void => {
  readMasks(input, q, masks)
  let next = 0
  for (let y = 0; y < q.height; y += 2) {
    for (let x = 0; x < q.width; x += 2) {
      const mask = masks[next++] ?? 0
      if (!mask) continue
      if ((x + 1 >= q.width && mask & 5) || (y + 1 >= q.height && mask & 3))
        throw invalidInput('FITS HCOMPRESS bits outside the quadrant')
      const i = q.origin + y * stride + x
      if (mask & 8) data[i] = (data[i] ?? 0) + value
      if (mask & 4) data[i + 1] = (data[i + 1] ?? 0) + value
      if (mask & 2) data[i + stride] = (data[i + stride] ?? 0) + value
      if (mask & 1) data[i + stride + 1] = (data[i + stride + 1] ?? 0) + value
    }
  }
}

/** Decode a lossless HCOMPRESS_1 tile to FITS big-endian integer samples. */
export const decodeFitsHcompress = (
  bytes: Uint8Array,
  width: number,
  height: number,
  pixelBytes: number,
  signal?: AbortSignal,
): Uint8Array<ArrayBuffer> => {
  throwIfAborted(signal)
  checkFitsHcompressTile(width, height, pixelBytes)
  if (bytes.length <= headerBytes) throw truncatedInput('Incomplete FITS HCOMPRESS tile')
  const header = new DataView(bytes.buffer, bytes.byteOffset, headerBytes)
  if (header.getUint16(0) !== 0xdd99) throw invalidInput('Invalid FITS HCOMPRESS signature')
  if (header.getInt32(2) !== height || header.getInt32(6) !== width)
    throw invalidInput('FITS HCOMPRESS dimensions differ from the tile')
  if (header.getInt32(10) !== 0) throw unsupportedOperation('FITS HCOMPRESS requires scale 0')
  const dc = Number(header.getBigInt64(14))
  const maxBits = pixelBytes * 8 + Math.ceil(Math.log2(Math.max(width, height))) + 2
  if (
    Math.abs(dc) >= 2 ** maxBits ||
    Math.max(header.getUint8(22), header.getUint8(23), header.getUint8(24)) > maxBits
  )
    throw invalidInput('FITS HCOMPRESS coefficient exceeds the sample range')
  const input = new Reader(bytes)
  const data = new Float64Array(width * height)
  const masks = new Uint8Array(Math.ceil(width / 4) * Math.ceil(height / 4))
  for (const q of quadrants(width, height)) {
    for (let plane = header.getUint8(22 + q.group) - 1; plane >= 0; plane--) {
      throwIfAborted(signal)
      readPlane(input, data, width, q, masks, 2 ** plane)
    }
  }
  if (data[0] !== 0 || input.read(4) !== 0)
    throw invalidInput('Invalid FITS HCOMPRESS magnitude stream')
  input.align()
  for (let i = 1; i < data.length; i++) {
    const value = data[i] ?? 0
    if (value && input.read(1)) data[i] = -value
  }
  input.align()
  if (input.position !== bytes.length * 8) throw invalidInput('Trailing FITS HCOMPRESS data')
  data[0] = dc
  transformFitsHcompress(data, width, height, true, signal)
  const result = new Uint8Array(data.length * pixelBytes)
  const output = new DataView(result.buffer)
  const low = pixelBytes === 1 ? 0 : -(2 ** (8 * pixelBytes - 1))
  const high = pixelBytes === 1 ? 255 : -low - 1
  for (let i = 0; i < data.length; i++) {
    const value = data[i] ?? 0
    if (value < low || value > high || !Number.isInteger(value))
      throw invalidInput('FITS HCOMPRESS value exceeds ZBITPIX')
    if (pixelBytes === 1) result[i] = value
    else if (pixelBytes === 2) output.setInt16(i * 2, value)
    else output.setInt32(i * 4, value)
  }
  return result
}

const writePlane = (
  output: Writer,
  data: Float64Array,
  stride: number,
  q: Quadrant,
  masks: Uint8Array,
  value: number,
): void => {
  let width = q.width
  let height = q.height
  let start = 0
  let next = 0
  let cost = 0
  // Build successive levels in consecutive slices, from leaves to root.
  // First test the sample bit, then just test whether a child mask is present.
  while (width > 1 || height > 1) {
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        let mask = 0
        for (let dy = 0; dy < 2 && y + dy < height; dy++) {
          for (let dx = 0; dx < 2 && x + dx < width; dx++) {
            const present =
              width === q.width && height === q.height
                ? (Math.abs(data[q.origin + (y + dy) * stride + x + dx] ?? 0) / value) & 1
                : masks[start + (y + dy) * width + x + dx]
            if (present) mask |= 8 >> (2 * dy + dx)
          }
        }
        masks[next++] = mask
        if (mask) cost += lengths[mask] ?? 0
      }
    }
    width = Math.ceil(width / 2)
    height = Math.ceil(height / 2)
    start = next - width * height
  }
  const count = maskCount(q)
  if ((cost || 6) >= 4 * count) {
    output.write(0, 4)
    for (let i = 0; i < count; i++) output.write(masks[i] ?? 0, 4)
  } else {
    output.write(15, 4)
    for (let i = next - 1; i >= 0; i--) {
      const mask = masks[i] ?? 0
      if (mask || i === next - 1) output.write(codes[mask] ?? 0, lengths[mask] ?? 0)
    }
  }
}

/** Encode one tile using the lossless H-transform, retaining integer precision above 32 bits. */
export const encodeFitsHcompress = (
  bytes: Uint8Array,
  width: number,
  height: number,
  pixelBytes: number,
  signal?: AbortSignal,
): Uint8Array<ArrayBuffer> => {
  throwIfAborted(signal)
  checkFitsHcompressTile(width, height, pixelBytes)
  if (bytes.length !== width * height * pixelBytes)
    throw invalidInput('Invalid FITS HCOMPRESS tile length')
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const data = new Float64Array(width * height)
  for (let i = 0; i < data.length; i++) {
    data[i] =
      pixelBytes === 1
        ? input.getUint8(i)
        : pixelBytes === 2
          ? input.getInt16(2 * i)
          : input.getInt32(4 * i)
  }
  transformFitsHcompress(data, width, height, false, signal)
  const dc = data[0] ?? 0
  data[0] = 0
  const groups = quadrants(width, height)
  const planes = new Uint8Array(3)
  for (const q of groups) {
    let peak = 0
    for (let y = 0; y < q.height; y++) {
      for (let x = 0; x < q.width; x++)
        peak = Math.max(peak, Math.abs(data[q.origin + y * width + x] ?? 0))
    }
    // At 49 bits log2(peak + 1) can round down at powers of two.
    let depth = 0
    for (; peak >= 1; peak /= 2) depth++
    planes[q.group] = Math.max(planes[q.group] ?? 0, depth)
  }
  // Every plane can fall back to a direct bitmap. Include the EOF nibble,
  // byte alignment and one sign bit for each potentially nonzero coefficient.
  let bits = 4
  for (const q of groups) bits += (planes[q.group] ?? 0) * 4 * (1 + maskCount(q))
  const output = new Writer(headerBytes + Math.ceil(bits / 8) + Math.ceil(data.length / 8))
  const header = new DataView(output.bytes.buffer)
  header.setUint16(0, 0xdd99)
  header.setUint32(2, height)
  header.setUint32(6, width)
  header.setBigInt64(14, BigInt(dc))
  output.bytes.set(planes, 22)
  // Each level halves at least one axis. Three times the first level's area
  // covers the sum of all levels, including odd sizes.
  const masks = new Uint8Array(3 * Math.ceil(width / 4) * Math.ceil(height / 4))
  for (const q of groups) {
    for (let plane = (planes[q.group] ?? 0) - 1; plane >= 0; plane--) {
      throwIfAborted(signal)
      writePlane(output, data, width, q, masks, 2 ** plane)
    }
  }
  output.write(0, 4)
  output.position = Math.ceil(output.position / 8) * 8
  for (const value of data) if (value) output.write(value < 0 ? 1 : 0, 1)
  return output.bytes.slice(0, Math.ceil(output.position / 8))
}
