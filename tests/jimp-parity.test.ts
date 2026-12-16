import { createHash } from 'node:crypto'
import { Jimp } from 'jimp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([pngCodec])

it('keeps alpha with zero saturation and matches Jimp 2.3 gray rounding', async () => {
  const data = Uint8Array.of(0, 1, 0, 64, 255, 0, 0, 0, 0, 0, 255, 255)
  const image = images.fromRaw(data, { width: 3, height: 1, format: 'rgba8' })
  const reference = new Jimp({ width: 3, height: 1, data: Buffer.from(data) }).greyscale()
  const gray = await image.grayscale().toRaw()
  expect(gray.format).toBe('gray8')
  expect(gray.alpha).toBe('none')
  expect(gray.data).toEqual(Uint8Array.of(1, 54, 18))

  const result = await image.modulate({ saturation: 0 }).toRaw()
  expect(result.format).toBe('rgba8')
  expect(result.data).toEqual(Uint8Array.of(1, 1, 1, 64, 54, 54, 54, 0, 18, 18, 18, 255))
  expect(result.data).toEqual(new Uint8Array(reference.bitmap.data))
})

function rgbaRamp() {
  const data = new Uint8Array(256 * 4)
  for (let i = 0; i < 256; i++) {
    data[4 * i] = i
    data[4 * i + 1] = 255 - i
    data[4 * i + 2] = i ^ 0x80
    data[4 * i + 3] = (i + 1) % 256
  }
  return data
}

it('combines invert and half opacity in one RGBA lookup table', async () => {
  const data = rgbaRamp()
  const reference = new Jimp({ width: 256, height: 1, data: Buffer.from(data) })
  reference.invert().opacity(0.5)
  const table = new Uint8Array(256 * 4)
  for (let i = 0; i < 256; i++) {
    table[4 * i] = table[4 * i + 1] = table[4 * i + 2] = 255 - i
    table[4 * i + 3] = Math.floor(i / 2)
  }
  const result = await images
    .fromRaw(data, { width: 256, height: 1, format: 'rgba8' })
    .lut({ format: 'rgba8', table })
    .toRaw()
  expect(result.data).toEqual(new Uint8Array(reference.bitmap.data))
})

it.each(['1.7', '2.3'])(
  'matches Jimp %s posterize(4) for every RGB and alpha byte',
  async (version) => {
    const data = rgbaRamp()
    const quantize = version === '1.7' ? Math.floor : Math.round
    const table = new Uint8Array(256 * 4)
    for (let i = 0; i < 256; i++) {
      const level = quantize(i / 85) * 85
      table[4 * i] = table[4 * i + 1] = table[4 * i + 2] = level
      table[4 * i + 3] = i
    }
    const result = await images
      .fromRaw(data, { width: 256, height: 1, format: 'rgba8' })
      .lut({ format: 'rgba8', table })
      .toRaw()
    if (version === '1.7') {
      // Jimp 1.7.0 posterize(4) on the complete ramp above.
      expect(createHash('sha256').update(result.data).digest('hex')).toBe(
        'f9966dc47dd2da42f3d74e986a4fc94518e582968817962f8904b5b13e16871d',
      )
    } else {
      const reference = new Jimp({ width: 256, height: 1, data: Buffer.from(data) })
      expect(result.data).toEqual(new Uint8Array(reference.posterize(4).bitmap.data))
    }
  },
)

it('matches Jimp 2.3 blit on a transparent destination', async () => {
  const stamp = new Jimp({ width: 1, height: 1, color: 0xffffff80 })
  const base = new Jimp({ width: 2, height: 1 })
  const result = await images
    .fromRaw(base.bitmap.data, { width: 2, height: 1, format: 'rgba8' })
    .composite(await stamp.getBuffer('image/png'), { left: 0, top: 0 })
    .toRaw()
  expect(result.data).toEqual(Uint8Array.of(255, 255, 255, 128, 0, 0, 0, 0))
  expect(base.clone().composite(stamp, 0, 0).getPixelColor(0, 0)).toBe(0xffffff80)
  // Jimp 1.7.0 returned premultiplied 0x80808080 here.
  expect(base.blit(stamp).getPixelColor(0, 0)).toBe(0xffffff80)
})
