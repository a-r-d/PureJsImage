import { crc32, deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { createImageLibrary, Uint8ArraySink } from '../src/index.ts'
import { writePhotoMetadata } from '../src/photo-metadata.ts'

const images = createImageLibrary([pngCodec, webpCodec])
const xmp =
  '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"/></rdf:RDF>'
const pixels = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0])
const source = () => sharp(pixels, { raw: { width: 2, height: 2, channels: 3 } })

function textChunk(packet: string, compressed = false) {
  const header = Buffer.from('iTXtXML:com.adobe.xmp\0\0\0\0\0')
  if (compressed) header[header.length - 4] = 1
  const body = Buffer.concat([header, compressed ? deflateSync(packet) : Buffer.from(packet)])
  const chunk = Buffer.alloc(body.length + 8)
  chunk.writeUInt32BE(body.length - 4)
  body.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(body), chunk.length - 4)
  return chunk
}

async function tagged(format: 'png' | 'webp', packet: string) {
  if (format === 'webp') return source().withXmp(packet).webp({ lossless: true }).toBuffer()
  const png = await source().png().toBuffer()
  return Buffer.concat([png.subarray(0, 33), textChunk(packet), png.subarray(33)])
}

it.each(['png', 'webp'] as const)(
  'applies %s XMP orientation only in the absence of EXIF orientation',
  async (format) => {
    const bytes = await tagged(format, xmp)
    const image = await images.open(bytes)
    expect((await image.metadata()).orientation).toBe(6)
    const raw = await image.toRaw({ format: 'rgba8' })
    expect(Buffer.from(raw.data)).toEqual(await source().ensureAlpha().raw().toBuffer())
    const rotated = await image.autoOrient().toRaw({ format: 'rgba8' })
    expect(Buffer.from(rotated.data)).toEqual(
      await source().rotate(90).ensureAlpha().raw().toBuffer(),
    )

    const sink = new Uint8ArraySink()
    await writePhotoMetadata(bytes, sink, { exif: { orientation: 1 } })
    const upright = await images.open(sink.toUint8Array())
    expect((await upright.metadata()).orientation).toBe(1)
    expect((await upright.autoOrient().toRaw({ format: 'rgba8' })).data).toEqual(raw.data)
  },
)

it.each(['png', 'webp'] as const)('bounds %s XMP orientation reads at 64 KiB', async (format) => {
  for (const size of [65536, 65537]) {
    const image = await images.open(await tagged(format, xmp.padEnd(size)))
    expect((await image.metadata()).orientation).toBe(size === 65536 ? 6 : undefined)
  }
})

it('ignores compressed or duplicate PNG orientation packets', async () => {
  const png = await source().png().toBuffer()
  for (const chunks of [
    [textChunk(xmp, true)],
    [textChunk(xmp), textChunk(xmp)],
    [textChunk(xmp, true), textChunk(xmp)],
  ]) {
    const image = await images.open(
      Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)]),
    )
    expect((await image.metadata()).orientation).toBeUndefined()
  }
})

it('ignores duplicate WebP XMP packets and packets missing the VP8X flag', async () => {
  const bytes = await tagged('webp', xmp)
  const start = bytes.indexOf('XMP ')
  expect(start).toBeGreaterThan(0)
  const size = bytes.readUInt32LE(start + 4)
  const duplicate = Buffer.concat([bytes, bytes.subarray(start, start + 8 + size + (size & 1))])
  duplicate.writeUInt32LE(duplicate.length - 8, 4)
  expect((await (await images.open(duplicate)).metadata()).orientation).toBeUndefined()
  bytes[20] = bytes.readUInt8(20) & ~4
  expect((await (await images.open(bytes)).metadata()).orientation).toBeUndefined()
})
