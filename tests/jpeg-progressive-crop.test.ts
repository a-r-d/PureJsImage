import { expect, it } from 'vitest'
import { createWasmJpegAccelerator } from '../src/accelerator-entries/wasm-jpeg-node.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createEvidenceSession, explainImage } from '../src/evidence.ts'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([jpegCodec])
const width = 97
const height = 79
const source = images.fromRaw(
  Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 37) ^ ((i >> 3) * 71)),
  { width, height, format: 'rgb8' },
)
const crop = { x: 33, y: 37, width: 48, height: 32 }

it('keeps the original baseline JPEG crop when a resize preserves either axis', async () => {
  const rgb = Uint8Array.from({ length: 16 * 16 * 3 }, (_, i) =>
    Math.floor(i / 3) % 16 < 4 ? 255 : 0,
  )
  const bytes = await images
    .fromRaw(rgb, { width: 16, height: 16, format: 'rgb8' })
    .jpeg({ quality: 100 })
    .toBuffer()
  const image = await images.open(bytes)
  const pixel = image.crop({ x: 1, y: 1, width: 1, height: 1 })
  const expected = await pixel.toRaw()
  expect([...expected.data]).toEqual([255, 255, 255])
  expect(await pixel.resize({ width: 1 }).toRaw()).toEqual(expected)
  expect(
    await pixel.resize({ width: 32, height: 32, withoutEnlargement: 'clamp' }).toRaw(),
  ).toEqual(expected)
  const column = image.crop({ x: 1, y: 1, width: 1, height: 8 })
  const reduced = column.resize({ width: 1, height: 1, fit: 'fill' })
  expect(await reduced.toRaw()).toEqual(expected)
  expect((await explainImage(reduced.jpeg())).scaleDenominator).toBe(1)
})

it.each(['420', '422', '444'] as const)(
  'renders just the progressive %s crop while preserving full-size samples and chroma halos',
  async (chromaSubsampling) => {
    const input = await source
      .jpeg({ quality: 91, progressive: true, chromaSubsampling, restartInterval: 3 })
      .toBuffer()
    const image = await images.open(input)
    const full = await image.toRaw()
    const reference = images.fromRaw(full.data, { width, height, format: 'rgb8' })
    for (const region of [crop, { x: 96, y: 78, width: 1, height: 1 }]) {
      expect(await image.crop(region).toRaw()).toEqual(await reference.crop(region).toRaw())
    }
    const evidence = createEvidenceSession({ mode: 'trace' })
    const job = image.crop(crop).resize({ width: 12 }).rotate(90).jpeg()
    const plan = await explainImage(job)
    expect(plan.decoderRegion).toEqual(crop)
    expect(plan.scaleDenominator).toBe(1)
    expect(plan.pushedOperations).toEqual(['crop'])
    expect(plan.fullFrameFallbackReasons).toEqual([])
    const actual = await job.toBuffer({ evidence: evidence.context })
    expect(actual).toEqual(
      await reference.crop(crop).resize({ width: 12 }).rotate(90).jpeg().toBuffer(),
    )
    expect(evidence.finalize().execution.decodedPixels).toBe(crop.width * crop.height)
  },
)

it('still validates the final progressive scan for a crop at the top left', async () => {
  const bytes = await source.jpeg({ progressive: true }).toBuffer()
  const image = await images.open(bytes.subarray(0, -32))
  await expect(image.crop({ x: 0, y: 0, width: 1, height: 1 }).toRaw()).rejects.toMatchObject({
    code: 'TRUNCATED_INPUT',
  })
})

it('keeps the full progressive reconstruction path for an explicit WASM decoder', async () => {
  const bytes = await source.jpeg({ progressive: true, chromaSubsampling: '420' }).toBuffer()
  const accelerated = createImageLibrary({
    codecs: [jpegCodec],
    accelerators: [createWasmJpegAccelerator({ minimumPixels: 1 })],
  })
  const evidence = createEvidenceSession({ mode: 'trace' })
  const job = (await accelerated.open(bytes)).crop(crop).jpeg()
  const plan = await explainImage(job)
  expect(plan.decoderRegion).toEqual({ x: 0, y: 0, width, height })
  expect(plan.pushedOperations).toEqual([])
  expect(plan.fullFrameFallbackReasons).toContain('decoder does not support region decoding')
  const actual = await job.toBuffer({ evidence: evidence.context })
  expect(actual).toEqual(await (await images.open(bytes)).crop(crop).jpeg().toBuffer())
  expect(evidence.finalize().execution.decodedPixels).toBe(width * height)
})
