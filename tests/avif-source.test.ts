import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import {
  avifAnimationAlphaFixture,
  avifAnimationAlphaFixturePath,
} from '../benchmark/avif/animation-fixture.ts'
import {
  avifCodec,
  createAvifGainMapDecoderComponents,
  inspectAvifBitstreams,
} from '../src/codecs/avif.ts'
import { createImageLibrary, defaultImageLimits, MemorySource } from '../src/index.ts'
import { HostileSource } from './hostile-source.ts'

it('retains AVIF color across the alpha read when the color item exceeds the read cache', async () => {
  const images = createImageLibrary([avifCodec])
  let seed = 1
  const pixels = Uint8Array.from({ length: 256 * 256 * 4 }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed >>> 24
  })
  const bytes = await images
    .fromRaw(pixels, { width: 256, height: 256, format: 'rgba8' })
    .avif({ lossless: 'rgb' })
    .toUint8Array()
  const inspection = await inspectAvifBitstreams(new MemorySource(bytes))
  expect(inspection.codedImages[0]?.payloadBytes).toBeGreaterThan(256 * 1024)
  const output = await (await images.open(new HostileSource(bytes))).toRaw()
  expect(Buffer.from(output.data).equals(pixels)).toBe(true)
})

it('checks the combined AVIF payload budget before reading the alpha item', async () => {
  const images = createImageLibrary([avifCodec])
  const bytes = await images
    .fromRaw(Uint8Array.of(1, 2, 3, 4), { width: 1, height: 1, format: 'rgba8' })
    .avif({ lossless: 'rgb' })
    .toUint8Array()
  // Extend the final mdat to EOF and describe a 64 MiB alpha extent without allocating it.
  const file = Buffer.from(bytes)
  file.writeUInt32BE(0, file.indexOf('mdat') - 4)
  const alpha = file.indexOf('iloc') + 12 + 14 // second version-0 item
  expect(file.readUInt16BE(alpha)).toBe(3)
  const offset = file.readUInt32BE(alpha + 6)
  const size = 64 * 1024 * 1024
  file.writeUInt32BE(size, alpha + 10)
  await expect(
    inspectAvifBitstreams({
      size: offset + size,
      async read(start, length) {
        if (start + length > file.length) throw new Error('Unexpected alpha payload read')
        return file.subarray(start, start + length)
      },
    }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('decodes animated AVIF color and alpha from a source that recycles each read', async () => {
  const source = new HostileSource(await readFile(avifAnimationAlphaFixturePath))
  if (!avifCodec.createDecoder) throw new Error('AVIF decoder unavailable')
  const decoder = await avifCodec.createDecoder(source, defaultImageLimits, { frame: 0 })
  await source.read(0, 1)
  const hash = createHash('sha256')
  for await (const block of decoder.decode())
    hash.update(block.data.subarray(0, block.height * block.stride))
  expect(hash.digest('hex')).toBe(avifAnimationAlphaFixture.decodedRgbaSha256)
})

it('preserves both AVIF items when extracting a gain map from borrowed buffers', async () => {
  const file = await readFile('benchmark/corpus/files/avif/libavif-seine-hdr-gainmap-srgb.avif')
  const expected = await createAvifGainMapDecoderComponents(
    new MemorySource(file),
    defaultImageLimits,
  )
  const actual = await createAvifGainMapDecoderComponents(
    new HostileSource(file),
    defaultImageLimits,
  )
  expect(actual.baseItem?.byteLength).toBeGreaterThan(0)
  expect(actual.gainMapItem?.byteLength).toBeGreaterThan(0)
  expect(actual.baseItem).toEqual(expected.baseItem)
  expect(actual.gainMapItem).toEqual(expected.gainMapItem)
})
