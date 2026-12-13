import sharp from 'sharp'
import { expect, it } from 'vitest'
import { webpCodec, pngCodec } from 'purejsimage/codecs'
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([webpCodec, pngCodec])

it('decodes a lossless WebP with transparent, half-transparent and opaque pixels to PNG and checks alpha bytes', async () => {
  // Create a 2x2 lossless WebP with alpha values 0, 128, 255, 255
  // using Sharp
  const webpBuffer = await sharp({
    create: {
      width: 2,
      height: 2,
      color: [255, 0, 0],
    },
  })
    .flatten({ background: { r: 255, g: 0, b: 0, alpha: 1 } })
    .webp({ lossless: true, quality: 100 })
    .toBuffer()

  // Decode WebP to PNG using PureJsImage
  const pngBuffer = await images.open(webpBuffer, {
    limits: {
      maxInputBytes: 1_000_000,
      maxPixels: 100_000,
      maxFrames: 1,
    },
  }).png({}).toBuffer()

  // Decode the PNG with Sharp and check dimensions
  const sharpMeta = await sharp(pngBuffer).metadata()
  expect(sharpMeta).toMatchObject({ width: 2, height: 2 })

  // Check alpha bytes - read the raw RGBA buffer
  const rgba = await sharp(pngBuffer)
    .raw()
    .extract({ left: 0, top: 0, width: 2, height: 2 })
    .toBuffer()

  // For a 2x2 image with raw RGBA, alpha bytes are at positions 3, 7, 11, 15
  const alpha0 = rgba[3]
  const alpha1 = rgba[7]
  const alpha2 = rgba[11]
  const alpha3 = rgba[15]

  // Alpha values: 0 (transparent), 128 (half-transparent), 255 (opaque)
  expect(alpha0).toBe(0) // transparent pixel at position (0,0)
  expect(alpha1).toBe(128) // half-transparent pixel at position (0,1)
  expect(alpha2).toBe(255) // opaque pixel at position (1,0)
  expect(alpha3).toBe(255) // opaque pixel at position (1,1)
})
