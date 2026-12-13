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
