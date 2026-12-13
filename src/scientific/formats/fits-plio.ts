import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'

const maxLevel = 0xff_ffff
const maxRun = 0xfff
const headerWords = 7

export const checkFitsPlioTile = (pixels: number, pixelBytes: number): void => {
  if (pixelBytes !== 1 && pixelBytes !== 2 && pixelBytes !== 4)
    throw unsupportedOperation('FITS PLIO requires 8-, 16- or 32-bit integers')
  if (!Number.isSafeInteger(pixels) || pixels < 1) throw invalidInput('Invalid FITS PLIO tile size')
  if (pixels > 2 ** 24) throw limitExceeded('FITS PLIO exceeds 16 Mi pixels per tile')
}

/** Read IRAF short or extended line-list headers. Lengths count 16-bit words including the header. */
const firstInstruction = (input: DataView): number => {
  if (input.byteLength < 6 || input.byteLength % 2 !== 0)
    throw truncatedInput('FITS PLIO requires a header and complete words')
  const version = input.getInt16(4)
  if (version > 0) {
    if (version * 2 !== input.byteLength) throw invalidInput('Invalid FITS PLIO short list length')
    return 6
  }
  if (input.byteLength < 2 * headerWords) throw truncatedInput('FITS PLIO header is incomplete')
  if (version !== -100 || input.getUint16(2) !== headerWords)
    throw unsupportedOperation('Unknown FITS PLIO line-list header')
  const low = input.getUint16(6)
  const high = input.getUint16(8)
  if (low >= 32768 || high >= 32768 || 2 * (low + high * 32768) !== input.byteLength)
    throw invalidInput('Invalid FITS PLIO list length')
  return 2 * headerWords
}

/** FITS 4.0 §10.4.3. Opcode 1 sets the absolute level, as used by IRAF and CFITSIO. */
export const decodeFitsPlio = (
  bytes: Uint8Array,
  pixels: number,
  pixelBytes: number,
  signal?: AbortSignal,
): Uint8Array<ArrayBuffer> => {
  throwIfAborted(signal)
  checkFitsPlioTile(pixels, pixelBytes)
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  let at = firstInstruction(input)
  if (((bytes.length - at) / 2) * maxRun < pixels)
    throw truncatedInput('FITS PLIO lacks enough runs to fill the tile')
  const result = new Uint8Array(pixels * pixelBytes)
  const output = new DataView(result.buffer)
  const maximum = pixelBytes === 1 ? 255 : pixelBytes === 2 ? 32767 : maxLevel
  let position = 0
  let level = 1
  while (at < bytes.length) {
    if ((at & 0x7fff) === 0) throwIfAborted(signal)
    if (position === pixels) throw invalidInput('FITS PLIO has trailing instructions')
    const word = input.getUint16(at)
    at += 2
    const op = word >>> 12
    const n = word & maxRun
    if (op > 7) throw invalidInput('Unknown FITS PLIO instruction')
    if (op === 1) {
      if (at === bytes.length) throw truncatedInput('FITS PLIO level lacks its high word')
      level = n + (input.getUint16(at) << 12)
      at += 2
    } else if (op === 2 || op === 6) level += n
    else if (op === 3 || op === 7) level -= n
    if (level < 0 || level > maxLevel) throw invalidInput('FITS PLIO level exceeds 24 bits')
    if (op >= 1 && op <= 3) continue

    // ZN and PN leave zero runs in the initialized buffer. PN writes only the last pixel.
    const count = op >= 6 ? 1 : n
    const end = position + count
    if (count === 0 || end > pixels) throw invalidInput('Invalid FITS PLIO run length')
    if (op === 0) position = end
    else {
      if (level > maximum) throw invalidInput('FITS PLIO value exceeds ZBITPIX')
      if (op === 5) position = end - 1
      for (; position < end; position++) {
        if (pixelBytes === 1) result[position] = level
        else if (pixelBytes === 2) output.setInt16(position * 2, level)
        else output.setInt32(position * 4, level)
      }
    }
  }
  if (position !== pixels) throw truncatedInput('FITS PLIO runs do not fill the tile')
  return result
}

const readLevel = (input: DataView, offset: number, pixelBytes: number): number =>
  pixelBytes === 1
    ? input.getUint8(offset)
    : pixelBytes === 2
      ? input.getInt16(offset)
      : input.getInt32(offset)

// Count the words first. Large sparse masks then need only their encoded size in memory.
const lineList = (
  input: DataView,
  pixelBytes: number,
  signal?: AbortSignal,
  output?: DataView,
): number => {
  let words = headerWords
  const emit = (word: number): void => {
    if (output) output.setUint16(2 * words, word)
    words++
  }
  let level = 1
  let next = 0
  while (next < input.byteLength) {
    if ((next & 0x7fff) === 0) throwIfAborted(signal)
    const value = readLevel(input, next, pixelBytes)
    if (value < 0 || value > maxLevel)
      throw unsupportedOperation('FITS PLIO mask values must be in 0..16777215')
    next += pixelBytes
    let count = 1
    while (
      count < maxRun &&
      next < input.byteLength &&
      readLevel(input, next, pixelBytes) === value
    ) {
      next += pixelBytes
      count++
    }
    if (value === 0) {
      if (
        count < maxRun &&
        next < input.byteLength &&
        readLevel(input, next, pixelBytes) === level
      ) {
        emit(0x5000 + count + 1)
        next += pixelBytes
      } else emit(count)
      continue
    }
    const change = value - level
    level = value
    if (Math.abs(change) > maxRun) {
      emit(0x1000 + (value & maxRun))
      emit(value >>> 12)
    } else if (change !== 0) {
      // IS/DS combine a relative level change and a single output sample.
      const opcode = change > 0 ? 0x2000 : 0x3000
      emit(opcode + Math.abs(change) + (count === 1 ? 0x4000 : 0))
      if (count === 1) continue
    }
    emit(0x4000 + count)
  }
  return words
}

/** Encode a nonnegative integer mask as big-endian FITS variable-length I data. */
export const encodeFitsPlio = (
  bytes: Uint8Array,
  pixelBytes: number,
  signal?: AbortSignal,
): Uint8Array<ArrayBuffer> => {
  throwIfAborted(signal)
  checkFitsPlioTile(bytes.length / pixelBytes, pixelBytes)
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const words = lineList(input, pixelBytes, signal)
  const result = new Uint8Array(words * 2)
  const output = new DataView(result.buffer)
  output.setUint16(2, headerWords)
  output.setInt16(4, -100)
  output.setUint16(6, words % 32768)
  output.setUint16(8, Math.floor(words / 32768))
  lineList(input, pixelBytes, signal, output)
  return result
}
