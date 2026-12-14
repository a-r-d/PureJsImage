import sharp from 'sharp'
import { expect, it } from 'vitest'
import { webpToPng } from '../examples/recipes/webp-to-png.ts'

it('preserves transparent, half-transparent and opaque pixels in a PNG logo for React PDF', async () => {
  const pixels = Uint8Array.of(0, 0, 0, 0, 255, 0, 0, 128, 0, 0, 255, 255)
  const webp = await sharp(pixels, { raw: { width: 3, height: 1, channels: 4 } })
    .webp({ lossless: true })
    .toBuffer()

  const png = await webpToPng(webp)
  expect(Buffer.isBuffer(png)).toBe(true)
  const logo = sharp(png)
  expect(await logo.metadata()).toMatchObject({
    format: 'png',
    width: 3,
    height: 1,
    hasAlpha: true,
  })
  const rgba = await logo.raw().toBuffer()
  expect([rgba[3], rgba[7], rgba[11]]).toEqual([0, 128, 255])
})

it('rejects a WebP with more than one frame', async () => {
  const webp = await sharp(Uint8Array.of(255, 0, 0, 0, 0, 255), {
    raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
  })
    .webp({ lossless: true })
    .toBuffer()
  await expect(webpToPng(webp)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})
