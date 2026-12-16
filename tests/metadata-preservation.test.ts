import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { avifCodec } from '../src/codecs/avif.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { tiffCodec } from '../src/codecs/tiff.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { HostileSource } from './hostile-source.ts'
import { channelSwappingRgbProfile } from './icc-fixtures.ts'
import { Image } from './image-library.ts'

const addSegment = (input: Uint8Array, marker: number, payload: Uint8Array): Uint8Array => {
  const segment = new Uint8Array(payload.byteLength + 4)
  segment.set([0xff, marker, (payload.byteLength + 2) >>> 8, (payload.byteLength + 2) & 0xff])
  segment.set(payload, 4)
  const output = new Uint8Array(input.byteLength + segment.byteLength)
  output.set(input.subarray(0, 2))
  output.set(segment, 2)
  output.set(input.subarray(2), segment.byteLength + 2)
  return output
}

const taggedJpeg = (): {
  readonly data: Uint8Array
  readonly exif: Uint8Array
  readonly icc: Uint8Array
} => {
  const pixels = Uint8Array.of(
    200,
    30,
    10,
    255,
    180,
    40,
    20,
    255,
    160,
    50,
    30,
    255,
    20,
    80,
    190,
    255,
    30,
    90,
    170,
    255,
    40,
    100,
    150,
    255,
  )
  const encoded = jpeg.encode({ width: 3, height: 2, data: pixels }, 100).data
  const exif = Uint8Array.of(
    0x49,
    0x49,
    0x2a,
    0,
    8,
    0,
    0,
    0,
    1,
    0,
    0x12,
    0x01,
    3,
    0,
    1,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  )
  const exifPayload = new Uint8Array(exif.byteLength + 6)
  exifPayload.set(Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0))
  exifPayload.set(exif, 6)
  const icc = channelSwappingRgbProfile()
  const iccPayload = new Uint8Array(14 + icc.byteLength)
  iccPayload.set(Uint8Array.from('ICC_PROFILE\0', (value) => value.charCodeAt(0)))
  iccPayload.set([1, 1], 12)
  iccPayload.set(icc, 14)
  return { data: addSegment(addSegment(encoded, 0xe1, exifPayload), 0xe2, iccPayload), exif, icc }
}

const orientation = (exif: Uint8Array | undefined): number | undefined => exif?.[18]

describe('metadata preservation', () => {
  it('uses only the first JPEG EXIF directory, then falls back to XMP in either order', async () => {
    // The original APP1 says 6. Prepend a directory without a tag or with
    // explicit upright orientation, plus an XMP packet requesting a mirror.
    const { data, exif } = taggedJpeg()
    const plain = await Image.open(data)
    const xmp = Buffer.from(
      'http://ns.adobe.com/xap/1.0/\0' +
        '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
        '<rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="2"/></rdf:RDF>',
    )
    const upright = await plain.toRaw()
    const mirrored = await plain.flop().toRaw()
    expect(await (await Image.open(addSegment(data, 0xe1, xmp))).autoOrient().toRaw()).toEqual(
      await plain.rotate(90).toRaw(),
    )
    for (const explicit of [false, true]) {
      const directory = exif.slice()
      directory[18] = 1
      if (!explicit) directory[10] = 0x13 // Change the orientation tag to a different tag.
      const first = Buffer.concat([Buffer.from('Exif\0\0'), directory])
      const input = addSegment(data, 0xe1, first)
      expect(await (await Image.open(input)).autoOrient().toRaw()).toEqual(upright)
      for (const tagged of [
        addSegment(input, 0xe1, xmp),
        addSegment(addSegment(data, 0xe1, xmp), 0xe1, first),
      ]) {
        const image = await Image.open(tagged)
        expect((await image.metadata()).orientation).toBe(explicit ? 1 : 2)
        expect(await image.autoOrient().toRaw()).toEqual(explicit ? upright : mirrored)
      }
    }
  })

  it('ignores JPEG orientation in an incomplete directory or with a malformed duplicate', async () => {
    const { data, exif } = taggedJpeg()
    const plain = await (await Image.open(data)).jpeg().toBuffer()
    const duplicate = Buffer.concat([exif.subarray(0, 22), exif.subarray(10)])
    duplicate.writeUInt16LE(2, 8)
    duplicate.writeUInt16LE(9, 30)
    for (const directory of [exif.subarray(0, 22), duplicate]) {
      const segment = Buffer.concat([Buffer.from('Exif\0\0'), directory])
      const image = await Image.open(addSegment(plain, 0xe1, segment))
      expect((await image.metadata()).orientation).toBeUndefined()
    }
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'applies EXIF orientation %i once across formats',
    async (orientation) => {
      const pixels = Buffer.from([
        255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30, 40, 50, 60, 70, 80, 90,
      ])
      const source = sharp(pixels, { raw: { width: 3, height: 2, channels: 3 } }).withMetadata({
        orientation,
      })
      const png = await source.clone().png().toBuffer()
      const webp = await source.clone().webp({ lossless: true }).toBuffer()
      const avif = await (await Image.open(png)).keepExif().avif({ lossless: 'rgb' }).toBuffer()
      const { data, info } = await sharp(png)
        .autoOrient()
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const expected = { width: info.width, height: info.height, orientation: 1 }
      for (const input of [png, webp, avif]) {
        const image = await Image.open(input)
        expect(await image.metadata()).toMatchObject({ width: 3, height: 2, orientation })
        const upright = image.autoOrient()
        expect(await upright.metadata()).toMatchObject(expected)
        const output = await upright.keepExif().png().toBuffer()
        expect(await sharp(output).metadata()).toMatchObject(expected)
        expect(PNG.sync.read(output).data).toEqual(data)
      }
    },
  )

  it('prefers an explicit AVIF identity transform over a conflicting EXIF rotation', async () => {
    const file = await sharp({ create: { width: 16, height: 8, channels: 3, background: 'red' } })
      .withMetadata({ orientation: 6 })
      .avif()
      .toBuffer()
    const rotation = file.indexOf('irot')
    expect(rotation).toBeGreaterThan(0)
    file[rotation + 4] = 0
    const image = await Image.open(file)
    expect(await image.metadata()).toMatchObject({ orientation: 1 })
    expect(await image.autoOrient().metadata()).toMatchObject({ width: 16, height: 8 })
  })

  it('ignores AVIF EXIF for another item and still validates explicit preservation', async () => {
    const { data, exif } = taggedJpeg()
    const file = await (await Image.open(data)).keepExif().avif().toBuffer()
    const link = file.indexOf('cdsc')
    const directory = file.indexOf(exif)
    expect(link).toBeGreaterThan(0)
    expect(directory).toBeGreaterThan(0)
    const unrelated = Buffer.from(file)
    unrelated.writeUInt16BE(2, link + 8)
    expect((await (await Image.open(unrelated)).metadata()).orientation).toBeUndefined()
    file[directory] = 0
    const image = await Image.open(file)
    expect((await image.metadata()).orientation).toBeUndefined()
    await expect(image.keepExif().png().toBuffer()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('strips EXIF and ICC by default and preserves each only when requested', async () => {
    const input = taggedJpeg()
    const stripped = await (await Image.open(input.data)).jpeg({ quality: 100 }).toBuffer()
    const strippedMetadata = await jpegCodec.preservedMetadata?.(
      new MemorySource(stripped),
      defaultImageLimits,
    )
    expect(strippedMetadata).toEqual({})

    const kept = await (await Image.open(input.data))
      .keepExif()
      .keepIcc()
      .jpeg({ quality: 100, chromaSubsampling: '444', progressive: true })
      .toBuffer()
    const keptMetadata = await jpegCodec.preservedMetadata?.(
      new MemorySource(kept),
      defaultImageLimits,
    )
    expect(keptMetadata?.exif).toEqual(input.exif)
    expect(keptMetadata?.icc).toEqual(input.icc)
    expect(kept.some((value, index) => value === 0xff && kept[index + 1] === 0xc2)).toBe(true)
  })

  it('keeps ICC-tagged samples unconverted until the preserved profile is decoded again', async () => {
    const input = taggedJpeg()
    const directlyManaged = PNG.sync.read(await (await Image.open(input.data)).png().toBuffer())
    const preserved = await (await Image.open(input.data)).keepIcc().png().toBuffer()
    const preservedMetadata = await pngCodec.preservedMetadata?.(
      new MemorySource(preserved),
      defaultImageLimits,
    )
    expect(preservedMetadata?.icc).toEqual(input.icc)

    const managedAfterReopen = PNG.sync.read(await (await Image.open(preserved)).png().toBuffer())
    expect(managedAfterReopen.data).toEqual(directlyManaged.data)
  })

  it('only reports an AVIF color profile when the header and preservation options establish it', async () => {
    const jpeg = await Image.open(taggedJpeg().data)
    const encoded = jpeg.keepIcc().avif({ lossless: 'rgb' })
    // The JPEG header does not expose the ICC profile to the metadata planner.
    expect((await encoded.metadata()).colorSpace).toBeUndefined()
    const tagged = await Image.open(await encoded.toUint8Array())
    const preserved = tagged.keepIcc().avif({ lossless: 'rgb' })
    const expected = { colorSpace: 'icc', colorProfile: { kind: 'icc' } }
    expect(await tagged.metadata()).toMatchObject(expected)
    expect(await preserved.metadata()).toMatchObject(expected)
    const late = tagged.avif({ lossless: 'rgb' }).keepIcc()
    expect(await late.metadata()).toMatchObject(expected)
    expect(await late.toUint8Array()).toEqual(await preserved.toUint8Array())
    const reopened = await Image.open(await preserved.toUint8Array())
    expect(await reopened.metadata()).toMatchObject(expected)

    const converted = tagged.avif({ lossless: 'rgb' })
    const metadata = await converted.metadata()
    expect(metadata.colorProfile).toBeUndefined()
    expect(metadata.colorSpace).toBe('srgb')
    expect(await (await Image.open(await converted.toUint8Array())).metadata()).toMatchObject({
      colorSpace: 'srgb',
      colorProfile: { kind: 'nclx', matrixCoefficients: 0 },
    })
  })

  it('strips AVIF metadata by default and preserves EXIF and compatible RGB ICC on request', async () => {
    const input = taggedJpeg()
    const stripped = await (await Image.open(input.data)).avif().toBuffer()
    const strippedMetadata = await avifCodec.preservedMetadata?.(
      new MemorySource(stripped),
      defaultImageLimits,
    )
    expect(strippedMetadata).toEqual({})

    const output = await (await Image.open(input.data)).keepExif().keepIcc().avif().toBuffer()
    const preservedMetadata = await avifCodec.preservedMetadata?.(
      new MemorySource(output),
      defaultImageLimits,
    )
    expect(preservedMetadata?.exif).toEqual(input.exif)
    expect(preservedMetadata?.icc).toEqual(input.icc)
    expect(
      await avifCodec.preservedMetadata?.(new HostileSource(output), defaultImageLimits),
    ).toEqual(preservedMetadata)
    await expect((await Image.open(output)).metadata()).resolves.toMatchObject({
      format: 'avif',
      colorProfile: { kind: 'icc' },
    })
    await expect((await Image.open(output)).png().toBuffer()).resolves.not.toHaveLength(0)
  })

  it('keeps the AVIF alpha item associated with color when EXIF and ICC are also present', async () => {
    const make = avifCodec.createEncoder
    if (!make) throw new Error('Missing AVIF encoder')
    const { exif, icc } = taggedJpeg()
    const sink = new Uint8ArraySink()
    const encoder = await make(sink, {
      width: 2,
      height: 1,
      pixelFormat: 'rgba8',
      options: {},
      metadata: { exif, icc },
    })
    await encoder.write({
      x: 0,
      y: 0,
      width: 2,
      height: 1,
      format: 'rgba8',
      stride: 8,
      data: Uint8Array.of(13, 45, 250, 0, 13, 45, 250, 73),
    })
    await encoder.finish()
    const encoded = sink.toUint8Array()
    expect(
      await avifCodec.preservedMetadata?.(new MemorySource(encoded), defaultImageLimits),
    ).toMatchObject({ exif, icc })
    const image = await Image.open(encoded)
    expect(await image.metadata()).toMatchObject({
      hasAlpha: true,
      colorProfile: { kind: 'icc' },
    })
    const decoded = PNG.sync.read(await image.png().toBuffer())
    expect([decoded.data[3], decoded.data[7]]).toEqual([0, 73])
  })

  it('keeps pending EXIF orientation through zero and full rotations', async () => {
    const jpeg = taggedJpeg().data
    const source = (await Image.open(jpeg)).keepExif()
    for (const input of [
      jpeg,
      await source.png().toBuffer(),
      await source.webp({ lossless: true }).toBuffer(),
      await source.avif({ lossless: 'rgb' }).toBuffer(),
    ]) {
      const image = await Image.open(input)
      const original = await image.keepExif().png().toBuffer()
      for (const degrees of [0, 360, -720]) {
        const rotated = image.rotate(degrees).keepExif().png()
        expect((await rotated.metadata()).orientation).toBe(6)
        expect(await rotated.toBuffer()).toEqual(original)
      }
    }
  })

  it('normalizes retained EXIF orientation after a pixel reorientation', async () => {
    const input = taggedJpeg()
    const retained = await (await Image.open(input.data)).keepExif().png().toBuffer()
    const retainedMetadata = await pngCodec.preservedMetadata?.(
      new MemorySource(retained),
      defaultImageLimits,
    )
    expect(orientation(retainedMetadata?.exif)).toBe(6)

    const oriented = await (await Image.open(input.data)).keepExif().autoOrient().png().toBuffer()
    const orientedMetadata = await pngCodec.preservedMetadata?.(
      new MemorySource(oriented),
      defaultImageLimits,
    )
    expect(orientation(orientedMetadata?.exif)).toBe(1)
  })

  it.each([true, false])('preserves EXIF and ICC in lossless=%s WebP', async (lossless) => {
    const input = taggedJpeg()
    const output = await (await Image.open(input.data))
      .keepExif()
      .keepIcc()
      .webp(lossless ? { lossless: true } : { quality: 90 })
      .toBuffer()
    const metadata = await webpCodec.preservedMetadata?.(
      new MemorySource(output),
      defaultImageLimits,
    )
    expect(metadata?.exif).toEqual(input.exif)
    expect(metadata?.icc).toEqual(input.icc)
    await expect((await Image.open(output)).metadata()).resolves.toMatchObject({
      format: 'webp',
      width: 3,
      height: 2,
      orientation: 6,
    })
  })

  it('preserves compatible ICC in TIFF and rejects unsupported TIFF EXIF output', async () => {
    const input = taggedJpeg()
    const output = await (await Image.open(input.data)).keepIcc().tiff().toBuffer()
    const metadata = await tiffCodec.preservedMetadata?.(
      new MemorySource(output),
      defaultImageLimits,
    )
    expect(metadata?.icc).toEqual(input.icc)

    await expect((await Image.open(output)).keepExif().png().toBuffer()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
      message: 'Preserving EXIF from TIFF input is not implemented',
    })

    await expect((await Image.open(input.data)).keepExif().tiff().toBuffer()).rejects.toMatchObject(
      {
        code: 'UNSUPPORTED_OPERATION',
        message: 'Preserving EXIF into TIFF output is not implemented',
      },
    )
  })
})
