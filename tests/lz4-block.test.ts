import { describe, expect, it } from 'vitest'

import { decodeLz4Block } from '../src/compression/lz4/block.ts'
import { ImageError } from '../src/errors.ts'

const literals = (data: Uint8Array): Uint8Array => {
  if (data.byteLength < 15) return Uint8Array.of(data.byteLength << 4, ...data)
  return Uint8Array.of(0xf0, data.byteLength - 15, ...data)
}

describe('LZ4 block decoder', () => {
  it('decodes literal-only and overlapping match blocks', () => {
    expect(decodeLz4Block(literals(Uint8Array.of(1, 2, 3, 4)), { maxOutputBytes: 16 })).toEqual(
      Uint8Array.of(1, 2, 3, 4),
    )
    // token: 1 literal, match length 4. Offset 1 repeats the last literal.
    const repeated = Uint8Array.of(0x10, 0xaa, 1, 0)
    expect(decodeLz4Block(repeated, { maxOutputBytes: 16 })).toEqual(
      Uint8Array.of(0xaa, 0xaa, 0xaa, 0xaa, 0xaa),
    )
  })

  it('rejects truncated input and bounded overflow', () => {
    expect(() => decodeLz4Block(Uint8Array.of(0x10), { maxOutputBytes: 8 })).toThrow(ImageError)
    expect(() => decodeLz4Block(literals(Uint8Array.of(1, 2, 3)), { maxOutputBytes: 2 })).toThrow(
      ImageError,
    )
    try {
      decodeLz4Block(literals(Uint8Array.of(1, 2, 3, 4)), {
        maxOutputBytes: 2,
        expectedOutputBytes: 8,
      })
      throw new Error('Expected LIMIT_EXCEEDED')
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
      expect((error as ImageError).code).toBe('LIMIT_EXCEEDED')
    }
  })
})

function extension(n: number) {
  if (n < 15) return []
  const remaining = n - 15
  return [...Array<number>(Math.floor(remaining / 255)).fill(255), remaining % 255]
}

it('copies only initialized bytes across scalar, bulk and growth boundaries', () => {
  for (const distance of [1, 2, 3, 7, 31, 32, 33, 65535]) {
    const seed = Buffer.alloc(distance)
    for (let i = 0; i < distance; i++) seed[i] = (i * 17 + 5) & 255
    for (const length of [4, 31, 32, 33, 4097, 65537]) {
      const token = (Math.min(15, distance) << 4) | Math.min(length - 4, 15)
      const bytes = Buffer.concat([
        Buffer.from([0, 0, token, ...extension(distance)]),
        seed,
        Buffer.from([
          distance & 255,
          distance >>> 8,
          ...extension(length - 4),
          0x50,
          1,
          2,
          3,
          4,
          5,
          0,
        ]),
      ]).subarray(2, -1)
      const n = distance + length + 5
      const expected = Buffer.alloc(n)
      for (let i = 0; i < n - 5; i++) expected[i] = seed[i % distance] ?? 0
      expected.set([1, 2, 3, 4, 5], n - 5)
      for (const options of [
        { maxOutputBytes: n },
        { maxOutputBytes: n, expectedOutputBytes: n },
      ]) {
        expect(Buffer.compare(decodeLz4Block(bytes, options), expected)).toBe(0)
      }
      expect(() => decodeLz4Block(bytes, { maxOutputBytes: n - 1 })).toThrowError(
        expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
      )
      expect(() =>
        decodeLz4Block(bytes, { maxOutputBytes: n + 1, expectedOutputBytes: n + 1 }),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }))
    }
  }
  for (const input of [
    [0, 0, 0],
    [0x10, 12, 2, 0],
    [0x1f, 12, 1, 0, 255],
  ]) {
    expect(() => decodeLz4Block(Uint8Array.from(input), { maxOutputBytes: 200 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  }
})
