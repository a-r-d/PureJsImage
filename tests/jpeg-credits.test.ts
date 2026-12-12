import ExifParser from 'exif-parser'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { jpegCodec, keepPhotoCredits, type PhotoCredit } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary, defaultImageLimits } from '../src/index.ts'
import { MemorySource } from '../src/source.ts'
import { variants } from '../src/variants.ts'

const images = createImageLibrary([jpegCodec, pngCodec])
const photo = () => sharp({ create: { width: 32, height: 16, channels: 3, background: '#fd6000' } })
const tagged = () =>
  photo()
    .withMetadata({
      orientation: 6,
      exif: {
        IFD0: { Artist: 'Alice', Copyright: 'Studio 2026', Model: 'private-camera' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '17/1 5/1 18/1' },
      },
    })
    .jpeg()
    .toBuffer()
const tags = (output: Uint8Array) => ExifParser.create(Buffer.from(output)).parse().tags

const withExif = async (exif: Buffer) => {
  const jpeg = await photo().jpeg().toBuffer()
  const header = Buffer.from('ffe10000457869660000', 'hex')
  header.writeUInt16BE(8 + exif.length, 2)
  return Buffer.concat([jpeg.subarray(0, 2), header, exif, jpeg.subarray(2)])
}

// Big-endian inline Artist with non-zero padding, two Copyright strings and a
// next-directory pointer. The rebuilt TIFF must carry none of the spare bytes.
const bigEndian = () =>
  Buffer.concat([
    Buffer.from('4d4d002a000000080002013b000200000003414a00ff829800020000000a00000026', 'hex'),
    Buffer.from('00000030', 'hex'),
    Buffer.from('John\0Alex\0'),
    Buffer.from('000000000000', 'hex'),
    Buffer.from('private-thumbnail'),
  ])

describe('JPEG photo credits', () => {
  it('keeps only the two credits after auto orientation and resize', async () => {
    const source = await tagged()
    expect(tags(source)).toMatchObject({ Model: 'private-camera', GPSLatitudeRef: 'N' })
    const image = await images.open(source)
    const output = await keepPhotoCredits(image).autoOrient().resize({ width: 8 }).jpeg().toBuffer()
    expect(tags(output)).toEqual({ Artist: 'Alice', Copyright: 'Studio 2026' })
    expect(await sharp(output).metadata()).toMatchObject({
      width: 8,
      height: 16,
      hasProfile: false,
    })
    expect(Buffer.from(output).includes('private-camera')).toBe(false)
    expect(tags(await image.jpeg().toBuffer())).toEqual({})
    expect(tags(await image.keepExif().jpeg().toBuffer())).toMatchObject({ GPSLatitudeRef: 'N' })
  })

  it('restricts keepExif in either order, snapshots fields and intersects repeated selections', async () => {
    const source = await tagged()
    const image = await images.open(source)
    const fields: PhotoCredit[] = ['artist']
    const credits = keepPhotoCredits(image.keepExif(), fields)
    fields.push('copyright')
    const output = await credits.keepExif().jpeg({ preserveCoefficients: true }).toBuffer()
    expect(tags(output)).toEqual({ Artist: 'Alice' })
    expect(await sharp(output).raw().toBuffer()).toEqual(await sharp(source).raw().toBuffer())
    const restricted = keepPhotoCredits(credits, ['copyright']).keepExif()
    const metadata = await sharp(await restricted.keepIcc().jpeg().toBuffer()).metadata()
    expect(metadata.exif).toBeUndefined()
    expect(metadata.icc).toEqual((await sharp(source).metadata()).icc)
    const thumbnail = keepPhotoCredits(image, ['copyright'])
    const outputs = await variants(thumbnail, { small: { width: 8, format: 'jpeg' } })
    expect(tags(outputs.small)).toEqual({ Copyright: 'Studio 2026' })
  })

  it('only validates the intersection of repeated selections, including for variants', async () => {
    const input = bigEndian()
    input[38] = 0xff
    const image = await images.open(await withExif(input))
    const narrowed = keepPhotoCredits(keepPhotoCredits(image).keepExif(), ['artist'])
    const reversed = keepPhotoCredits(keepPhotoCredits(image, ['artist'])).keepExif()
    const direct = await reversed.jpeg().toBuffer()
    expect(tags(direct)).toEqual({ Artist: 'AJ' })
    expect(await narrowed.jpeg().toBuffer()).toEqual(direct)
    const result = await variants(narrowed, {
      small: { width: 8, format: 'jpeg' },
      large: { width: 16, format: 'png' },
    })
    expect(tags(result.small)).toEqual({ Artist: 'AJ' })
    // PNG eXIf contains the TIFF bytes without JPEG's six-byte Exif signature.
    const tiff = (await sharp(direct).metadata()).exif?.subarray(6)
    expect((await sharp(result.large).metadata()).exif).toEqual(tiff)
  })

  it('rejects selected offsets overlapping other metadata in IFD0 or a linked directory', async () => {
    const root = bigEndian()
    root.writeUInt32BE(5, 14)
    root.writeUInt32BE(43, 18) // Artist points into the second half of a Model value.
    root.writeUInt16BE(0x110, 22)
    const linked = Buffer.concat([
      Buffer.from('4d4d002a000000080002013b00020000000800000038', 'hex'),
      Buffer.from('87690004000000010000002600000000', 'hex'),
      Buffer.from('0001a4310002000000080000003800000000', 'hex'),
      Buffer.from('private\0'),
    ])
    const thumbnail = Buffer.concat([
      Buffer.from('4d4d002a000000080001013b000200000008000000380000001a', 'hex'),
      Buffer.from('000202010004000000010000003802020004000000010000000800000000', 'hex'),
      Buffer.from('private\0'),
    ])
    for (const input of [root, linked, thumbnail]) {
      const image = await images.open(await withExif(input))
      const credits = keepPhotoCredits(image.keepExif(), ['artist'])
      await expect(credits.jpeg().toBuffer()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(
        variants(credits, { small: { width: 8, format: 'jpeg' } }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
  })

  it('rebuilds inline and out-of-line values without hidden padding or next-IFD data', async () => {
    const image = await images.open(await withExif(bigEndian()))
    const expected = Buffer.concat([
      Buffer.from(
        '45786966000049492a000800000002003b01020003000000414a0000988202000a0000002600000000000000',
        'hex',
      ),
      Buffer.from('John\0Alex\0'),
    ])
    for (const options of [{ progressive: true }, { preserveCoefficients: true }]) {
      const output = await keepPhotoCredits(image).jpeg(options).toBuffer()
      expect((await sharp(output).metadata()).exif).toEqual(expected)
      expect(Buffer.from(output).includes('private-thumbnail')).toBe(false)
    }
  })

  it('rejects invalid requests and omits EXIF when the source has no credits', async () => {
    const png = await images.open(await photo().png().toBuffer())
    expect(() => keepPhotoCredits(png)).toThrow(/JPEG source/)
    const image = await images.open(await photo().jpeg().toBuffer())
    expect(() => keepPhotoCredits(image, [])).toThrow(/Select/)
    expect(() => keepPhotoCredits(image, ['artist', 'artist'])).toThrow(/Duplicate/)
    const output = await keepPhotoCredits(image).jpeg().toBuffer()
    expect((await sharp(output).metadata()).exif).toBeUndefined()
  })

  it('rejects malformed selected values and directories without disclosing the original EXIF', async () => {
    for (const corrupt of [
      (data: Buffer) => data.writeUInt32BE(0xffffffff, 4),
      (data: Buffer) => data.writeUInt16BE(0xffff, 8),
      (data: Buffer) => data.writeUInt16BE(0x013b, 22),
      (data: Buffer) => data.writeUInt16BE(4, 12),
      (data: Buffer) => data.writeUInt32BE(0xffffffff, 26),
      (data: Buffer) => data.writeUInt32BE(0xfffffffe, 30),
      (data: Buffer) => data.writeUInt32BE(16, 30),
      (data: Buffer) => data.writeUInt32BE(8, 34),
      (data: Buffer) => data.writeUInt32BE(data.length - 1, 34),
      (data: Buffer) => data.writeUInt8(1, 20),
      (data: Buffer) => data.writeUInt8(0, 19),
    ]) {
      const input = bigEndian()
      corrupt(input)
      const pipeline = keepPhotoCredits(await images.open(await withExif(input))).jpeg()
      await expect(pipeline.toBuffer()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    const input = bigEndian()
    input.writeUInt8(0xff, 18)
    const image = await images.open(await withExif(input))
    await expect(keepPhotoCredits(image).jpeg().toBuffer()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const copyright = await keepPhotoCredits(image, ['copyright']).jpeg().toBuffer()
    expect((await sharp(copyright).metadata()).exif).toBeDefined()
  })

  it('reads only the JPEG header for EXIF without requesting the complete compressed source', async () => {
    const header = await tagged()
    const metadata = await jpegCodec.preservedMetadata?.(
      {
        size: 32_000_000,
        async read(offset, length) {
          expect(offset + length).toBeLessThan(128 * 1024)
          const result = new Uint8Array(length)
          result.set(header.subarray(offset, offset + length))
          return result
        },
      },
      defaultImageLimits,
      { exif: true, icc: false },
    )
    expect(metadata?.exif).toBeDefined()
    expect(metadata?.icc).toBeUndefined()
  })

  it('keeps metadata stable across reused read buffers and rejects truncated APP segments', async () => {
    const input = await tagged()
    const expected = await jpegCodec.preservedMetadata?.(
      new MemorySource(input),
      defaultImageLimits,
    )
    const pad = Buffer.alloc(65_537)
    pad.set([0xff, 0xef, 0xff, 0xff])
    const segmentLength = input.indexOf('Exif\0\0') - 2
    const afterExif = segmentLength + input.readUInt16BE(segmentLength)
    const split = Buffer.concat([input.subarray(0, afterExif), pad, input.subarray(afterExif)])
    const scratch = new Uint8Array(65_536)
    const actual = await jpegCodec.preservedMetadata?.(
      {
        size: split.length,
        async read(offset, length) {
          expect(length).toBeLessThanOrEqual(scratch.length)
          scratch.fill(0)
          scratch.set(split.subarray(offset, offset + length))
          return scratch.subarray(0, length)
        },
      },
      defaultImageLimits,
    )
    expect(actual).toEqual(expected)
    for (const truncated of [input.subarray(0, afterExif - 1), split.subarray(0, afterExif + 8)]) {
      await expect(
        jpegCodec.preservedMetadata?.(new MemorySource(truncated), defaultImageLimits),
      ).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
    }
  })
})
