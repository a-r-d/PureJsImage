import sharp from 'sharp'
import { expect, it } from 'vitest'
import { makeThumbnail } from '../examples/recipes/orientation.ts'

// The yellow marker at (300, 800) moves to (400, 300) after the clockwise turn.
const phonePhoto = () =>
  sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#9bd4ec' } })
    .composite([
      {
        input: { create: { width: 80, height: 80, channels: 3, background: '#ffca30' } },
        left: 260,
        top: 760,
      },
    ])
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()

const checkMarker = async (jpeg: Uint8Array, x: number, y: number) => {
  const [red, green, blue] = await sharp(jpeg)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer()
  expect(red).toBeGreaterThan(240)
  expect(green).toBeGreaterThan(185)
  expect(blue).toBeLessThan(65)
}

const checkYellowMarker = async (jpeg: Uint8Array, x: number, y: number) => {
  const [red, green, blue] = await sharp(jpeg)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer()
  expect(red).toBeGreaterThanOrEqual(231)
  expect(red).toBeLessThanOrEqual(255)
  expect(green).toBeGreaterThanOrEqual(178)
  expect(green).toBeLessThanOrEqual(226)
  expect(blue).toBeGreaterThanOrEqual(64)
  expect(blue).toBeLessThanOrEqual(112)
}

// Mirrored JPEG test: orientation-2.jpg has EXIF orientation 2 (mirrored horizontal).
// After autoOrient, the yellow sun should be accessible via the crop.
// A crop can be the right size and still show the wrong side if autoOrient is skipped.
it('turns the tagged JPEG upright and leaves no rotation for the next upload', async () => {
  const portrait = await makeThumbnail(await phonePhoto())
  const metadata = await sharp(portrait).metadata()
  expect(metadata).toMatchObject({ width: 300, height: 400 })
  expect(metadata.exif).toBeUndefined()
  await checkMarker(portrait, 100, 75)
  const reuploaded = await makeThumbnail(portrait)
  await checkMarker(reuploaded, 100, 75)
})

it('crops the upright full-size photo before resizing the square', async () => {
  const square = await makeThumbnail(await phonePhoto(), {
    x: 200,
    y: 100,
    width: 800,
    height: 800,
  })
  expect(await sharp(square).metadata()).toMatchObject({ width: 400, height: 400 })
  await checkMarker(square, 100, 100)
})

it('crops a mirrored JPEG and preserves the correct yellow region', async () => {
  const fs = await import('fs')
  const bufferedImage = await fs.promises.readFile('docs-astro/public/fixtures/exif/orientation-2.jpg')
  const portrait = await makeThumbnail(bufferedImage, {
    x: 0,
    y: 0,
    width: 112,
    height: 104,
  })
  const metadata = await sharp(portrait).metadata()
  expect(metadata).toMatchObject({ width: 400, height: 400 })
  expect(metadata.exif).toBeUndefined()
  await checkYellowMarker(portrait, 56, 52)
})
