import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { defaultImageLimits } from '../src/index.ts'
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
  for (const file of [unrelated, unlinked, other, malformed]) {
    expect((await (await Image.open(file)).metadata()).orientation).toBeUndefined()
  }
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
