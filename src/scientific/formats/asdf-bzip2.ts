import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'

// BZh streams as produced by Python's bz2 compressor. The block size encoded
// in the header bounds the BWT workspace, not the final run-length expansion.
class Bits {
  readonly data: Uint8Array
  position = 0
  constructor(data: Uint8Array) {
    this.data = data
  }
  take(width: number): number {
    if (this.position + width > this.data.length * 8)
      throw truncatedInput('Short ASDF bzip2 stream')
    let value = 0
    while (width) {
      const remaining = 8 - (this.position % 8)
      const count = Math.min(width, remaining)
      const byte = this.data[Math.floor(this.position / 8)] ?? 0
      value = (value << count) | ((byte >>> (remaining - count)) & ((1 << count) - 1))
      width -= count
      this.position += count
    }
    return value >>> 0
  }
}

// Group canonical codes by length. Within a group, symbols are ordered by
// their original index. Only store the first code and the symbols in each row.
const huffman = (bits: Bits, n: number) => {
  const symbols: number[][] = Array.from({ length: 21 }, () => [])
  let width = bits.take(5)
  for (let symbol = 0; symbol < n; symbol++) {
    while (width >= 1 && width <= 20 && bits.take(1) !== 0) width += bits.take(1) ? -1 : 1
    const row = symbols[width]
    if (!row || width === 0) throw invalidInput('Invalid bzip2 code length')
    row.push(symbol)
  }
  const first = new Uint32Array(21)
  let end = 0
  for (let i = 1; i <= 20; i++) {
    first[i] = end * 2
    end = end * 2 + (symbols[i]?.length ?? 0)
    if (end > 2 ** i) throw invalidInput('Oversubscribed bzip2 code table')
  }
  return (): number => {
    let prefix = 0
    for (let i = 1; i <= 20; i++) {
      prefix = 2 * prefix + bits.take(1)
      const symbol = symbols[i]?.[prefix - (first[i] ?? 0)]
      if (symbol !== undefined) return symbol
    }
    throw invalidInput('Invalid bzip2 Huffman code')
  }
}

const moveToFront = (list: number[], index: number): number => {
  const value = list[index]
  if (value === undefined) throw invalidInput('Invalid bzip2 symbol')
  for (let i = index; i > 0; i--) list[i] = list[i - 1] ?? 0
  list[0] = value
  return value
}

const decodeColumn = (bits: Bits, column: Uint8Array): number => {
  const alphabet: number[] = []
  const groups = bits.take(16)
  for (let i = 0; i < 16; i++)
    if (groups & (0x8000 >>> i)) {
      for (let j = 0; j < 16; j++) if (bits.take(1)) alphabet.push(i * 16 + j)
    }
  if (!alphabet.length) throw invalidInput('Empty bzip2 alphabet')
  const trees = bits.take(3)
  const count = bits.take(15)
  if (trees < 2 || trees > 6 || count === 0 || count > 18002)
    throw invalidInput('Invalid bzip2 selector counts')
  const order = Array.from({ length: trees }, (_, i) => i)
  const selectors = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    let index = 0
    while (bits.take(1)) if (++index >= trees) throw invalidInput('Invalid bzip2 table selector')
    selectors[i] = moveToFront(order, index)
  }
  const decoders = Array.from({ length: trees }, () => huffman(bits, alphabet.length + 2))
  let length = 0
  // RUNA/B encode runs of the current front symbol in bijective base 2.
  // Emit each digit's contribution as soon as it is known.
  let place = 1
  for (const selector of selectors) {
    const symbol = decoders[selector]
    if (!symbol) throw invalidInput('Missing bzip2 code table')
    for (let i = 0; i < 50; i++) {
      const code = symbol()
      if (code === alphabet.length + 1) return length
      const run = code < 2 ? (code + 1) * place : 1
      if (length + run > column.length) throw limitExceeded('ASDF bzip2 block exceeds BWT limit')
      if (code < 2) {
        column.fill(alphabet[0] ?? 0, length, length + run)
        place *= 2
      } else {
        column[length] = moveToFront(alphabet, code - 1)
        place = 1
      }
      length += run
    }
  }
  throw invalidInput('Missing bzip2 end of block')
}

// Non-reflected CRC-32/BZIP2.
const crcTable = (): Uint32Array => {
  const table = new Uint32Array(256)
  for (let i = 0; i < table.length; i++) {
    let word = i << 24
    for (let j = 0; j < 8; j++) word = (word << 1) ^ (word < 0 ? 0x04c11db7 : 0)
    table[i] = word
  }
  return table
}

/** Decode exactly one bzip2 member. Reject obsolete randomized blocks and trailing data. */
export const decodeAsdfBzip2 = (
  data: Uint8Array,
  output: Uint8Array,
  signal?: AbortSignal,
): void => {
  throwIfAborted(signal)
  const bits = new Bits(data)
  if (bits.take(24) !== 0x425a68) throw invalidInput('Missing bzip2 signature')
  const level = bits.take(8) - 48
  if (level < 1 || level > 9) throw invalidInput('Invalid bzip2 block size')
  const column = new Uint8Array(level * 100000)
  const next = new Uint32Array(column.length)
  const table = crcTable()
  let streamCrc = 0
  let written = 0
  for (let block = 0; ; block++) {
    throwIfAborted(signal)
    const marker = bits.take(24) * 2 ** 24 + bits.take(24)
    const expected = bits.take(32)
    if (marker === 0x177245385090) {
      if (streamCrc !== expected) throw invalidInput('ASDF bzip2 stream CRC mismatch')
      if (
        written !== output.length ||
        bits.take((8 - (bits.position % 8)) % 8) !== 0 ||
        bits.position !== data.length * 8
      )
        throw invalidInput('Inconsistent ASDF bzip2 length or padding')
      return
    }
    if (marker !== 0x314159265359) throw invalidInput('Invalid bzip2 block signature')
    if (block >= 4096) throw limitExceeded('Too many ASDF bzip2 blocks')
    if (bits.take(1)) throw unsupportedOperation('Randomized bzip2 blocks are unsupported')
    const start = bits.take(24)
    const n = decodeColumn(bits, column)
    if (start >= n) throw invalidInput('Invalid bzip2 BWT start index')
    // Stable counting sort constructs the inverse permutation from the last
    // BWT column. Follow it directly while expanding first-stage byte runs.
    const cursor = new Uint32Array(257)
    for (let i = 0; i < n; i++) {
      const slot = (column[i] ?? 0) + 1
      cursor[slot] = (cursor[slot] ?? 0) + 1
    }
    for (let i = 1; i < cursor.length; i++) cursor[i] = (cursor[i] ?? 0) + (cursor[i - 1] ?? 0)
    for (let i = 0; i < n; i++) {
      const b = column[i] ?? 0
      const p = cursor[b] ?? 0
      next[p] = i
      cursor[b] = p + 1
    }
    let index = start
    let repeats = 0
    let previous = -1
    let crc = -1
    for (let i = 0; i < n; i++) {
      index = next[index] ?? 0
      const byte = column[index] ?? 0
      const run = repeats === 4 ? byte : 1
      const value = repeats === 4 ? previous : byte
      if (written + run > output.length) throw limitExceeded('ASDF bzip2 exceeds decoded length')
      if (repeats === 4) {
        previous = -1
        repeats = 0
      } else {
        repeats = previous === byte ? repeats + 1 : 1
        previous = byte
      }
      for (let j = 0; j < run; j++) {
        output[written++] = value
        crc = (crc << 8) ^ (table[(crc >>> 24) ^ value] ?? 0)
      }
    }
    if (repeats === 4 || ~crc >>> 0 !== expected)
      throw invalidInput('ASDF bzip2 block CRC mismatch')
    streamCrc = (((streamCrc << 1) | (streamCrc >>> 31)) ^ expected) >>> 0
  }
}
