import { expect, it } from 'vitest'
import { luptonRgb, narrowbandRgb, zScale } from '../src/scientific/astronomy/display.ts'

it('matches Astropy 8 make_lupton_rgb stretch=1, Q=8 to nearest byte without changing samples', () => {
  const plane = (gain: number) => ({
    width: 4,
    height: 1,
    data: Float64Array.from([0.1, 0.5, 80, 0], (value) => gain * value),
  })
  const red = plane(1),
    green = plane(2),
    blue = plane(4)
  const result = luptonRgb(red, green, blue)
  expect([...result]).toEqual([21, 41, 82, 255, 44, 87, 175, 255, 64, 128, 255, 255, 0, 0, 0, 255])
  expect(narrowbandRgb({ palette: 'SHO', sii: red, ha: green, oiii: blue })).toEqual(result)
  expect(
    narrowbandRgb({
      palette: 'HOO',
      ha: red,
      oiii: { ...blue, mask: Uint8Array.of(0, 1, 1, 1) },
    })[3],
  ).toBe(0)
  expect(red).toEqual(plane(1))
  expect(() => luptonRgb(red, green, blue, { maxOutputBytes: 4 })).toThrow()
})
it('fits display limits on finite unmasked samples and clips outliers', () => {
  const data = Float64Array.from({ length: 1000 }, (_, i) => i)
  const frame = { data, width: 1000, height: 1 }
  expect(zScale(frame)).toEqual([0, 999])
  data[999] = 1e10
  expect(zScale(frame)[1]).toBeLessThan(3000)
  expect(() => zScale({ ...frame, mask: new Uint8Array(1000) })).toThrow()
})

it('samples both axes when the default ZScale sample count equals the row count', () => {
  const width = 1000,
    height = 1000
  const data = new Uint16Array(width * height)
  const frame = { data, width, height }
  for (let i = 0; i < data.length; i++) data[i] = i % width
  expect(zScale(frame)).toEqual([0, 999])
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(i / width)
  expect(zScale(frame)).toEqual([0, 999])
})

it('samples both phases of Bayer rows even with a masked border', () => {
  const width = 102,
    height = 1000
  const data = new Uint8Array(width * height)
  const mask = new Uint8Array(data.length)
  for (let y = 0; y < height; y++) {
    for (let x = 1; x < width - 1; x++) {
      mask[y * width + x] = 1
      data[y * width + x] = x % 2 === y % 2 ? 150 : x % 2 ? 75 : 240
    }
  }
  expect(zScale({ width, height, data, mask })).toEqual([75, 240])
})

it('falls back to the valid range when a sparse feature misses every sample', () => {
  const data = Float64Array.of(5, 9, 5, NaN, 5, 5, 5, Infinity, -100)
  const mask = Uint8Array.of(1, 1, 1, 1, 1, 1, 1, 1, 0)
  const frame = { data, mask, width: 3, height: 3 }
  expect(zScale(frame, { samples: 2 })).toEqual([5, 9])
  data[1] = 5
  expect(zScale(frame, { samples: 2 })).toEqual([5, 5])
})
