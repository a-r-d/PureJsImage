import sharp from 'sharp'
import { expect, it } from 'vitest'
import { path } from '../src/drawing.ts'
import { createImageLibrary } from '../src/index.ts'
import { rasterizeSvg } from '../src/svg/index.ts'

const doc = (shape: string) => `<svg width="96" height="80">${shape}</svg>`

it.each([
  ...['0 0', '0 1', '1 0', '1 1'].map((flags) => `<path d="M37 30A22 13 27 ${flags} 56 41Z"/>`),
  '<path d="M12 54A4 2 -30 0 1 78 31Z"/>',
  '<path transform="skewX(20) skewY(-10)" d="M12 54A4 2 -30 0 1 78 31Z"/>',
  '<path d="M24 35C26 20 30 20 36 35S42 45 48 34S62 20 68 32T80 40Z"/>',
  '<path d="M10 20Q20 0 30 20T50 20T70 30Z"/>',
  '<rect x="10" y="11" width="60" height="47" rx="13"/>',
  '<rect x="10" y="11" width="60" height="47" ry="3"/>',
  '<rect x="10" y="11" width="60" height="47" rx="9" ry="16"/>',
  '<rect x="10" y="11" width="60" height="20" ry="22"/>',
  '<rect x="10" y="11" width="60" height="47" rx="300" ry="300"/>',
  '<rect x="10" y="11" width="60" height="47" rx="0" ry="5"/>',
])('matches Sharp coverage along curved edges for %s', async (shape) => {
  const svg = doc(shape)
  const { data, width, height } = rasterizeSvg(svg)
  const expected = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer()
  let total = 0,
    maximum = 0
  for (let i = 3; i < data.length; i += 4) {
    const error = Math.abs(Number(data[i]) - expected.readUInt8(i))
    total += error
    maximum = Math.max(error, maximum)
  }
  // The two rasterizers flatten curves differently near pixel boundaries.
  expect(maximum).toBeLessThanOrEqual(36)
  expect(total / (width * height)).toBeLessThan(0.3)
})

it('fills polylines as closed contours but leaves stroke endpoints open', async () => {
  const svg = doc(
    '<polyline points="10,10 70,10 70,70" stroke="black" stroke-width="4" fill="none"/><polyline points="10 20,10 70,60 70"/>',
  )
  const { data } = rasterizeSvg(svg)
  const expected = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer()
  for (const [x, y, alpha] of [
    [20, 10, 255],
    [40, 40, 0],
    [70, 40, 255],
    [20, 60, 255],
    [20, 20, 0],
  ] as const) {
    const i = (y * 96 + x) * 4 + 3
    expect(data[i]).toBe(alpha)
    expect(data[i]).toBe(expected[i])
  }
})

it('strokes two-point polylines as single lines', () => {
  const { data } = rasterizeSvg(
    doc('<polyline points="12,8 12,20" stroke="red" stroke-width="2"/>'),
  )
  const line = rasterizeSvg(
    doc('<line x1="12" y1="8" x2="12" y2="20" stroke="red" stroke-width="2"/>'),
  )
  expect(data).toEqual(line.data)
  expect(data[(14 * 96 + 12) * 4 + 3]).toBe(255)
})

it('supports arcs on drawing layers and resolves reflected controls in the shared parser', async () => {
  const canvas = createImageLibrary([]).create({ width: 32, height: 16 })
  const shape = path('M2 8a6 6 0 1 1 12 0a6 6 0 1 1 -12 0zM16 8Q20 0 24 8T32 8Z', 'red')
  const { data } = await canvas.composite(shape).toRaw()
  expect(data[(8 * 32 + 8) * 4 + 3]).toBe(255)
  expect(data[(12 * 32 + 2) * 4 + 3]).toBe(0)
  expect(data[(10 * 32 + 28) * 4 + 3]).toBe(255)
})

it('bounds rounded corners and rejects invalid radii or coordinates', () => {
  for (const shape of [
    '<rect width="5" height="6" ry="-1"/>',
    '<rect width="5" height="6" rx="1e999"/>',
    '<rect width="5" height="6" transform="skewX(-270)"/>',
    '<rect width="5" height="6" transform="skewY(0,1)"/>',
    '<polyline points="1,2,3"/>',
  ])
    expect(() => rasterizeSvg(doc(shape))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  expect(() =>
    rasterizeSvg(doc('<rect width="8" height="4" rx="1" transform="scale(1e10)"/>')),
  ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
})
