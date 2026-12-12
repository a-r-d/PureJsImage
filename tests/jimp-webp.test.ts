import sharp from 'sharp'
import { expect, it } from 'vitest'
import { JimpWithWebp } from '../examples/jimp-webp/format.ts'

it('uses WebP alongside Jimp plugins and preserves hidden colors in lossless output', async () => {
  const image = new JimpWithWebp({ width: 16, height: 8, color: 0x53bdf5ff })
  image.setPixelColor(0xffdb17a5, 3, 5)
  image.setPixelColor(0x2000f800, 2, 2)
  const pixels = Buffer.from(image.bitmap.data)
  const webp = await image.getBuffer('image/webp', { lossless: true })
  expect(await sharp(webp).ensureAlpha().raw().toBuffer()).toEqual(pixels)
  expect(image.bitmap.data).toEqual(pixels)

  const resized = image.resize({ w: 8 })
  const photo = await resized.getBuffer('image/webp', { quality: 80 })
  const rgba = await sharp(photo).ensureAlpha().raw().toBuffer()
  expect(rgba.length).toBe(resized.width * resized.height * 4)
  for (let i = 3; i < rgba.length; i += 4) expect(rgba[i]).toBe(resized.bitmap.data[i])
})

it('reads an independent WebP in Jimp and rejects truncated input', async () => {
  const pixels = Buffer.from([1, 2, 3, 4, 255, 174, 23, 255])
  const webp = await sharp(pixels, { raw: { width: 2, height: 1, channels: 4 } })
    .webp({ lossless: true })
    .toBuffer()
  const decoded = await JimpWithWebp.read(webp)
  expect(decoded.bitmap.data).toEqual(pixels)
  expect([decoded.width, decoded.height]).toEqual([2, 1])
  await expect(JimpWithWebp.read(webp.subarray(0, 18))).rejects.toThrow()
})

it('rejects animated WebP instead of dropping frames', async () => {
  const webp = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
    raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
  })
    .webp({ lossless: true, delay: [100, 100] })
    .toBuffer()
  await expect(JimpWithWebp.read(webp)).rejects.toThrow(/only reads still WebP/)
})

it('checks the pixel limit on compressed WebP before decoding the bitmap', async () => {
  const webp = await sharp({
    create: { width: 2001, height: 2000, channels: 3, background: 'white' },
  })
    .webp({ lossless: true, effort: 0 })
    .toBuffer()
  await expect(JimpWithWebp.read(webp)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})
