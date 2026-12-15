import sharp from 'sharp'
import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createImageLibrary, Uint8ArraySink } from '../src/index.ts'
import { jpegMetadataSink, writeJpegMetadata } from '../src/jpeg-metadata.ts'

const images = createImageLibrary([jpegCodec])
const jpeg = images
  .create({ width: 18, height: 12, background: '#112233' })
  .jpeg({ progressive: true })
const xmp =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:title="blue"/></rdf:RDF></x:xmpmeta>'
const tags = {
  exif: {
    orientation: 6,
    artist: 'Jane',
    software: 'PJI',
    copyright: 'Example',
    description: 'Test photo',
  },
  dpi: 300,
  xmp,
}
it('writes EXIF, XMP and density across one-byte writes without changing JPEG pixels', async () => {
  const sink = new Uint8ArraySink()
  const input = await jpeg.toBuffer()
  const out = jpegMetadataSink(sink, tags)
  for (const b of input) await out.write(Uint8Array.of(b))
  await out.close()
  const bytes = sink.toUint8Array()
  const data = await sharp(bytes).metadata()
  expect(data.orientation).toBe(6)
  expect(data.density).toBe(300)
  expect(data.xmp?.toString()).toBe(xmp)
  expect(data.exif?.includes('Jane')).toBe(true)
  expect(data.exif?.includes('Test photo')).toBe(true)
  expect(await sharp(bytes).raw().toBuffer()).toEqual(await sharp(input).raw().toBuffer())
  const collected = new Uint8ArraySink()
  await jpeg.toSink(jpegMetadataSink(collected, tags))
  expect(collected.toUint8Array()).toEqual(bytes)
})
it('uses the source EXIF orientation after a mirror or turn when planning sink output', async () => {
  const input = new Uint8ArraySink()
  await jpeg.toSink(jpegMetadataSink(input, tags))
  const image = await images.open(input.toUint8Array())
  for (const turned of [image.flip(), image.flop(), image.rotate(180)]) {
    const oriented = turned.autoOrient()
    const sink = new Uint8ArraySink()
    const info = await oriented.jpeg().toSink(sink, { resolveWithObject: true })
    expect(info).toMatchObject({ width: 12, height: 18 })
    expect(await (await images.open(sink.toUint8Array())).metadata()).toMatchObject({
      width: info.width,
      height: info.height,
    })
    const crop = oriented.crop({ x: 0, y: 12, width: 12, height: 6 }).jpeg()
    const cropped = new Uint8ArraySink()
    await expect(crop.toSink(cropped, { resolveWithObject: true })).resolves.toMatchObject({
      width: 12,
      height: 6,
    })
    expect(Buffer.from(cropped.toUint8Array())).toEqual(await crop.toBuffer())
  }
})

it('replaces EXIF, preserves omitted XMP and removes selected metadata on request', async () => {
  const a = new Uint8ArraySink(),
    b = new Uint8ArraySink(),
    c = new Uint8ArraySink()
  await writeJpegMetadata(await jpeg.toBuffer(), a, tags)
  await writeJpegMetadata(a.toUint8Array(), b, { exif: { artist: 'Updated' }, dpi: 72 })
  const updated = await sharp(b.toUint8Array()).metadata()
  expect(updated.density).toBe(72)
  expect(updated.exif?.includes('Jane')).toBe(false)
  expect(updated.exif?.includes('Updated')).toBe(true)
  expect(updated.xmp?.toString()).toBe(xmp)
  await writeJpegMetadata(b.toUint8Array(), c, { xmp: null, exif: null })
  const stripped = await sharp(c.toUint8Array()).metadata()
  expect(stripped.exif).toBeUndefined()
  expect(stripped.xmp).toBeUndefined()
  expect(await sharp(c.toUint8Array()).raw().toBuffer()).toEqual(
    await sharp(await jpeg.toBuffer())
      .raw()
      .toBuffer(),
  )
})
it('checks limits, conflicting metadata, unsupported structures and cancellation', async () => {
  for (const options of [
    { dpi: 0 },
    { exif: { orientation: 9 } },
    { exif: { artist: 'a\0b' } },
    { xmp: 'ä'.repeat(40000) },
  ])
    expect(() => jpegMetadataSink(new Uint8ArraySink(), options)).toThrow()
  const out = new Uint8ArraySink()
  await jpeg.toSink(jpegMetadataSink(out, tags))
  const kept = (await images.open(out.toUint8Array())).keepExif().jpeg()
  await expect(kept.toSink(jpegMetadataSink(new Uint8ArraySink(), tags))).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  await expect(
    writeJpegMetadata(new Uint8Array(3), new Uint8ArraySink(), tags),
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(
    writeJpegMetadata(out.toUint8Array(), new Uint8ArraySink(), { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: 'AbortError' })
})
