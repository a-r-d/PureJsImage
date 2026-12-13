import { expect, it } from 'vitest'
import { ReverseBitReader } from '../src/compression/zstd/bitstream.ts'
import { decodeHuffmanStream, parseHuffmanTable } from '../src/compression/zstd/huffman.ts'
import { xxhash64Low32 } from '../src/compression/zstd/xxhash64.ts'

it('reads reverse fields up to 31 bits at every alignment without consuming padding', () => {
  const data = Uint8Array.of(255, 255, 0x5a, 0xf1, 0x23, 0x89, 0x7f, 0xa3, 255)
  const bits = Array.from(data.subarray(2, -1))
    .reverse()
    .map((b) => b.toString(2).padStart(8, '0'))
    .join('')
    .slice(1)
  for (let skip = 0; skip <= bits.length; skip++)
    for (let width = 0; width <= 31; width++) {
      const reader = new ReverseBitReader(data, 2, 8)
      reader.skipBits(Math.min(skip, 31))
      reader.skipBits(Math.max(0, skip - 31))
      const overflow = skip + width > bits.length
      const value = Number.parseInt(bits.slice(skip, skip + width).padEnd(width, '0') || '0', 2)
      expect(reader.peekBitsPadded(width)).toBe(value)
      expect(reader.bitsRemaining).toBe(bits.length - skip)
      if (overflow)
        expect(() => reader.readBits(width)).toThrowError(
          expect.objectContaining({ code: 'TRUNCATED_INPUT' }),
        )
      else expect(reader.peekBits(width)).toBe(value)
      expect(reader.readBitsPadded(width)).toEqual({ value, overflow })
      expect(reader.bitsRemaining).toBe(Math.max(0, bits.length - skip - width))
    }
})
it('pads only the Huffman lookup key at the last short code', () => {
  const { table } = parseHuffmanTable(Uint8Array.of(129, 0x11), 0, 2)
  const output = new Uint8Array(1)
  decodeHuffmanStream(Uint8Array.of(0xff, 3), 1, 2, output, 0, 1, table)
  expect(output[0]).toBe(2)
  expect(() => decodeHuffmanStream(Uint8Array.of(0xff, 2), 1, 2, output, 0, 1, table)).toThrowError(
    expect.objectContaining({ code: 'TRUNCATED_INPUT' }),
  )
})

// Independent seed-zero xxHash64 using BigInt arithmetic for the full digest.
function reference(bytes: Buffer) {
  const p1 = 11400714785074694791n,
    p2 = 14029467366897019727n,
    p3 = 1609587929392839161n,
    p4 = 9650029242287828579n,
    p5 = 2870177450012600261n
  const u = (v: bigint) => BigInt.asUintN(64, v)
  const rol = (x: bigint, n: bigint) => u((u(x) << n) | (u(x) >> (64n - n)))
  const round = (a: bigint, b: bigint) => u(rol(a + b * p2, 31n) * p1)
  let h = p5,
    i = 0
  if (bytes.length >= 32) {
    const lanes = [p1 + p2, p2, 0n, -p1]
    for (; i + 32 <= bytes.length; i += 32) {
      for (let j = 0; j < 4; j++) lanes[j] = round(lanes[j] ?? 0n, bytes.readBigUInt64LE(i + j * 8))
    }
    h = [1n, 7n, 12n, 18n].reduce((s, n, j) => s + rol(lanes[j] ?? 0n, n), 0n)
    for (const lane of lanes) h = u((h ^ round(0n, lane)) * p1 + p4)
  }
  h = u(h + BigInt(bytes.length))
  for (; i + 8 <= bytes.length; i += 8)
    h = u(rol(h ^ round(0n, bytes.readBigUInt64LE(i)), 27n) * p1 + p4)
  if (i + 4 <= bytes.length) {
    h = u(rol(h ^ (BigInt(bytes.readUInt32LE(i)) * p1), 23n) * p2 + p3)
    i += 4
  }
  for (; i < bytes.length; i++) h = u(rol(h ^ (BigInt(bytes.readUInt8(i)) * p5), 11n) * p1)
  h = u((h ^ (h >> 33n)) * p2)
  h = u((h ^ (h >> 29n)) * p3)
  return Number(BigInt.asUintN(32, h ^ (h >> 32n)))
}
it('preserves carries, rotations, merging and every xxHash64 tail on unaligned input', () => {
  const bytes = Buffer.alloc(512).subarray(3)
  for (const word of [
    0, 1, 65535, 65536, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff, 0x5555aaaa,
  ]) {
    for (let i = 0; i + 4 <= bytes.length; i += 4) bytes.writeUInt32LE(word, i)
    for (const start of [0, 32, 192])
      for (let tail = 0; tail < 32; tail++) {
        const input = bytes.subarray(0, start + tail)
        expect(xxhash64Low32(input)).toBe(reference(input))
      }
  }
})
