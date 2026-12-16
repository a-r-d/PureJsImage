import { describe, expect, it } from 'vitest'
import {
  roundTripFastLossless,
  verifyFastLosslessChannels,
  verifyRepeatedLosslessColors,
} from './helpers/jpegxl-fast-lossless.ts'

describe('JPEG XL effort-1 channel models', () => {
  it('keeps correlated RGB samples exact in a single group under a bounded working budget', async () => {
    const width = 512,
      height = 256
    const pixels = new Uint8Array(width * height * 3)
    let seed = 42389
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 3
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const base = x + y * 3 + (seed >>> 27)
        pixels[offset] = base & 255
        pixels[offset + 1] = (base + (x >>> 5)) & 255
        pixels[offset + 2] = (base - (y >>> 4)) & 255
      }
    }
    const budget = 5 * 1024 * 1024
    const result = await roundTripFastLossless(width, height, 'rgb8', pixels, budget)
    expect(result.ownedPeak).toBeLessThanOrEqual(budget)
    expect(result.bytes).toBeLessThan(120_000)
  })

  it('keeps hidden colors and repeated runs exact across a one-column edge group', async () => {
    const width = 1025,
      height = 128
    const pixels = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4
        const base = ((x >>> 4) + (y >>> 3)) * 17
        pixels[offset] = base & 255
        pixels[offset + 1] = (base + (x >>> 5)) & 255
        pixels[offset + 2] = (base - (y >>> 4)) & 255
        pixels[offset + 3] = x % 13 === 0 ? 0 : 255
      }
    }
    const budget = 8 * 1024 * 1024
    const result = await roundTripFastLossless(width, height, 'rgba8', pixels, budget)
    expect(result.ownedPeak).toBeLessThanOrEqual(budget)
    expect(result.bytes).toBeLessThan(2_000)
    await expect(
      roundTripFastLossless(width, height, 'rgba8', pixels, 4 * 1024 * 1024),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it.each([8, 16] as const)(
    'compresses repeated %i-bit colors without changing transparent RGB or caller bytes',
    async (depth) => {
      const result = await verifyRepeatedLosslessColors(depth)
      expect(result.samples).toBe(513 * 65 * 4 * (depth / 8))
      expect(result.bytes).toBe(depth === 8 ? 474 : 559)
      expect(result.checksum).toBe(depth === 8 ? 1679616053 : 3138963500)
      expect(result.inputChecksum).toBe(depth === 8 ? 794717347 : 4090140113)
    },
  )
  it.each([8, 16] as const)(
    'recovers the original %i-bit stream when the optional residual cache exceeds the working budget',
    async (depth) => {
      const budget = depth === 8 ? 2305794 : 2476162
      const result = await verifyRepeatedLosslessColors(depth, budget)
      expect(result.bytes).toBe(depth === 8 ? 19594 : 36492)
      expect(result.checksum).toBe(depth === 8 ? 1286743640 : 2550400864)
      expect(result.ownedPeak).toBeLessThanOrEqual(budget)
      expect(result.inputChecksum).toBe(depth === 8 ? 794717347 : 4090140113)
    },
  )
  it.each([8, 16] as const)(
    'keeps %i-bit RGB exact under constant alpha and a final outlier in one group',
    async (depth) => {
      const result = await verifyFastLosslessChannels(depth)
      expect(result.alphaResults).toHaveLength(3)
      expect(result.reference.samples).toBe(1025 * 41 * 3 * (depth / 8))
      // The prefix and ANS trials retain the original winning stream.
      expect(result.mixed.checksum).toBe(depth === 8 ? 1506302279 : 1925502620)
    },
  )
  it.each(['gray8', 'gray16'] as const)(
    'stores a nonzero %s constant across vertical groups',
    async (format) => {
      const width = 3,
        height = 1025,
        sampleBytes = format === 'gray16' ? 2 : 1
      const pixels = new Uint8Array(width * height * sampleBytes)
      for (let offset = 0; offset < pixels.length; offset += sampleBytes) {
        if (sampleBytes === 2) pixels[offset] = 0x91
        pixels[offset + sampleBytes - 1] = 0xb3
      }
      const result = await roundTripFastLossless(width, height, format, pixels)
      expect(result.bytes).toBeLessThan(256)
    },
  )
  it('keeps unrelated channel noise exact across the DC group boundary', async () => {
    const width = 8193,
      height = 3
    const pixels = new Uint8Array(width * height * 4)
    let state = 0x51d403e7
    for (let position = 0; position < pixels.length; position++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      pixels[position] = state >>> 24
    }
    const result = await roundTripFastLossless(width, height, 'rgba8', pixels)
    expect(result.samples).toBe(pixels.length)
  })
})
