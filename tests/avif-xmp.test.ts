import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifAnimationAlphaFixturePath } from '../benchmark/avif/animation-fixture.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { defaultImageLimits, type PreservedMetadata, Uint8ArraySink } from '../src/index.ts'
import { readXmp } from '../src/photo-metadata.ts'
import { HostileSource } from './hostile-source.ts'
import { Image } from './image-library.ts'

const packet =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"/></rdf:RDF></x:xmpmeta>'
const source = (xmp = packet) =>
  sharp(
    Uint8Array.from({ length: 18 }, (_, i) => i * 10),
    {
      raw: { width: 3, height: 2, channels: 3 },
    },
  ).withXmp(xmp)

it('rotates still AVIF pixels once using XMP linked to the primary image', async () => {
  const bytes = await source().avif({ lossless: true }).toBuffer()
  const image = await Image.open(bytes)
  expect(await image.metadata()).toMatchObject({ width: 3, height: 2, orientation: 6 })
  const upright = image.autoOrient()
  const pixels = await upright.toRaw()
  expect(pixels).toMatchObject({ width: 2, height: 3, format: 'rgba8' })
  expect([...pixels.data.filter((_, i) => i % 4 === 0)]).toEqual([90, 0, 120, 30, 150, 60])
  const saved = await Image.open(await upright.png().toUint8Array())
  expect((await saved.autoOrient().toRaw()).data).toEqual(pixels.data)
})

it('ignores AVIF XMP without a primary link, with another MIME type or with invalid XML', async () => {
  const bytes = await source().avif().toBuffer()
  const link = bytes.indexOf('cdsc')
  const mime = bytes.indexOf('application/rdf+xml')
  expect(link).toBeGreaterThan(0)
  expect(mime).toBeGreaterThan(0)
  const unrelated = Buffer.from(bytes)
  unrelated.writeUInt16BE(2, link + 8)
  const unlinked = Buffer.from(bytes)
  unlinked.write('free', link)
  const other = Buffer.from(bytes)
  other.write('application/abc+xml', mime)
  const malformed = await source(packet.slice(0, -1)).avif().toBuffer()
  for (const file of [unrelated, unlinked, other]) {
    expect(await readXmp(file)).toBeUndefined()
    expect((await (await Image.open(file)).metadata()).orientation).toBeUndefined()
  }
  expect((await (await Image.open(malformed)).metadata()).orientation).toBeUndefined()
})

it('prefers native AVIF rotation and explicit EXIF identity over conflicting XMP', async () => {
  for (const orientation of [1, 3]) {
    const bytes = await source().withMetadata({ orientation }).avif().toBuffer()
    expect(bytes.indexOf('irot') > 0).toBe(orientation === 3)
    expect(bytes.indexOf(packet)).toBeGreaterThan(0)
    expect((await (await Image.open(bytes)).metadata()).orientation).toBe(orientation)
  }
})

it('accepts 64 KiB of AVIF XMP but skips larger items before reading the payload', async () => {
  const limit = 65536
  const atLimit = await source(packet.padEnd(limit)).avif().toBuffer()
  expect((await (await Image.open(atLimit)).metadata()).orientation).toBe(6)
  const file = await source(packet.padEnd(limit + 1))
    .avif()
    .toBuffer()
  const start = file.indexOf(packet)
  expect(start).toBeGreaterThan(0)
  const metadata = await avifCodec.metadata(
    {
      size: file.length,
      async read(offset, length) {
        if (offset + length > start) throw new Error('Unexpected oversized XMP payload read')
        return file.subarray(offset, offset + length)
      },
    },
    defaultImageLimits,
  )
  expect(metadata.orientation).toBeUndefined()
})

const rgba = Uint8Array.of(75, 35, 20, 224, 211, 71, 170, 255)
async function encode(metadata: PreservedMetadata) {
  const sink = new Uint8ArraySink()
  if (!avifCodec.createEncoder) throw new Error('AVIF encoder missing')
  const encoder = await avifCodec.createEncoder(sink, {
    width: 2,
    height: 1,
    pixelFormat: 'rgba8',
    options: { lossless: 'rgb' },
    metadata,
  })
  await encoder.write({ x: 0, y: 0, width: 2, height: 1, format: 'rgba8', stride: 8, data: rgba })
  await encoder.finish()
  return sink.toUint8Array()
}

it('copies an explicitly requested AVIF XMP packet alongside EXIF, ICC and alpha', async () => {
  const text = packet.replace('rdf:about=""', 'rdf:about="Café"')
  const file = await source(text).withMetadata().avif().toBuffer()
  expect(await readXmp(file)).toBe(text)
  const input = new HostileSource(file)
  if (!avifCodec.preservedMetadata) throw new Error('AVIF metadata reader missing')
  const omitted = await avifCodec.preservedMetadata(input, defaultImageLimits)
  expect(omitted.xmp).toBeUndefined()
  const metadata = await avifCodec.preservedMetadata(input, defaultImageLimits, {
    exif: true,
    icc: true,
    xmp: true,
  })
  await input.read(0, 1)
  expect(metadata.xmp).toEqual(new TextEncoder().encode(text))
  expect(metadata.exif).toBeDefined()
  expect(metadata.icc).toBeDefined()
  const bytes = await encode(metadata)
  const info = await sharp(bytes).metadata()
  expect(info.xmp?.toString()).toBe(text)
  expect(info.exif).toBeDefined()
  expect(info.icc).toBeDefined()
  expect(info.hasAlpha).toBe(true)
  expect(await readXmp(bytes)).toBe(text)
  expect((await (await Image.open(bytes)).toRaw()).data).toEqual(rgba)
  const stripped = await (await Image.open(file)).keepExif().keepIcc().avif().toUint8Array()
  expect(await readXmp(stripped)).toBeUndefined()
})

it('rejects compressed XMP on explicit read while leaving AVIF orientation optional', async () => {
  const file = Buffer.from(await encode({ xmp: new TextEncoder().encode(packet) }))
  const mime = file.indexOf('mimeXMP')
  expect(mime).toBeGreaterThan(0)
  // Replace the item name with an empty one, leaving room for a content encoding.
  file.write('\0application/rdf+xml\0zip\0', mime + 4)
  expect((await (await Image.open(file)).metadata()).orientation).toBeUndefined()
  await expect(readXmp(file)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('does not apply poster XMP to an AVIF sequence', async () => {
  const animation = await readFile(avifAnimationAlphaFixturePath)
  await expect(readXmp(animation)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('reads the AVIF item locations only once per decode or preservation request', async () => {
  const file = await source().avif({ lossless: true }).toBuffer()
  const location = file.indexOf('iloc') + 4
  expect(location).toBeGreaterThan(4)
  let locationReads = 0
  const input = {
    size: file.length,
    async read(offset: number, length: number) {
      if (offset === location) locationReads++
      return file.subarray(offset, offset + length)
    },
  }
  await avifCodec.createDecoder?.(input, defaultImageLimits)
  expect(locationReads).toBe(1)
  await avifCodec.preservedMetadata?.(input, defaultImageLimits, {
    exif: false,
    icc: false,
    xmp: true,
  })
  expect(locationReads).toBe(2)
})

it('bounds AVIF packet reads and rejects empty and oversized encoder packets', async () => {
  const xmp = new TextEncoder().encode(packet.padEnd(65536))
  const bytes = await encode({ xmp })
  await expect(readXmp(bytes)).rejects.toThrow(/large/)
  const metadata = await avifCodec.preservedMetadata?.(
    new HostileSource(bytes),
    defaultImageLimits,
    {
      exif: false,
      icc: false,
      xmp: true,
    },
  )
  expect(metadata?.xmp?.byteLength).toBe(xmp.byteLength)
  for (const size of [0, 16 * 1024 * 1024 + 1]) {
    await expect(encode({ xmp: new Uint8Array(size) })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  }
})
