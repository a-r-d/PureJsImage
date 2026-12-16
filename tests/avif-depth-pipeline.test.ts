import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { explainImage } from '../src/explain.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { explainVariants, variants } from '../src/variants.ts'
import { Image } from './image-library.ts'

it.each([
  [10, false, '420', 0],
  [12, false, '420', 2],
  [10, 'rgb', '444', 1],
  [12, 'rgb', '444', 2],
  [10, true, '420', 0],
  [12, true, '420', 2],
] as const)(
  'keeps native PNG samples through a crop at %i bits with lossless=%s',
  async (bitDepth, lossless, chromaSubsampling, codecProfile) => {
    const width = 9,
      height = 19
    const pixels = Uint16Array.from({ length: width * height * 4 }, (_, i) => i * 911 + 35)
    const raw = Image.fromRaw(pixels, { width, height, format: 'rgba16' })
    const png = await Image.open(await raw.png().toUint8Array())
    const area = { x: 1, y: 2, width: 7, height: 17 }
    const options = { bitDepth, lossless }
    const output = png.crop(area).encode('avif', options)
    const expected = {
      width: 7,
      height: 17,
      bitDepth,
      hasAlpha: true,
      chromaSubsampling,
      codecProfile,
    }
    expect(await output.metadata()).toMatchObject(expected)
    const plan = await explainImage(output)
    expect(plan.encoderNegotiation.pixelFormat).toBe('rgba16')
    expect(plan.memoryEstimate.outputPixelBytes).toBe(7 * 17 * 8)
    const bytes = await output.toUint8Array()
    expect(bytes).toEqual(await raw.crop(area).avif(options).toUint8Array())
    expect(bytes).not.toEqual(await raw.crop(area).to8Bit().avif(options).toUint8Array())
    expect(await (await Image.open(bytes)).metadata()).toMatchObject(expected)
    expect(await sharp(bytes).metadata()).toMatchObject({ bitsPerSample: bitDepth, hasAlpha: true })
  },
)

it('keeps sub-byte sample differences across gray16 and rgb16 inputs', async () => {
  const gray = Uint16Array.of(32896, 32968)
  const rgb = Uint16Array.from({ length: 6 }, (_, i) => (i < 3 ? 32896 : 32968))
  const raw = Image.fromRaw(gray, { width: 2, height: 1, format: 'gray16' })
  const color = Image.fromRaw(rgb, { width: 2, height: 1, format: 'rgb16' })
  expect((await raw.to8Bit().toRaw()).data).toEqual(Uint8Array.of(128, 128))
  for (const bitDepth of [10, 12] as const) {
    const options = { bitDepth, lossless: 'rgb' } as const
    const bytes = await raw.avif(options).toUint8Array()
    expect(bytes).toEqual(await color.avif(options).toUint8Array())
    expect((await explainImage(raw.avif(options))).precision.outputFormat).toBe('gray16')
    const decoded = await sharp(bytes).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
    const samples = new Uint16Array(decoded.buffer, decoded.byteOffset, 6)
    // libheif aligns native samples to the high bits of each 16-bit value.
    const maximum = (1 << bitDepth) - 1
    expect(samples.map((v) => v >>> (16 - bitDepth))).toEqual(
      rgb.map((v) => Math.round((v * maximum) / 65535)),
    )
  }
})

it('keeps 8-bit output stable and separates it from high-depth resize variants', async () => {
  const data = Uint16Array.from({ length: 13 * 9 * 3 }, (_, i) => i * 937)
  const raw = Image.fromRaw(data, { width: 13, height: 9, format: 'rgb16' })
  const image = await Image.open(await raw.png().toUint8Array())
  const requests = {
    standard: { format: 'avif', width: 7, options: { bitDepth: 8 } },
    deep: { format: 'avif', width: 7, options: { bitDepth: 10, lossless: 'rgb' } },
    lossy: {
      format: 'avif',
      width: 7,
      options: { bitDepth: 10, quality: 85, chromaSubsampling: '444' },
    },
    deeper: { format: 'avif', width: 7, options: { bitDepth: 12, lossless: true } },
  } as const
  const plan = await explainVariants(image, requests)
  expect(plan[0]?.outputs.map((o) => o.resizeGroup)).toEqual([0, 1, 1, 1])
  const result = await variants(image, requests)
  const resized = image.resize({ width: 7 })
  expect(result.standard).toEqual(await resized.avif().toBuffer())
  expect(result.standard).toEqual(await resized.to8Bit().avif().toBuffer())
  expect(result.deep).toEqual(await resized.avif(requests.deep.options).toBuffer())
  expect(result.lossy).toEqual(await resized.avif(requests.lossy.options).toBuffer())
  expect(result.deeper).toEqual(await resized.avif(requests.deeper.options).toBuffer())
  expect((await explainImage(resized.avif())).precision.outputFormat).toBe('rgb8')
  expect((await explainImage(resized.avif(requests.deep.options))).precision.outputFormat).toBe(
    'rgb16',
  )
})

it('validates AVIF depth and mode before processing output rows', async () => {
  const image = Image.create({ width: 1, height: 1 })
  for (const options of [
    { bitDepth: '10' },
    { bitDepth: 16 },
    { bitDepth: 9, quality: 80 },
    { bitDepth: 11, lossless: false },
    { bitDepth: 10, lossless: true, quality: 100 },
    { bitDepth: 10, lossless: true, effort: 2 },
    { bitDepth: 12, lossless: true, alpha: 100 },
    { bitDepth: 12, lossless: 'rgb', background: '#123456' },
  ]) {
    expect(() => Reflect.apply(image.avif, image, [options])).toThrow(/AVIF/)
    await expect(
      avifCodec.createEncoder?.(new Uint8ArraySink(), {
        width: 1,
        height: 1,
        pixelFormat: 'rgb16',
        options,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
})

it('only flattens alpha over a solid AVIF background', async () => {
  const image = Image.fromRaw(Uint16Array.of(1, 1023, 65535, 0), {
    width: 1,
    height: 1,
    format: 'rgba16',
  })
  for (const bitDepth of [8, 10, 12] as const) {
    const options = { bitDepth, lossless: true } as const
    for (const background of ['#abcdef00', '#abcdef80'] as const) {
      await expect(image.avif({ ...options, background }).toBuffer()).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    const output = image.avif({ ...options, background: '#abcdefFF' })
    expect(await output.metadata()).toMatchObject({ bitDepth, hasAlpha: false })
    expect((await explainImage(output)).encoderNegotiation.alphaConversion).toBe(
      'composite-over-background',
    )
    const bytes = await output.toBuffer()
    expect(await sharp(bytes).metadata()).toMatchObject({ hasAlpha: false })
    expect(bytes).toEqual(await image.avif({ ...options, background: '#abcdef' }).toBuffer())
  }
})
