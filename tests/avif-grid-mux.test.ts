import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codecs/avif.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

it('links preserved EXIF, ICC and XMP to the primary color grid alongside the alpha grid', async () => {
  const source = await readFile('benchmark/corpus/files/avif/libavif-paris-icc-exif-xmp.avif')
  if (!avifCodec.preservedMetadata || !avifCodec.createEncoder)
    throw new Error('AVIF codec missing')
  const preserve = { exif: true, icc: true, xmp: true }
  const metadata = await avifCodec.preservedMetadata(
    new MemorySource(source),
    defaultImageLimits,
    preserve,
  )
  expect(metadata.exif).toBeDefined()
  expect(metadata.icc).toBeDefined()
  expect(metadata.xmp).toBeDefined()
  const sink = new Uint8ArraySink()
  const width = 75
  const height = 31
  const encoder = await avifCodec.createEncoder(sink, {
    width,
    height,
    pixelFormat: 'rgba8',
    options: { tileSize: 64, lossless: 'rgb' },
    metadata,
  })
  const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 256)
  await encoder.write({
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    format: 'rgba8',
    data: pixels,
  })
  await encoder.finish()
  const output = sink.toUint8Array()
  const saved = await avifCodec.preservedMetadata(
    new MemorySource(output),
    defaultImageLimits,
    preserve,
  )
  expect(saved).toEqual(metadata)
  const info = await sharp(output).metadata()
  expect(info).toMatchObject({ width, height, hasAlpha: true })
  expect(info.exif).toBeDefined()
  expect(info.xmp?.equals(metadata.xmp ?? new Uint8Array())).toBe(true)
  expect(info.icc?.equals(metadata.icc ?? new Uint8Array())).toBe(true)
})

it('checks 16-bit item counts before accepting grid pixels', async () => {
  if (!avifCodec.createEncoder) throw new Error('AVIF encoder missing')
  // Each of the color and alpha grids needs a descriptor plus 32,768 cells.
  await expect(
    avifCodec.createEncoder(new Uint8ArraySink(), {
      width: 256 * 64,
      height: 128 * 64,
      pixelFormat: 'rgba8',
      options: { tileSize: 64 },
    }),
  ).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
    message: expect.stringContaining('item count'),
  })
})
