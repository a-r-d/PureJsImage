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
