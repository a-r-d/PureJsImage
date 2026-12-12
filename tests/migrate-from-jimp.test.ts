import { Jimp } from 'jimp'
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avatar } from '../examples/migrations/jimp.ts'

async function jimpAvatar(input: Buffer) {
  const photo = await Jimp.read(input)
  photo.background = 0xffffffff
  photo.cover({ w: 128, h: 128 })
  return photo.getBuffer('image/jpeg', { quality: 82 })
}

// Only the left half of the centered square is opaque.
function stripedPng() {
  const image = new Jimp({ width: 320, height: 160 })
  image.blit({ src: new Jimp({ width: 80, height: 160, color: 0x184878ff }), x: 80, y: 0 })
  return image.getBuffer('image/png')
}

it.each(['png', 'oriented jpeg'])('matches the Jimp avatar crop for %s', async (format) => {
  const png = await stripedPng()
  const input =
    format === 'png'
      ? png
      : await sharp(png)
          .flatten({ background: '#ffffff' })
          .withMetadata({ orientation: 6 })
          .jpeg()
          .toBuffer()
  const migrated = await avatar(input)
  expect(Buffer.isBuffer(migrated)).toBe(true)
  for (const output of [await jimpAvatar(input), migrated]) {
    const image = await sharp(output).metadata()
    expect(image).toMatchObject({ format: 'jpeg', width: 128, height: 128 })
    expect(image.orientation).toBeUndefined()
    const pixels = await sharp(output).raw().toBuffer()
    for (const position of [16, 48, 80, 112]) {
      // The left stripe moves to the top after a clockwise EXIF turn.
      const x = format === 'png' ? position : 64
      const y = format === 'png' ? 64 : position
      const offset = (y * 128 + x) * 3
      const target = position < 64 ? [24, 72, 120] : [255, 255, 255]
      for (const [channel, value] of target.entries()) {
        expect(Math.abs(pixels.readUInt8(offset + channel) - value)).toBeLessThanOrEqual(5)
      }
    }
  }
})

it('keeps RGBA bytes and alpha when turning a Jimp bitmap left', async () => {
  const bytes = Buffer.from([99, 255, 0, 0, 128, 0, 255, 0, 255, 99])
  const image = new Jimp({ data: bytes.subarray(1, 9), width: 2, height: 1 })
  const { data, width, height } = image.bitmap
  const images = createImageLibrary([pngCodec])
  const png = await images
    .fromRaw(data, { width, height, format: 'rgba8', ownership: 'borrow' })
    .rotate(-90)
    .png()
    .toBuffer()
  const expected = image.rotate(90)
  const actual = await Jimp.read(Buffer.from(png))
  expect(actual.bitmap).toEqual(expected.bitmap)
  expect(actual.bitmap.data).toEqual(Buffer.from([0, 255, 0, 255, 255, 0, 0, 128]))
})

it('enlarges small inputs and rejects a format outside the two registered codecs', async () => {
  const icon = new Jimp({ width: 32, height: 16, color: 0x184878ff })
  const png = await icon.getBuffer('image/png')
  for (const jpeg of [await jimpAvatar(png), await avatar(png)]) {
    expect(await sharp(jpeg).metadata()).toMatchObject({ width: 128, height: 128 })
  }
  await expect(avatar(await icon.getBuffer('image/gif'))).rejects.toMatchObject({
    code: 'UNSUPPORTED_FORMAT',
  })
})

it('rejects uploads above the recipe byte limit before decoding', async () => {
  await expect(avatar(Buffer.alloc(12_000_001))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})
