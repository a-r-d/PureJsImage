import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { preview } from '../examples/migrations/sharp.ts'

describe('Sharp migration guide', () => {
  it('orients a tagged photo before fitting it and strips metadata in both previews', async () => {
    const input = await sharp({
      create: { width: 900, height: 600, channels: 3, background: '#c03020' },
    })
      .composite([
        {
          input: { create: { width: 450, height: 600, channels: 3, background: '#2040c0' } },
          gravity: 'east',
        },
      ])
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    const original = sharp(input, { limitInputPixels: 24_000_000 })
      .autoOrient()
      .resize({ width: 480, height: 320, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
    expect(await original.metadata()).toMatchObject({
      width: 900,
      height: 600,
      orientation: 6,
      hasProfile: true,
    })
    const expected = await original.toBuffer({ resolveWithObject: true })
    const { data, info } = await preview(input)
    expect(Buffer.isBuffer(data)).toBe(true)
    expect(info).toEqual({ width: 213, height: 320, format: 'jpeg', size: data.byteLength })
    expect(expected.info).toMatchObject({ width: info.width, height: info.height, format: 'jpeg' })
    for (const bytes of [data, expected.data]) {
      const header = await sharp(bytes).metadata()
      expect(header).toMatchObject({ width: 213, height: 320, format: 'jpeg', hasProfile: false })
      expect(header.exif).toBeUndefined()
    }

    // Red on the left and blue on the right expose a turn in the wrong direction.
    const reference = await sharp(expected.data).raw().toBuffer()
    const actual = await sharp(data).raw().toBuffer()
    expect(actual.length).toBe(reference.length)
    let error = 0
    for (let i = 0; i < actual.length; i++) {
      error += Math.abs(actual.readUInt8(i) - reference.readUInt8(i))
    }
    expect(error / actual.length).toBeLessThan(3)
  })

  it('keeps a small input at its own size with inside while cover differs from Sharp', async () => {
    const input = await sharp({
      create: { width: 96, height: 64, channels: 3, background: '#664422' },
    })
      .jpeg()
      .toBuffer()
    const size = { width: 480, height: 320, withoutEnlargement: true }
    const small = { width: 96, height: 64 }
    const sharpInside = await sharp(input)
      .resize({ ...size, fit: 'inside' })
      .toBuffer({ resolveWithObject: true })
    expect(sharpInside.info).toMatchObject(small)
    expect((await preview(input)).info).toMatchObject(small)

    const sharpCover = await sharp(input)
      .resize({ ...size, fit: 'cover' })
      .toBuffer({ resolveWithObject: true })
    expect(sharpCover.info).toMatchObject(small)
    const source = await createImageLibrary([jpegCodec]).open(input)
    const cover = await source
      .resize({ ...size, fit: 'cover' })
      .jpeg()
      .toBuffer()
    expect(await sharp(cover).metadata()).toMatchObject({ width: 480, height: 320 })
  })

  it('rejects PNG input when only the JPEG codec is registered', async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer()
    await expect(preview(png)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })
})
