import sharp from 'sharp'
import { expect, it } from 'vitest'
import { saveTiffPageAsPng } from '../examples/recipes/tiff-page-recipe.ts'

const redPixel = [255, 0, 0, 255]
const bluePixel = [0, 0, 255, 255]

it('saves page 1 (red) and page 2 (blue) from a multi-page TIFF', async () => {
  const buffer = Buffer.alloc(2 * 4 * 3, 0)
  const idx = (i: number) => i * 3
  for (let x = 0; x < 2; x++) {
    for (let y = 0; y < 2; y++) {
      // Page 1 (top-left 2x2): red
      buffer[idx(x * 2 + y)] = 255     // R
      buffer[idx(x * 2 + y) + 1] = 0   // G
      buffer[idx(x * 2 + y) + 2] = 0   // B
      // Page 2 (bottom-right 2x2): blue
      buffer[idx((x * 2 + 2) + (y * 2))] = 0   // R
      buffer[idx((x * 2 + 2) + (y * 2)) + 1] = 0   // G
      buffer[idx((x * 2 + 2) + (y * 2)) + 2] = 255   // B
    }
  }

  const tiffBuffer = await sharp(buffer)
    .ensure()
    .tiff({ pageHeight: 2, compression: 'none' })
    .toBuffer()

  expect(tiffBuffer).toBeTruthy()

  const png1 = await saveTiffPageAsPng(tiffBuffer, 1)
  const png2 = await saveTiffPageAsPng(tiffBuffer, 2)

  expect(png1).toBeTruthy()
  expect(png2).toBeTruthy()

  const meta1 = await sharp(png1).metadata()
  const meta2 = await sharp(png2).metadata()

  expect(meta1).toMatchObject({ width: 2, height: 2 })
  expect(meta2).toMatchObject({ width: 2, height: 2 })

  const pix1 = await sharp(png1)
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer()
  const pix2 = await sharp(png2)
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer()

  expect(pix1[0]).toBe(255)
  expect(pix1[1]).toBe(0)
  expect(pix1[2]).toBe(0)

  expect(pix2[0]).toBe(0)
  expect(pix2[1]).toBe(0)
  expect(pix2[2]).toBe(255)
})

it('rejects page 3 with INVALID_INPUT', async () => {
  const buffer = Buffer.alloc(2 * 4 * 3, 0)
  const idx = (i: number) => i * 3
  for (let x = 0; x < 2; x++) {
    for (let y = 0; y < 2; y++) {
      buffer[idx(x * 2 + y)] = 255     // R
      buffer[idx(x * 2 + y) + 1] = 0   // G
      buffer[idx(x * 2 + y) + 2] = 0   // B
      buffer[idx((x * 2 + 2) + (y * 2))] = 0   // R
      buffer[idx((x * 2 + 2) + (y * 2)) + 1] = 0   // G
      buffer[idx((x * 2 + 2) + (y * 2)) + 2] = 255   // B
    }
  }

  const tiffBuffer = await sharp(buffer)
    .ensure()
    .tiff({ pageHeight: 2, compression: 'none' })
    .toBuffer()

  let threw = false
  try {
    await saveTiffPageAsPng(tiffBuffer, 3)
  } catch (e: any) {
    threw = e.message.includes('INVALID_INPUT') || e.message.includes('frame')
  }
  expect(threw).toBe(true)
})
