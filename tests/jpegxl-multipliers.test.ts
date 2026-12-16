import { describe, expect, it } from 'vitest'
import { roundTripFastLossless, verifyLosslessMultipliers } from './helpers/jpegxl-fast-lossless.ts'

const width = 128
const height = 64

// Deterministic samples spanning both signs of the prediction error.
const gray = (factor: number): Uint8Array => {
  const pixels = new Uint8Array(width * height * 2)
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
  it.each([1, 3, 7] as const)('compresses aligned gray16 at effort %i', async (effort) => {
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
    const result = await roundTripFastLossless(width, height, 'gray16', data, undefined, 3)
    expect(result.checksum).toBe(225714460)
    const ordinary = await roundTripFastLossless(width, height, 'gray16', gray(1), undefined, 3)
    expect(ordinary.checksum).toBe(2358683279)
  })

  it('retains the ordinary stream if the multiplier trial exceeds the working limit', async () => {
    const budget = 195000
    const result = await roundTripFastLossless(width, height, 'gray16', gray(16), budget, 3)
    expect(result.ownedPeak).toBeLessThanOrEqual(budget)
    expect(result.bytes).toBeGreaterThan(14000)
  })

  it.each([1, 3] as const)(
    'selects factors independently across channels and groups at effort %i',
    async (effort) => {
      const result = await verifyLosslessMultipliers(effort)
      expect(result.bytes).toBeLessThan(96000)
    },
  )
})
