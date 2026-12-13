import { it } from 'vitest'
import { writeYcbcrPixel } from '../src/codecs/jpeg-baseline.ts'

it('matches the previous clamped and truncated bytes for all YCbCr triples', () => {
  const clamp = (value: number): number => Math.min(255, Math.max(0, value))
  const reference = new Uint8Array(3)
  const actual = new Uint8ClampedArray(3)
  for (let cb = -128; cb < 128; cb++) {
    for (let cr = -128; cr < 128; cr++) {
      for (let y = 0; y < 256; y++) {
        reference[0] = clamp(y + 1.402 * cr)
        reference[1] = clamp(y - 0.3441363 * cb - 0.71413636 * cr)
        reference[2] = clamp(y + 1.772 * cb)
        writeYcbcrPixel(actual, 0, y, cb, cr)
        if (
          actual[0] !== reference[0] ||
          actual[1] !== reference[1] ||
          actual[2] !== reference[2]
        ) {
          throw new Error(`YCbCr (${y}, ${cb}, ${cr}) produced ${actual} instead of ${reference}`)
        }
      }
    }
  }
})
