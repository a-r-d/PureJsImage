import { describe, expect, it } from 'vitest'
import { roundTripFastLossless, verifyLosslessMultipliers } from './helpers/jpegxl-fast-lossless.ts'

const width = 128
const height = 64

// Deterministic samples spanning both signs of the prediction error.
const gray = (factor: number, sampleCount = width * height): Uint8Array => {
  const pixels = new Uint8Array(sampleCount * 2)
  const view = new DataView(pixels.buffer)
  const levels = Math.floor(65535 / factor) + 1
  let state = 13
  for (let i = 0; i < pixels.length; i += 2) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    view.setUint16(i, ((state >>> 16) % levels) * factor)
  }
  return pixels
}

describe('JPEG XL exact Modular residual multipliers', () => {
  // Checksums from main before the multiplier search, including a two-group RGB image.
  it('keeps the default lossless stream unchanged', async () => {
    const result = await roundTripFastLossless(width, height, 'gray16', gray(16))
    expect(result.checksum).toBe(1900438417)
  })

  it.each([1, 3] as const)(
    'keeps the original single and multi-group streams at effort %i',
    async (effort) => {
      const single = await roundTripFastLossless(
        width,
        height,
        'gray16',
        gray(16),
        undefined,
        effort,
      )
      expect(single.checksum).toBe(1900438417)
      const grouped = await verifyLosslessMultipliers(effort)
      expect(grouped.checksum).toBe(effort === 1 ? 3133380541 : 4245738674)
    },
  )

  it.each([5, 7, 9] as const)('compresses aligned gray16 at effort %i', async (effort) => {
    for (const [factor, ceiling] of [
      [16, 14000],
      [257, 10000],
      [65535, 2000],
    ] as const) {
      const result = await roundTripFastLossless(
        width,
        height,
        'gray16',
        gray(factor),
        undefined,
        effort,
      )
      expect(result.bytes).toBeLessThan(ceiling)
    }
  })

  it('preserves an off-grid final sample and the original full-range stream', async () => {
    const data = gray(16)
    new DataView(data.buffer).setUint16(data.length - 2, 1)
    const result = await roundTripFastLossless(width, height, 'gray16', data, undefined, 5)
    expect(result.checksum).toBe(4118200421)
    const ordinary = await roundTripFastLossless(width, height, 'gray16', gray(1), undefined, 5)
    expect(ordinary.checksum).toBe(794077966)
  })

  it('fits the compact stream in the budget that previously held only the ordinary stream', async () => {
    const data = gray(16, 256 * 192)
    const budget = 1920000
    const result = await roundTripFastLossless(256, 192, 'gray16', data, budget, 5)
    expect(result.ownedPeak).toBeLessThanOrEqual(budget)
    expect(result.checksum).toBe(139086469)
    expect(result.bytes).toBe(78298)
  })

  it('retains the ordinary stream if the multiplier trial exceeds the working limit', async () => {
    const data = gray(16, 320 * 256)
    const budget = 2840000
    const compact = await roundTripFastLossless(320, 256, 'gray16', data, undefined, 5)
    expect(compact.ownedPeak).toBeGreaterThan(budget)
    const result = await roundTripFastLossless(320, 256, 'gray16', data, budget, 5)
    expect(result.ownedPeak).toBeLessThanOrEqual(budget)
    expect(result.checksum).toBe(1536673456)
    expect(result.bytes).toBeGreaterThan(compact.bytes)
  })

  it.each([5, 7, 9] as const)(
    'selects factors independently across channels and groups at effort %i',
    async (effort) => {
      const result = await verifyLosslessMultipliers(effort)
      expect(result.bytes).toBeLessThan(96000)
    },
  )
})
