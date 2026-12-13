import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { resolveLimits } from '../src/limits.ts'
import {
  decodeFitsGzip,
  decodeFitsRice,
  openFitsGzip,
  probeFitsGzip,
} from '../src/scientific/formats/fits-compression.ts'
import { MemorySource } from '../src/source.ts'

const hex = (value: string): Uint8Array => Uint8Array.from(Buffer.from(value, 'hex'))

// Compressed payloads from Astropy 8.0.3 CompImageHDU and its Rice1, Gzip1,
// and Gzip2 codecs. Expected bytes are the original big-endian NumPy arrays.
describe('FITS RICE_1 tiles', () => {
  it('decodes a constant block and a partial block without byte alignment', () => {
    const expected = new Uint8Array(53).fill(7, 0, 32).fill(41, 32)
    expected.set([4, 4, 8, 21, 41, 42, 42, 43, 42], 32)
    expect(decodeFitsRice(hex('0708e08001000004a5f5555500'), expected.length, 1, 32)).toEqual(
      expected,
    )
  })

  it('decodes a 16-sample block and continues prediction into its final pixel', () => {
    const expected = Uint8Array.from({ length: 34 }, (_, i) => (i % 2 === 0 ? 0 : i >> 1))
    expect(decodeFitsRice(hex('00001924924924924480'), 17, 2, 16)).toEqual(expected)
  })

  it('wraps differences across signed and unsigned sample boundaries', () => {
    expect(decodeFitsRice(hex('0034a0'), 4, 1, 32)).toEqual(hex('00ff00ff'))
    expect(decodeFitsRice(hex('80001a50'), 4, 2, 32)).toEqual(hex('80007fff80007fff'))
    expect(decodeFitsRice(hex('800000000d28'), 4, 4, 32)).toEqual(
      hex('800000007fffffff800000007fffffff'),
    )
  })

  it('handles split remainders and full-width differences for every sample size', () => {
    expect(decodeFitsRice(hex('00000002149c1020'), 6, 4, 32)).toEqual(
      hex('00000002000000030000000100000001000000050000000a'),
    )
    expect(decodeFitsRice(hex('00e00fcff00fa0'), 5, 1, 32)).toEqual(hex('003fff3f00'))
    expect(decodeFitsRice(hex('8000f0000fffefffffffffffd0'), 5, 2, 32)).toEqual(
      hex('8000ffff7fffffff8000'),
    )
    expect(
      decodeFitsRice(hex('80000000d000000007fffffff7ffffffffffffffffffffffe8'), 5, 4, 32),
    ).toEqual(hex('80000000ffffffff7fffffffffffffff80000000'))
  })

  it('rejects truncated blocks, impossible differences, reserved modes and leftover bits', () => {
    const tile = hex('000229382040')
    for (let length = 0; length < tile.length; length += 1) {
      expect(() => decodeFitsRice(tile.subarray(0, length), 6, 2, 32)).toThrow(
        expect.objectContaining({ code: 'TRUNCATED_INPUT' }),
      )
    }
    expect(() => decodeFitsRice(hex('0028'), 1, 1, 32)).toThrow(/initial difference/)
    expect(() => decodeFitsRice(hex('00c00000'), 1, 1, 32)).toThrow(/sample width/)
    expect(() => decodeFitsRice(hex('00000000d8'), 1, 4, 32)).toThrow(/reserved code/)
    expect(() => decodeFitsRice(hex('0001'), 1, 1, 32)).toThrow(/trailing data/)
    expect(() => decodeFitsRice(hex('000000'), 1, 1, 32)).toThrow(/trailing data/)
  })

  it('rejects unsupported blocks and oversized output before allocating it', () => {
    expect(() => decodeFitsRice(hex('0000'), 1, 1, 8)).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
    )
    expect(() => decodeFitsRice(hex('0000'), 2 ** 30, 4, 32)).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    )
    expect(() => decodeFitsRice(hex('0000'), 0, 2, 32)).toThrow(/pixel count/)
  })
})

describe('FITS gzip tiles', () => {
  const gzip1 = hex('1f8b08007b1d1e6b02ff63e061e067e0f9ff1f0057c9ee9708000000')
  const gzip2 = hex('1f8b08007b1d1e6b02ff636060f8cfc3cff31f00e1407b6f08000000')

  it('matches unshuffled and shuffled 16-bit tile bytes', async () => {
    const expected = hex('000c000f000cffff')
    expect(await decodeFitsGzip(gzip1, 8, 2, false)).toEqual(expected)
    expect(await decodeFitsGzip(gzip2, 8, 2, true)).toEqual(expected)
  })

  it('reverses GZIP_2 byte planes without interpreting numeric values or losing signed zero', async () => {
    const bytes = hex('1f8b08007b1d1e6b02ff63f463f80f003ef7fece04000000')
    const ints = hex('1f8b08007b1d1e6b02ff636060f8cf00c53cfc3cff013054439210000000')
    const doubles = hex('1f8b08007b1d1e6b02ff6bb03f50cff0c1f5070383020336000011852b9b20000000')
    expect(await decodeFitsGzip(bytes, 4, 1, true)).toEqual(hex('014e00ff'))
    expect(await decodeFitsGzip(ints, 16, 4, true)).toEqual(hex('0000000c0000000f0000000cffffffff'))
    expect(await decodeFitsGzip(doubles, 32, 8, true)).toEqual(
      hex('80000000000000003ff0000000000000c0452000000000007ff8000000000000'),
    )
  })

  it('checks sample alignment, exact output size, integrity and truncation', async () => {
    await expect(decodeFitsGzip(gzip1, 7, 2, false)).rejects.toThrow(/aligned/)
    await expect(decodeFitsGzip(gzip1, 6, 2, false)).rejects.toThrow(/dimensions/)
    await expect(decodeFitsGzip(gzip1, 10, 2, false)).rejects.toThrow(/dimensions/)
    await expect(decodeFitsGzip(gzip2.subarray(0, 9), 8, 2, true)).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
    const corrupt = gzip2.slice()
    corrupt[corrupt.length - 8] = 0
    await expect(decodeFitsGzip(corrupt, 8, 2, true)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('enforces the output bound even if a large stream claims a tiny uncompressed size', async () => {
    const corrupt = gzipSync(new Uint8Array(256 * 1024))
    corrupt.writeUInt32LE(4, corrupt.length - 4)
    await expect(decodeFitsGzip(corrupt, 4, 2, true)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })
})

describe('whole-file FITS gzip', () => {
  const header = new TextEncoder().encode('SIMPLE  =                    T'.padEnd(80, ' '))
  const document = new Uint8Array(2880 * 12)
  document.set(header)
  // Keep the stream longer than the 4096-byte probe without relying on random inputs.
  for (let i = 80; i < document.length; i += 1) document[i] = (i * i) >>> 8
  const gzip = gzipSync(document)
  const source = new MemorySource(gzip)

  it('probes only one card and propagates cancellation', async () => {
    expect(gzip.length).toBeGreaterThan(4096)
    expect(await probeFitsGzip(gzip.subarray(0, 4096))).toEqual(header)
    expect(await probeFitsGzip(gzipSync(header.subarray(0, 79)))).toBeUndefined()
    expect(await probeFitsGzip(gzip.subarray(0, 5))).toBeUndefined()
    const error = new Error('cancelled')
    await expect(probeFitsGzip(gzip, AbortSignal.abort(error))).rejects.toBe(error)
    await expect(openFitsGzip(source, resolveLimits(), AbortSignal.abort(error))).rejects.toBe(
      error,
    )
  })

  it('enforces independent compressed and decoded limits and checks the complete stream', async () => {
    const decoded = await openFitsGzip(
      source,
      resolveLimits({ maxInputBytes: source.size, maxDecodedBytes: document.length }),
    )
    expect(decoded.size).toBe(document.length)
    expect(await decoded.read(2800, 160)).toEqual(document.subarray(2800, 2960))
    await expect(
      openFitsGzip(source, resolveLimits({ maxInputBytes: source.size - 1 })),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(
      openFitsGzip(source, resolveLimits({ maxDecodedBytes: document.length - 1 })),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(
      openFitsGzip(new MemorySource(gzip.subarray(0, -1)), resolveLimits()),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects a compressed file too large for one array before trying to read it', async () => {
    const read = vi.fn(async () => new Uint8Array(0))
    const huge = { size: 2 ** 32, read }
    await expect(
      openFitsGzip(huge, resolveLimits({ maxInputBytes: huge.size })),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect(read).not.toHaveBeenCalled()
  })

  it('reports unavailable gzip support without attempting an unbounded fallback', async () => {
    vi.stubGlobal('DecompressionStream', undefined)
    try {
      expect(await probeFitsGzip(gzip)).toBeUndefined()
      await expect(openFitsGzip(source, resolveLimits())).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
