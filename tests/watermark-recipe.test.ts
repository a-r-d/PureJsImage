import { loadFont } from 'purejsimage/text'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { watermark } from '../examples/recipes/watermark.ts'
import { textFontFixture } from './text-font-fixture.ts'

const font = loadFont(textFontFixture())
const white = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#ffffff' } })

it('places white letters on a dark panel after orientation and downscaling', async () => {
  const jpeg = await white(1200, 900).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const output = await watermark(jpeg, font)
  const { data, info } = await sharp(output).greyscale().raw().toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width: 720, height: 960, channels: 1 })
  const pixel = (x: number, y: number) => data[y * info.width + x]
  // The panel covers x=592..703 and y=904..943. White shows through at 15%.
  expect(pixel(600, 912)).toBeGreaterThan(30)
  expect(pixel(600, 912)).toBeLessThan(46)
  expect(pixel(644, 924)).toBeGreaterThan(230) // A in the test font
  expect(pixel(696, 936)).toBeLessThan(46)
  expect(pixel(708, 936)).toBeGreaterThan(245)
  expect(pixel(696, 948)).toBeGreaterThan(245)
})

it.each([
  [143, 72],
  [144, 71],
])('rejects a %i × %i photo that would lose a margin', async (w, h) => {
  const jpeg = await white(w, h).jpeg().toBuffer()
  await expect(watermark(jpeg, font)).rejects.toThrow('Photo too small')
})
