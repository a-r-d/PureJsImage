import { describe, expect, it } from 'vitest'
import { verifyJpegXlLumaContexts } from './jpegxl-luma-contexts.ts'
import { lumaFixture } from './jpegxl-parity.ts'

/**
 * Registers the effort-9 luma and spatial context cases for synchronous or asynchronous
 * encoding. Each half lives in its own test file so the slow tier runs them on separate workers.
 */
export const defineJpegXlLumaContextTests = (asynchronous: boolean): void => {
  const { blocks, results, exhaustive } = lumaFixture
  const timeout = exhaustive ? 600_000 : 60_000
  describe('JPEG XL effort-9 luma and spatial contexts', () => {
    it(
      `preserves complete pixels through both optional LIMIT paths, async=${asynchronous}`,
      async () => {
        const preceding = await verifyJpegXlLumaContexts(asynchronous, blocks, 'limit')
        const median = await verifyJpegXlLumaContexts(asynchronous, blocks, 'group-limit')
        const selected = await verifyJpegXlLumaContexts(asynchronous, blocks)
        expect([preceding, median, selected]).toEqual(results)
        expect(preceding.hits).toBe(2)
        expect(preceding.groupHits).toBe(0)
        expect(median.hits).toBe(2)
        expect(median.groupHits).toBe(1)
        expect(selected.hits).toBe(2)
        expect(selected.groupHits).toBeGreaterThan(1)
        expect(median.bytes).toBeLessThan(preceding.bytes)
        expect(selected.bytes).toBeLessThanOrEqual(median.bytes)
        expect(median.decodedChecksum).toBe(preceding.decodedChecksum)
        expect(selected.decodedChecksum).toBe(preceding.decodedChecksum)
        expect(selected.colorMaximum).toBeGreaterThan(selected.colorMinimum)
        expect(selected.samples).toBe((blocks[0] * 8 - 3) * (blocks[1] * 8 - 1) * 4)
        for (const result of [preceding, median, selected]) {
          expect(result.callerPreserved).toBe(true)
          expect(result.alphaError).toBe(0)
          expect(result.live).toBe(0)
          expect(result.allocations).toBe(0)
          expect(result.peak).toBeLessThanOrEqual(67_108_864)
        }
      },
      timeout,
    )
    for (const failure of ['invalid', 'group-invalid'] as const) {
      it(
        `propagates ${failure} allocation errors and releases preceding sections, async=${asynchronous}`,
        async () => {
          const result = await verifyJpegXlLumaContexts(asynchronous, blocks, failure)
          expect(result.propagated).toBe(true)
          expect(result.hits).toBe(failure === 'invalid' ? 1 : 2)
          expect(result.groupHits).toBe(failure === 'invalid' ? 0 : 1)
          expect(result.live).toBe(0)
          expect(result.allocations).toBe(0)
          expect(result.callerPreserved).toBe(true)
        },
        timeout,
      )
    }
    if (asynchronous) {
      for (const failure of ['cancel', 'group-cancel'] as const) {
        it(
          `propagates ${failure} and releases every preceding stream`,
          async () => {
            const result = await verifyJpegXlLumaContexts(true, blocks, failure)
            expect(result.propagated).toBe(true)
            expect(result.hits).toBe(failure === 'cancel' ? 1 : 2)
            if (failure === 'group-cancel') expect(result.groupHits).toBeGreaterThan(0)
            else expect(result.groupHits).toBe(0)
            expect(result.live).toBe(0)
            expect(result.allocations).toBe(0)
            expect(result.callerPreserved).toBe(true)
          },
          timeout,
        )
      }
      return
    }
    it(
      'does not attempt complete luma alternatives at effort 7',
      async () => {
        const control = exhaustive ? ([256, 256] as const) : blocks
        const result = await verifyJpegXlLumaContexts(false, control, 'none', 7)
        expect(result.hits).toBe(0)
        expect(result.groupHits).toBe(0)
        expect(result.samples).toBe((control[0] * 8 - 3) * (control[1] * 8 - 1) * 4)
        expect(result.live).toBe(0)
        expect(result.allocations).toBe(0)
      },
      timeout,
    )
    it(
      'attempts complete luma alternatives at effort 9 below the former size gate',
      async () => {
        const vertical = [exhaustive ? 255 : 4, 257] as const
        const fast = await verifyJpegXlLumaContexts(false, vertical, 'none', 7)
        const result = await verifyJpegXlLumaContexts(false, vertical)
        expect(fast.hits).toBe(0)
        expect(fast.groupHits).toBe(0)
        expect(fast.samples).toBe(result.samples)
        expect(fast.decodedChecksum).toBe(result.decodedChecksum)
        expect(fast.alphaError).toBe(0)
        expect(fast.live).toBe(0)
        expect(fast.allocations).toBe(0)
        expect(fast.peak).toBeLessThanOrEqual(67_108_864)
        expect(result.hits).toBe(2)
        expect(result.groupHits).toBeGreaterThan(1)
        expect(result.samples).toBe((vertical[0] * 8 - 3) * (vertical[1] * 8 - 1) * 4)
        expect(result.callerPreserved).toBe(true)
        expect(result.alphaError).toBe(0)
        expect(result.live).toBe(0)
        expect(result.allocations).toBe(0)
        expect(result.peak).toBeLessThanOrEqual(67_108_864)
      },
      timeout,
    )
  })
}
