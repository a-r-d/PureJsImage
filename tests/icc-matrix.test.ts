import { expect, it } from 'vitest'
import {
  applyRgbIcc,
  ownRgbIccTransform,
  parseRgbIccTransform,
  parseRgbIccTransform16,
  type RgbIccTransform,
} from '../src/codecs/icc.ts'
import {
  adobeRgbProfile,
  channelSwappingRgbProfile,
  displayP3RgbProfile,
  rgbLutOnlyProfile,
  sampledSrgbProfile,
} from './icc-fixtures.ts'

const compare = (reference: RgbIccTransform, owned: RgbIccTransform): void => {
  for (const size of [1, 2047, 2048, 65536, 4097]) {
    const pixels = Uint8Array.from({ length: size * 3 }, (_, i) =>
      size === 4097 ? i % 23 : (i * 73 + (i >> 8) * 41) & 255,
    )
    const expected = pixels.slice()
    applyRgbIcc(expected, reference)
    applyRgbIcc(pixels, owned)
    expect(Buffer.compare(pixels, expected)).toBe(0)
  }
}

it('matches scalar conversion across blocks, thumbnails, shadows and unrelated RGB profiles', () => {
  for (const profile of [
    sampledSrgbProfile(),
    displayP3RgbProfile(),
    adobeRgbProfile(),
    channelSwappingRgbProfile(),
    rgbLutOnlyProfile(),
  ]) {
    compare(parseRgbIccTransform(profile), ownRgbIccTransform(parseRgbIccTransform(profile)))
  }
})

it('checks interior extrema and falls back for unknown tables, nonfinite entries and deep curves', () => {
  const matrix = parseRgbIccTransform(sampledSrgbProfile())
  if (matrix.method !== 'matrix') throw new Error('Expected matrix profile')
  for (const value of [0.25, Number.NaN, Infinity]) {
    const blueToRed = matrix.blueToRed.slice()
    blueToRed[103] = value
    const modified = { ...matrix, blueToRed }
    compare(modified, ownRgbIccTransform({ ...modified }))
  }
  const custom = { ...matrix, encode: matrix.encode.slice().reverse() }
  compare(custom, ownRgbIccTransform({ ...custom }))
  const deep = parseRgbIccTransform16(sampledSrgbProfile())
  compare(deep, ownRgbIccTransform({ ...deep }))
})

it('does not cache identities on caller-owned mutable tables', () => {
  const matrix = parseRgbIccTransform(sampledSrgbProfile())
  if (matrix.method !== 'matrix') throw new Error('Expected matrix profile')
  const data = new Uint8Array(8192 * 3).fill(255)
  applyRgbIcc(data, matrix)
  matrix.redToRed.fill(-2)
  applyRgbIcc(data, matrix)
  expect(data[0]).toBe(0)
})
