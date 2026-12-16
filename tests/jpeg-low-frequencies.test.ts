import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([jpegCodec])

it('matches progressive reconstruction across sparse and detailed JPEG blocks in an odd crop', async () => {
  // Each 8x8 block has a different horizontal and vertical frequency. This
  // includes all ten low-frequency positions and the next diagonal beyond them.
  const width = 40
  const height = 40
  const wave = (n: number) => Math.cos((((n % 8) * 2 + 1) * Math.floor(n / 8) * Math.PI) / 16)
  const pixels = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3
      const amplitude = wave(x) * wave(y)
      pixels[offset] = Math.round(156 + 72 * amplitude)
      pixels[offset + 1] = Math.round(112 + 48 * amplitude)
      pixels[offset + 2] = Math.round(96 - 80 * amplitude)
    }
  }
  const source = images.fromRaw(pixels, { width, height, format: 'rgb8' })
  const options = { quality: 68, chromaSubsampling: '444', restartInterval: 3 } as const
  const baseline = await images.open(await source.jpeg(options).toBuffer())
  const progressive = await images.open(
    await source.jpeg({ ...options, progressive: true }).toBuffer(),
  )
  const full = await progressive.toRaw()
  const reference = images.fromRaw(full.data, { width, height, format: 'rgb8' })
  const crop = { x: 3, y: 1, width: 37, height: 39 }
  expect(await baseline.crop(crop).toRaw()).toEqual(await reference.crop(crop).toRaw())
})
