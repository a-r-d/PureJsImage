import sharp from 'sharp'
import { expect, it } from 'vitest'
import { Uint8ArraySink } from '../src/index.ts'
import { type PhotoMetadataOptions, readXmp, writePhotoMetadata } from '../src/photo-metadata.ts'

const xmp =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:title="Café"/></rdf:RDF></x:xmpmeta>'
const source = () =>
  sharp({ create: { width: 11, height: 7, channels: 4, background: '#11335580' } })
async function write(input: Uint8Array, options: PhotoMetadataOptions) {
  const sink = new Uint8ArraySink()
  await writePhotoMetadata(input, sink, options)
  return sink.toUint8Array()
}
it.each(['jpeg', 'png', 'webp', 'vp8l'] as const)(
  'round trips XMP and EXIF for %s without altering pixels',
  async (format) => {
    const data = await (format === 'vp8l'
      ? source().webp({ lossless: true })
      : source()[format]()
    ).toBuffer()
    const input = await sharp(data).raw().toBuffer()
    const tagged = await write(data, { xmp, exif: { orientation: 6, artist: 'PJI' } })
    expect(await readXmp(tagged)).toBe(xmp)
    const info = await sharp(tagged).metadata()
    expect(info.orientation).toBe(6)
    expect(info.exif?.includes('PJI')).toBe(true)
    expect(info.xmp?.toString()).toBe(xmp)
    const changed = await write(tagged, { exif: null })
    expect((await sharp(changed).metadata()).orientation).toBeUndefined()
    expect(await readXmp(changed)).toBe(xmp)
    const updated = await write(tagged, { xmp: xmp.replace('Café', 'Test') })
    expect((await sharp(updated).metadata()).orientation).toBe(6)
    expect(await readXmp(updated)).toContain('Test')
    const stripped = await write(updated, { xmp: null, exif: null })
    expect(await readXmp(stripped)).toBeUndefined()
    expect((await sharp(stripped).metadata()).xmp).toBeUndefined()
    for (const file of [tagged, changed, updated, stripped]) {
      expect(await sharp(file).raw().toBuffer()).toEqual(input)
    }
  },
)
it('preserves a standard XMP packet across a PNG to WebP conversion', async () => {
  const png = await source().withXmp(xmp).png().toBuffer()
  const packet = await readXmp(png)
  if (!packet) throw new Error('Missing packet')
  const webp = await write(await sharp(png).webp().toBuffer(), { xmp: packet })
  expect(await readXmp(webp)).toBe(xmp)
})
it('rejects corrupt headers, bad packets and canceled writes', async () => {
  for (const data of [await source().png().toBuffer(), await source().webp().toBuffer()]) {
    await expect(write(data.subarray(0, -1), { xmp })).rejects.toThrow()
    await expect(write(data, { xmp: '\0' })).rejects.toThrow()
    await expect(
      write(data, { xmp, signal: AbortSignal.abort(new Error('stopped')) }),
    ).rejects.toThrow(/stopped/)
  }
  const png = await source().png().toBuffer()
  png[31] = Number(png[31]) ^ 1
  await expect(readXmp(png)).rejects.toThrow(/checksum/)
})

it('rejects ambiguous JPEG input and invalid text before copying metadata', async () => {
  const jpg = await source().jpeg().toBuffer()
  await expect(readXmp(Buffer.concat([jpg, jpg]))).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  await expect(readXmp(Uint8Array.of(255, 216, 255, 217))).rejects.toThrow()
  for (const data of [jpg, await source().png().toBuffer(), await source().webp().toBuffer()]) {
    await expect(write(data, { xmp: 'bad\ud800' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
})
