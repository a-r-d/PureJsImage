import sharp from 'sharp'
import { expect, it } from 'vitest'
import { Image } from './image-library.ts'

it('compresses the ImageScript gradient and preserves hidden RGB and alpha across bands', async () => {
  const width = 256,
    height = 160
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      data[i] = x
      data[i + 1] = y
      data[i + 2] = x ^ y
      data[i + 3] = x + 3 * y
    }
  }
  const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
  const file = await image.avif({ lossless: 'rgb' }).toUint8Array()
  // The previous DC-only predictor produced 21,615 bytes.
  expect(file.length).toBeLessThan(16_000)
  expect((await sharp(file).ensureAlpha().raw().toBuffer()).equals(data)).toBe(true)
  const raw = await (await Image.open(file)).toRaw()
  expect(raw.format).toBe('rgba8')
  expect(raw.data.length).toBe(data.length)
  expect(raw.data.every((sample, i) => sample === data[i])).toBe(true)
})

it('uses shared detail in correlated RGB with clipping and odd edges', async () => {
  const width = 131,
    height = 137
  const data = new Uint8Array(width * height * 3)
  let seed = 0x3e91bafc
  for (let i = 0; i < data.length; i += 3) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const green = seed >>> 24
    data[i] = Math.min(255, green + 7)
    data[i + 1] = green
    data[i + 2] = Math.max(0, green - 11)
  }
  const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
  const file = await image.avif({ lossless: 'rgb' }).toUint8Array()
  // The DC-only stream was 79,257 bytes. Shared detail should bring
  // these full-range noise channels below even the raw RGB byte count.
  expect(file.length).toBeLessThan(data.length)
  expect((await sharp(file).raw().toBuffer()).equals(data)).toBe(true)
  const raw = await (await Image.open(file)).toRaw()
  expect(raw.format).toBe('rgba8')
  expect(raw.data.length).toBe(width * height * 4)
  expect(raw.data.every((sample, i) => sample === (i % 4 === 3 ? 255 : data[i - (i >> 2)]))).toBe(
    true,
  )
})
