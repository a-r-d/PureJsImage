import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import { createImageLibrary, type ImageCodec, type ImageSink } from '../src/index.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { explainVariants, variants } from '../src/variants.ts'

const fixture = (width = 128, height = 96, channels: 3 | 4 = 3) => {
  const data = Buffer.alloc(width * height * channels)
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 7) * 17 + (i >> 3)) & 255
  return sharp(data, { raw: { width, height, channels } })
}
const images = createImageLibrary([jpegCodec, webpCodec, pngCodec])
const responsive = {
  tiny: { format: 'jpeg', width: 14, options: { quality: 65 } },
  thumb: { format: 'webp', width: 14, options: { quality: 79 } },
  medium: { format: 'png', width: 29 },
  large: { format: 'jpeg', width: 60 },
  full: { format: 'jpeg', width: 117, options: { progressive: true } },
} as const

describe('variants', () => {
  it.each([false, true])('shares all four JPEG scales with progressive=%s', async (progressive) => {
    const input = await fixture(256, 192)
      .jpeg({ progressive, chromaSubsampling: '4:2:0' })
      .toBuffer()
    const createDecoder = vi.fn(jpegCodec.createDecoder)
    const library = createImageLibrary([{ ...jpegCodec, createDecoder }, webpCodec, pngCodec])
    const image = await library.open(input)
    const plan = await explainVariants(image, responsive)
    expect(plan).toHaveLength(1)
    expect(plan[0]?.outputs.map((o) => [o.scaleDenominator, o.resizeGroup])).toEqual([
      [8, 0],
      [8, 0],
      [4, 1],
      [2, 2],
      [1, 3],
    ])
    createDecoder.mockClear()
    const result = await variants(image, responsive)
    expect(createDecoder).toHaveBeenCalledTimes(1)
    expect(result.tiny).toEqual(await image.resize({ width: 14 }).jpeg({ quality: 65 }).toBuffer())
    expect(result.thumb).toEqual(await image.resize({ width: 14 }).webp({ quality: 79 }).toBuffer())
    expect(result.medium).toEqual(await image.resize({ width: 29 }).png().toBuffer())
    expect(result.large).toEqual(await image.resize({ width: 60 }).jpeg().toBuffer())
    expect(result.full).toEqual(
      await image.resize({ width: 117 }).jpeg({ progressive: true }).toBuffer(),
    )
  })

  it('keeps EXIF and ICC, normalizes orientation and handles noncommuting resizes', async () => {
    const input = await fixture(129, 97).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    const image = (await images.open(input)).keepExif().keepIcc().autoOrient()
    const cover = { width: 41, height: 27, fit: 'cover' } as const
    const output = await variants(image, {
      a: { width: 64, format: 'jpeg' },
      b: { width: 64, format: 'webp' },
      c: { ...cover, format: 'jpeg' },
    })
    expect(output.a).toEqual(await image.resize({ width: 64 }).jpeg().toBuffer())
    expect(output.b).toEqual(await image.resize({ width: 64 }).webp().toBuffer())
    expect(output.c).toEqual(await image.resize(cover).jpeg().toBuffer())
    expect(await sharp(output.a).metadata()).toMatchObject({
      orientation: 1,
      hasProfile: true,
      width: 64,
    })
  })

  it('separates kernels and writes a transparent PNG to a named sink', async () => {
    const image = await images.open(await fixture(85, 73, 4).png().toBuffer())
    const sink = new Uint8ArraySink()
    const spec = {
      a: { width: 19, kernel: 'nearest', format: 'png', sink },
      b: { width: 19, kernel: 'bilinear', format: 'png' },
      c: { height: 27, format: 'webp', options: { lossless: true } },
    } as const
    const result = await variants(image, spec)
    expect(result.a).toBeUndefined()
    expect(Buffer.from(sink.toUint8Array())).toEqual(
      await image.resize({ width: 19, kernel: 'nearest' }).png().toBuffer(),
    )
    expect(result.b).toEqual(await image.resize({ width: 19, kernel: 'bilinear' }).png().toBuffer())
    expect(result.c).toEqual(await image.resize({ height: 27 }).webp({ lossless: true }).toBuffer())
  })

  it('splits passes under a batch limit and handles reserved property names', async () => {
    const image = await images.open(await fixture().jpeg().toBuffer())
    const requests = {
      ['__proto__']: { format: 'jpeg', width: 16 },
      constructor: { format: 'jpeg', width: 17 },
    } as const
    const options = { maxBatchBytes: 1000 }
    expect((await explainVariants(image, requests, options)).map((p) => p.reason)).toEqual([
      'initial',
      'batch-limit',
    ])
    const result = await variants(image, requests, options)
    expect(Reflect.get(result, '__proto__')).toEqual(
      await image.resize({ width: 16 }).jpeg().toBuffer(),
    )
    expect(result.constructor).toEqual(await image.resize({ width: 17 }).jpeg().toBuffer())
  })

  it.each([
    [{ colors: 257 }, 'INVALID_INPUT'],
    [{ colors: 64, maxWorkingBytes: 1024 }, 'LIMIT_EXCEEDED'],
  ] as const)(
    'checks a later PNG pass before publishing earlier variants with %o',
    async (quantize, code) => {
      const image = await images.open(await fixture().jpeg().toBuffer())
      const sink = new Uint8ArraySink()
      const requests = {
        first: { width: 16, format: 'jpeg', sink },
        second: { width: 32, format: 'png', options: { quantize } },
      } as const
      const options = { maxBatchBytes: 1024 }
      await expect(variants(image, requests, options)).rejects.toMatchObject({ code })
      expect(sink.toUint8Array().length).toBe(0)
      await expect(explainVariants(image, requests, options)).rejects.toMatchObject({ code })
    },
  )

  it('checks the progressive JPEG option before publishing an earlier pass', async () => {
    const image = await images.open(await fixture().jpeg().toBuffer())
    const sink = new Uint8ArraySink()
    const options = { quality: 80 }
    Reflect.set(options, 'progressive', 'yes')
    const requests = {
      first: { width: 16, format: 'jpeg', sink },
      second: { width: 32, format: 'jpeg', options },
    } as const
    const split = { maxBatchBytes: 1 }
    const error = { code: 'INVALID_INPUT' }
    await expect(variants(image, requests, split)).rejects.toMatchObject(error)
    expect(sink.toUint8Array().length).toBe(0)
    await expect(explainVariants(image, requests, split)).rejects.toMatchObject(error)
  })

  it('validates the entire request before opening sinks', async () => {
    const image = await images.open(await fixture().jpeg().toBuffer())
    const sink = new Uint8ArraySink()
    const write = vi.spyOn(sink, 'write')
    const a = { width: 10, format: 'jpeg', sink } as const
    for (const invalid of [
      variants(image, {}),
      variants(image, { a, b: a }),
      variants(image, { a, b: { width: 0, format: 'png' } }),
      variants(image, { a, b: { width: 15, format: 'webp', options: { quality: 200 } } }),
      variants(image, { a }, { maxBatchBytes: 0 }),
    ])
      await expect(invalid).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(variants(image.jpeg(), { a })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    expect(write).not.toHaveBeenCalled()
  })
})

// Use a pull counter and an encoder that writes every block to make backpressure observable.
const streaming = async () => {
  let pulls = 0
  let releases = 0
  const bytes = await fixture().jpeg().toBuffer()
  const codec: ImageCodec = {
    ...jpegCodec,
    async createDecoder() {
      return {
        width: 128,
        height: 96,
        pixelFormat: 'rgb8',
        capabilities: {
          sequential: true,
          regionDecode: false,
          scaledDecode: false,
          progressive: false,
        },
        async *decode() {
          for (let y = 0; y < 96; y++) {
            pulls++
            yield {
              x: 0,
              y,
              width: 128,
              height: 1,
              stride: 384,
              format: 'rgb8',
              data: new Uint8Array(384),
              release() {
                releases++
              },
            }
          }
        },
      }
    },
    async createEncoder(sink) {
      return { write: (block) => sink.write(block.data), async finish() {} }
    },
  }
  const image = await createImageLibrary([codec]).open(bytes)
  return { image, counts: () => ({ pulls, releases }) }
}
const destination = (write: ImageSink['write']) => ({
  write,
  close: vi.fn(async () => {}),
  abort: vi.fn(async (_reason: unknown) => {}),
})

it('blocks the decoder behind a slow sink and releases each borrowed block once', async () => {
  const { image, counts } = await streaming()
  const entered = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const sink = destination(async () => {
    entered.resolve()
    await unblock.promise
  })
  const work = variants(image, {
    a: { format: 'jpeg', width: 128, sink },
    b: { format: 'jpeg', width: 64 },
  })
  await entered.promise
  const stalled = counts()
  expect(stalled.pulls).toBeLessThan(96)
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(counts()).toEqual(stalled)
  unblock.resolve()
  await work
  expect(counts()).toEqual({ pulls: 96, releases: 96 })
  expect(sink.close).toHaveBeenCalledOnce()
})

it.each(['abort', 'failure'])('stops and cleans up every active sink on %s', async (mode) => {
  const { image, counts } = await streaming()
  const error = new Error('stop')
  const controller = new AbortController()
  const first = destination(async () => {})
  const second = destination(async () => {
    if (mode === 'abort') controller.abort(error)
    else throw error
  })
  first.abort.mockRejectedValue(new Error('cleanup'))
  await expect(
    variants(
      image,
      {
        a: { width: 128, format: 'jpeg', sink: first },
        b: { width: 128, format: 'jpeg', sink: second },
        c: { width: 64, format: 'jpeg' },
      },
      { signal: controller.signal },
    ),
  ).rejects.toBe(error)
  expect(counts().pulls).toBeLessThan(96)
  expect(counts().releases).toBe(counts().pulls)
  for (const sink of [first, second]) {
    expect(sink.abort).toHaveBeenCalledExactlyOnceWith(error)
    expect(sink.close).not.toHaveBeenCalled()
  }
})

it('leaves earlier and later destinations alone if a batch fails to close', async () => {
  const { image } = await streaming()
  const first = destination(async () => {})
  const second = destination(async () => {})
  const laterWrite = vi.fn(async () => {})
  const last = destination(laterWrite)
  const error = new Error('cannot close')
  second.close.mockRejectedValue(error)
  await expect(
    variants(
      image,
      {
        first: { width: 32, format: 'jpeg', sink: first },
        second: { width: 32, format: 'jpeg', sink: second },
        last: { width: 32, format: 'jpeg', sink: last },
      },
      { maxBatchBytes: 1 },
    ),
  ).rejects.toBe(error)
  expect(first.close).toHaveBeenCalledOnce()
  expect(first.abort).not.toHaveBeenCalled()
  expect(second.abort).toHaveBeenCalledExactlyOnceWith(error)
  expect(last.abort).not.toHaveBeenCalled()
  expect(last.close).not.toHaveBeenCalled()
  expect(laterWrite).not.toHaveBeenCalled()
})

it('uses separate passes when a decoder only accepts one scale per scan', async () => {
  const input = await fixture().jpeg().toBuffer()
  const library = createImageLibrary([
    {
      ...jpegCodec,
      async createDecoder(...args) {
        if (!jpegCodec.createDecoder) throw new Error('Missing decoder')
        const decoder = await jpegCodec.createDecoder(...args)
        const { width, height, pixelFormat, capabilities } = decoder
        return { width, height, pixelFormat, capabilities, decode: decoder.decode.bind(decoder) }
      },
    },
  ])
  const image = await library.open(input)
  const requests = { tiny: responsive.tiny, large: responsive.large }
  const plan = await explainVariants(image, requests)
  expect(plan.map((p) => p.reason)).toEqual(['initial', 'decode-scale'])
  const result = await variants(image, requests)
  expect(result.tiny).toEqual(await image.resize({ width: 14 }).jpeg({ quality: 65 }).toBuffer())
  expect(result.large).toEqual(await image.resize({ width: 60 }).jpeg().toBuffer())
})
