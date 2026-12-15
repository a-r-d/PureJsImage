import { Image as ImageScript } from 'imagescript'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createAvifEncoder } from '../src/codecs/avif-encode.ts'
import { explainImage } from '../src/explain.ts'
import { colorToAlpha, invertLightness, recomb } from '../src/filters.ts'
import { resolveLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { explainVariants, variants } from '../src/variants.ts'
import { monochromeYcgco, subsampled, ycgco } from './avif-ycgco-fixtures.ts'
import { Image } from './image-library.ts'

it('converts full-range YCgCo and rejects unverified subsampled color', async () => {
  const expected = await sharp(ycgco).ensureAlpha().raw().toBuffer()
  const image = await Image.open(ycgco)
  expect((await image.toRaw()).data).toEqual(new Uint8Array(expected))
  const region = await image.crop({ x: 1, y: 2, width: 2, height: 1 }).toRaw()
  expect(region.data).toEqual(new Uint8Array(expected.subarray(36, 44)))
  await expect((await Image.open(subsampled)).toRaw()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
})

it('rejects a monochrome AVIF marked as YCgCo before returning pixels', async () => {
  const image = await Image.open(monochromeYcgco)
  await expect(image.toRaw()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it.each([
  ['rgb', '444', 1],
  [true, '420', 0],
  [false, '420', 0],
] as const)(
  'plans the encoded AVIF profile after rotation and filtering with lossless=%s',
  async (lossless, chromaSubsampling, codecProfile) => {
    const data = Uint8Array.from({ length: 11 * 19 * 3 }, (_, i) => (i * 197 + 107) & 255)
    const edited = Image.fromRaw(data, { width: 11, height: 19, format: 'rgb8' })
      .rotate(31)
      .filter(colorToAlpha())
      .filter(invertLightness())
    const output = edited.avif({ lossless })
    const pixels = await edited.toRaw()
    const expected = {
      width: pixels.width,
      height: pixels.height,
      hasAlpha: true,
      chromaSubsampling,
      codecProfile,
    }
    expect(await output.metadata()).toMatchObject(expected)
    const reopened = await Image.open(await output.toUint8Array())
    expect(await reopened.metadata()).toMatchObject(expected)
    if (lossless === 'rgb') expect((await reopened.toRaw()).data).toEqual(pixels.data)
  },
)

it('plans AVIF subsampling from the decoded grayscale pixels and any padding', async () => {
  const gray = Image.fromRaw(Uint8Array.of(23, 45, 67, 12), {
    width: 2,
    height: 2,
    format: 'gray8',
  })
  const png = await Image.open(await gray.png().toUint8Array())
  const jpeg = await Image.open(await gray.jpeg().toUint8Array())
  const padded = png.resize({ width: 4, height: 5, fit: 'contain', background: '#112233' })
  const transparent = gray.resize({ width: 4, height: 5, fit: 'contain' })
  expect(await padded.metadata()).toMatchObject({ colorSpace: 'rgb', channels: 3 })
  expect(await transparent.metadata()).toMatchObject({ colorSpace: 'rgb', channels: 4 })
  for (const [source, chromaSubsampling, hasAlpha] of [
    [png, '400', false],
    [jpeg, '420', false],
    [padded, '420', false],
    [transparent, '420', true],
  ] as const) {
    const output = source.avif()
    const expected = { chromaSubsampling, hasAlpha, codecProfile: 0 }
    expect(await output.metadata()).toMatchObject(expected)
    const reopened = await Image.open(await output.toUint8Array())
    expect(await reopened.metadata()).toMatchObject(expected)
  }
})

it('plans grayscale AVIF output according to the selected encoding mode', async () => {
  const gray = Image.fromRaw(Uint8Array.of(40, 20, 90, 180, 10, 75), {
    width: 2,
    height: 1,
    format: 'rgb8',
  }).grayscale()
  for (const [output, chromaSubsampling, codecProfile] of [
    [gray.avif(), '400', 0],
    [gray.avif({ lossless: true }), '420', 0],
    [gray.avif({ lossless: 'rgb' }), '444', 1],
  ] as const) {
    const expected = { chromaSubsampling, codecProfile, hasAlpha: false, colorSpace: 'srgb' }
    expect(await output.metadata()).toMatchObject({
      ...expected,
      channels: chromaSubsampling === '400' ? 1 : 3,
    })
    const reopened = await Image.open(await output.toUint8Array())
    expect(await reopened.metadata()).toMatchObject(expected)
  }
})

it('applies the final AVIF encoder after every transform and drops input-only fields', async () => {
  const raw = Image.fromRaw(Uint8Array.of(20, 40, 60, 80), { width: 2, height: 2, format: 'gray8' })
  const gray = await Image.open(await raw.pgm().toUint8Array())
  expect(await gray.metadata()).toMatchObject({ lossless: true, variant: 'P5' })
  const padded = gray.avif().resize({ width: 3, height: 4, fit: 'contain', background: '#112233' })
  for (const [output, channels, chromaSubsampling] of [
    [padded, 3, '420'],
    [gray.avif({ lossless: 'rgb' }).avif(), 1, '400'],
    [padded.grayscale(), 1, '400'],
  ] as const) {
    const planned = await output.metadata()
    expect(planned).toMatchObject({ channels, chromaSubsampling, colorSpace: 'srgb' })
    expect(planned.lossless).toBeUndefined()
    expect(planned.variant).toBeUndefined()
    expect(planned.components).toBeUndefined()
    const reopened = await Image.open(await output.toUint8Array())
    expect((await reopened.metadata()).chromaSubsampling).toBe(chromaSubsampling)
  }
})

it('plans alpha written by filters on an opaque AVIF and only flattens with a background', async () => {
  const raw = Image.fromRaw(Uint8Array.of(40, 80, 120), { width: 1, height: 1, format: 'rgb8' })
  const opaque = await Image.open(await raw.avif({ lossless: 'rgb' }).toUint8Array())
  expect((await opaque.metadata()).hasAlpha).toBe(false)
  const fade = recomb([
    [1, 0, 0, 0, 0],
    [0, 1, 0, 0, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 0, 0.5, 0],
  ])
  for (const filter of [colorToAlpha(), fade]) {
    const edited = opaque.filter(filter)
    const output = edited.avif({ lossless: 'rgb' })
    expect(await output.metadata()).toMatchObject({ hasAlpha: true, channels: 4 })
    expect((await explainImage(output)).encoderNegotiation.alphaConversion).toBe('none')
    const reopened = await Image.open(await output.toUint8Array())
    expect((await reopened.metadata()).hasAlpha).toBe(true)
    expect((await reopened.toRaw()).data).toEqual((await edited.toRaw()).data)
    const flat = edited.avif({ background: '#ffffff' })
    expect(await flat.metadata()).toMatchObject({ hasAlpha: false, channels: 3 })
    expect((await explainImage(flat)).encoderNegotiation.alphaConversion).toBe(
      'composite-over-background',
    )
  }
})

it('rejects incompatible RGB options before publishing an earlier variant', async () => {
  const input = Image.create({ width: 1, height: 1 })
  const sink = new Uint8ArraySink()
  const requests = {
    first: { width: 1, format: 'avif', sink },
    second: { width: 1, format: 'avif', options: { lossless: 'rgb', quality: 90 } },
  } as const
  const limits = { maxBatchBytes: 1 }
  await expect(explainVariants(input, requests, limits)).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
  await expect(variants(input, requests, limits)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(sink.toUint8Array()).toHaveLength(0)
})

it.each([
  [1, 1],
  [7, 5],
  [16, 16],
  [65, 67],
  [137, 192],
  [47, 265],
])('preserves exact RGB and hidden colors at %ix%i', async (width, height) => {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const red = ((x + y) & 1) * 255
      data[i] = red
      data[i + 1] = width === 16 ? 0 : (x * 135 + y * 71) & 255
      data[i + 2] = 255 - red
      data[i + 3] = y < 64 ? 255 : (x * 33 + y * 4) & 255
    }
  }
  const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
  const bytes = await image.avif({ lossless: 'rgb' }).toUint8Array()
  const inspection = await inspectAvifBitstreams(new MemorySource(bytes))
  expect(inspection.nclx).toMatchObject({ fullRange: true, matrixCoefficients: 0 })
  expect((await sharp(bytes).ensureAlpha().raw().toBuffer()).equals(data)).toBe(true)
  expect((await (await Image.open(bytes)).toRaw()).data).toEqual(data)
  if (width === 16) {
    const decoded = await ImageScript.decode(bytes)
    expect(new Uint8Array(decoded.bitmap)).toEqual(data)
  }
})

it('handles strided input, late transparency and the padded alpha limit', async () => {
  const width = 5,
    height = 141,
    stride = 24
  const input = new Uint8Array(height * stride).fill(255)
  input[133 * stride + 3] = 0
  input[140 * stride + 7] = 99
  const paddedPixels = 8 * 144
  async function encode(maxDecodedBytes: number) {
    const sink = new Uint8ArraySink()
    const encoder = await createAvifEncoder(sink, {
      width,
      height,
      pixelFormat: 'rgba8',
      options: { lossless: 'rgb' },
      limits: resolveLimits({ maxDecodedBytes }),
    })
    for (let y = 0; y < height; y += 17) {
      await encoder.write({
        x: 0,
        y,
        width,
        height: Math.min(17, height - y),
        stride,
        format: 'rgba8',
        data: input.subarray(y * stride),
      })
    }
    await encoder.finish()
    return sink.toUint8Array()
  }
  const image = Image.fromRaw(input, { width, height, stride, format: 'rgba8' })
  const bytes = await encode(paddedPixels * 4)
  expect(bytes).toEqual(new Uint8Array(await image.avif({ lossless: 'rgb' }).toUint8Array()))
  expect(
    (await sharp(bytes).ensureAlpha().raw().toBuffer()).equals(
      new Uint8Array((await image.toRaw()).data),
    ),
  ).toBe(true)
  await expect(encode(paddedPixels * 4 - 1)).rejects.toThrow(/alpha encoder working set/)
  await expect(encode(paddedPixels * 3 - 1)).rejects.toThrow(/encoder working set/)
})

it('encodes RGB and grayscale, and rejects lossy or flattening options in RGB mode', async () => {
  for (const format of ['gray8', 'rgb8'] as const) {
    const data = Uint8Array.of(19, 85, 252)
    const image = Image.fromRaw(data, { width: format === 'rgb8' ? 1 : 3, height: 1, format })
    const output = image.encode('avif', { lossless: 'rgb' })
    const bytes = await output.toUint8Array()
    const profile = { chromaSubsampling: '444', codecProfile: 1, hasAlpha: false }
    expect(await output.metadata()).toMatchObject(profile)
    expect(await (await Image.open(bytes)).metadata()).toMatchObject(profile)
    const pixels = await sharp(bytes).removeAlpha().raw().toBuffer()
    expect([...pixels]).toEqual(
      format === 'rgb8' ? [19, 85, 252] : [19, 19, 19, 85, 85, 85, 252, 252, 252],
    )
    for (const option of [
      { quality: 100 },
      { alpha: 80 },
      { effort: 1 },
      { background: '#ffffff' },
    ] as const) {
      const options = { lossless: 'rgb', ...option } as const
      expect(() => image.avif(options)).toThrow(/Pixel-lossless/)
      await expect(
        createAvifEncoder(new Uint8ArraySink(), {
          width: 1,
          height: 1,
          pixelFormat: format,
          options,
        }),
      ).rejects.toThrow(/Pixel-lossless/)
    }
  }
})
