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

it.each(['420', '422'] as const)(
  'preserves alternating colors in %s JPEG thumbnails at the native reduction boundaries',
  async (chromaSubsampling) => {
    // Same luminance. Averaging the two stripes into one chroma sample makes both purple.
    const size = { width: 64, height: 32, format: 'rgb8' } as const
    for (const stripe of [2, 4, 8]) {
      const pixels = new Uint8Array(size.width * size.height * 3)
      for (let i = 0; i < pixels.length; i += 3) {
        if (Math.floor(i / 3 / stripe) % 2) pixels[i] = 255
        else {
          pixels[i + 1] = 80
          pixels[i + 2] = 255
        }
      }
      for (const progressive of [false, true]) {
        const bytes = await images
          .fromRaw(pixels, size)
          .jpeg({ quality: 100, chromaSubsampling, progressive })
          .toBuffer()
        const image = await images.open(bytes)
        const job = image.resize({ width: size.width / stripe })
        const result = await job.toRaw()
        for (let i = 0; i < result.data.length; i += 6) {
          expect(Number(result.data[i + 2]) - Number(result.data[i])).toBeGreaterThan(64)
          expect(Number(result.data[i + 3]) - Number(result.data[i + 5])).toBeGreaterThan(64)
        }
        if (stripe === 8)
          expect((await explainImage(job.jpeg())).scaleDenominator).toBeGreaterThan(1)
      }
    }
  },
)

it('uses the subsampled axis and the pre-crop width to plan a progressive thumbnail', async () => {
  const size = { width: 128, height: 64, format: 'rgb8' } as const
  const pixels = Uint8Array.from({ length: size.width * size.height * 3 }, (_, i) => i * 37)
  const bytes = await images
    .fromRaw(pixels, size)
    .jpeg({ progressive: true, chromaSubsampling: '422' })
    .toBuffer()
  const image = await images.open(bytes)
  const accelerated = createImageLibrary({
    codecs: [jpegCodec],
    accelerators: [createWasmJpegAccelerator({ minimumPixels: 1 })],
  })
  const wasm = await accelerated.open(bytes)
  for (const fit of ['fill', 'cover'] as const) {
    // Fill uses 8x8 color samples. Cover needs 16x8 before cropping.
    const resize = { width: 8, height: 8, fit }
    const request = image.resize(resize)
    const plan = await explainImage(request.jpeg())
    expect(plan.scaleDenominator).toBe(fit === 'fill' ? 8 : 4)
    expect(await wasm.resize(resize).toRaw()).toEqual(await request.toRaw())
  }
})

it('keeps neighboring black columns out of a white JPEG crop when both axes shrink', async () => {
  const size = { width: 16, height: 16, format: 'rgb8' } as const
  const target = { width: 1, height: 1, fit: 'fill' } as const
  for (const width of [2, 3, 4, 8]) {
    const data = Uint8Array.from({ length: 16 * 16 * 3 }, (_, i) =>
      Math.floor(i / 3) % 16 < width ? 255 : 0,
    )
    const bytes = await images
      .fromRaw(data, size)
      .jpeg({ quality: 100, chromaSubsampling: '444' })
      .toBuffer()
    const photo = await images.open(bytes)
    const full = await photo.toRaw()
    const region = { x: 0, y: 0, width, height: 8 }
    const result = photo.crop(region).resize(target)
    const reference = images.fromRaw(full.data, size).crop(region).resize(target)
    expect(await result.toRaw(), String(width)).toEqual(await reference.toRaw())
    const plan = await explainImage(result.jpeg())
    expect(plan.decoderRegion).toEqual(region)
    expect(plan.scaleDenominator).toBe(width === 8 ? 8 : 1)
  }
})

it.each(['420', '422'] as const)(
  'keeps %s chroma at the original resolution across aligned crop edges',
  async (chromaSubsampling) => {
    const size = { width: 32, height: 16, format: 'rgb8' } as const
    const target = { width: 1, height: 1, fit: 'fill' } as const
    for (const width of [8, 16]) {
      // The 8-pixel edge splits a chroma block. At 16 pixels reduced
      // interpolation still pulls in too much blue from the next block.
      const data = Uint8Array.from({ length: 32 * 16 * 3 }, (_, i) =>
        i % 3 === (Math.floor(i / 3) % 32 < width ? 0 : 2) ? 255 : 0,
      )
      const encoded = await images
        .fromRaw(data, size)
        .jpeg({ quality: 100, chromaSubsampling })
        .toBuffer()
      const photo = await images.open(encoded)
      const full = images.fromRaw((await photo.toRaw()).data, size)
      const region = { x: 0, y: 0, width, height: 16 }
      const expected = await full.crop(region).resize(target).toRaw()
      expect(expected.data[0]).toBeGreaterThan(240)
      expect(await photo.crop(region).resize(target).toRaw()).toEqual(expected)
    }
  },
)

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
