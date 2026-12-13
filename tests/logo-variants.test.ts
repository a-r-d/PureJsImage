import sharp from 'sharp'
import { expect, it } from 'vitest'
import { makeLogoVariants } from '../examples/recipes/logo-variants.ts'

const logoPng = async () => {
  const width = 1024
  const height = 256
  const channels = 4
  const data = Buffer.alloc(width * height * channels)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels
      data[i] = 30
      data[i + 1] = 90
      data[i + 2] = 180
      data[i + 3] = x < width / 2 ? 255 : 128
    }
  }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer()
}

it('makes a wide logo and a square PNG with transparent padding', async () => {
  const output = await makeLogoVariants(new Uint8Array(await logoPng()))

  const wide = await sharp(output.wide).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  expect(wide.info).toMatchObject({ width: 256, height: 64, channels: 4 })
  expect(wide.data[3]).toBe(255)
  expect(wide.data[255 * 4 + 3]).toBe(128)

  const square = await sharp(output.square)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(square.info).toMatchObject({ width: 256, height: 256, channels: 4 })

  const clearRow = Buffer.alloc(256 * 4)
  for (let y = 0; y < 96; y++) {
    expect(square.data.subarray(y * 256 * 4, (y + 1) * 256 * 4).equals(clearRow)).toBe(true)
  }
  for (let y = 160; y < 256; y++) {
    expect(square.data.subarray(y * 256 * 4, (y + 1) * 256 * 4).equals(clearRow)).toBe(true)
  }

  for (let y = 0; y < 64; y++) {
    const wideRow = wide.data.subarray(y * 256 * 4, (y + 1) * 256 * 4)
    const squareRow = square.data.subarray((y + 96) * 256 * 4, (y + 96 + 1) * 256 * 4)
    expect(squareRow.equals(wideRow)).toBe(true)
  }
})
