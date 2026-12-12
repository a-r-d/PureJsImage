import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import { encodeToSize } from '../src/encode-to-size.ts'
import { createImageLibrary, type ImageCodec } from '../src/index.ts'
import { Uint8ArraySink } from '../src/sink.ts'

const library = createImageLibrary([jpegCodec, pngCodec, webpCodec])
const photo = async () => {
  const raw = Uint8Array.from({ length: 240 * 160 * 3 }, (_, i) => ((i * 17) ^ (i >>> 4)) % 256)
  return sharp(raw, { raw: { width: 240, height: 160, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 94 })
    .toBuffer()
}

describe('encodeToSize', () => {
  it.each(['jpeg', 'webp'] as const)(
    'fits a %s with retained metadata and counts every byte',
    async (format) => {
      const input = await photo()
      const createDecoder = vi.fn(jpegCodec.createDecoder)
      const images = createImageLibrary([{ ...jpegCodec, createDecoder }, webpCodec])
      const image = (await images.open(input))
        .autoOrient()
        .keepExif()
        .keepIcc()
        .resize({ width: 80 })
      const reference = await image[format]({ quality: 65 }).toBuffer()
      createDecoder.mockClear()
      const result = await encodeToSize(image[format](), { maxBytes: reference.length })
      expect(createDecoder).toHaveBeenCalledOnce()
      expect(result.attempts).toBeGreaterThan(1)
      expect(result.attempts).toBeLessThanOrEqual(10)
      expect(result.bytes).toBeLessThanOrEqual(reference.length)
      expect(result.bytes).toBe(result.data.length)
      expect(result).toMatchObject({ format, width: 80, height: 120 })
      expect(result.quality).toBeGreaterThanOrEqual(65)
      expect(Buffer.from(result.data)).toEqual(
        await image[format]({ quality: result.quality }).toBuffer(),
      )
      const decoded = sharp(result.data)
      expect(await decoded.metadata()).toMatchObject({
        width: 80,
        height: 120,
        format,
        hasProfile: true,
        orientation: 1,
      })
      expect((await decoded.raw().toBuffer()).length).toBe(80 * 120 * 3)
      const exact = image[format]({ quality: 65 })
      expect(await encodeToSize(exact, { maxBytes: reference.length })).toMatchObject({
        quality: 65,
        attempts: 1,
        bytes: reference.length,
      })
      await expect(
        encodeToSize(exact, { minQuality: 65, maxBytes: reference.length - 1 }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    },
  )

  it('preserves transparent pixels and writes only the chosen WebP file', async () => {
    const pixels = Uint8Array.from({ length: 128 * 96 * 4 }, (_, i) =>
      i % 4 === 3 ? (i >> 5) % 256 : i * 31,
    )
    const input = await sharp(pixels, { raw: { width: 128, height: 96, channels: 4 } })
      .png()
      .toBuffer()
    const image = (await library.open(input)).resize({ width: 85 })
    const ref = await image.webp({ quality: 50, lowMemory: true }).toBuffer()
    const sink = new Uint8ArraySink()
    const close = vi.spyOn(sink, 'close')
    const result = await encodeToSize(image.webp({ lowMemory: true }), {
      sink,
      maxBytes: ref.length,
    })
    expect(result.data).toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
    expect(result.bytes).toBeLessThanOrEqual(ref.length)
    const output = sink.toUint8Array()
    expect(result.bytes).toBe(output.length)
    expect(Buffer.from(output)).toEqual(
      await image.webp({ quality: result.quality, lowMemory: true }).toBuffer(),
    )
    const alpha = async (file: Uint8Array) => sharp(file).extractChannel('alpha').raw().toBuffer()
    expect(await alpha(output)).toEqual(await alpha(await image.png().toBuffer()))
  })

  it('repeats the pipeline when resized samples would exceed the cache budget', async () => {
    const createDecoder = vi.fn(jpegCodec.createDecoder)
    const images = createImageLibrary([{ ...jpegCodec, createDecoder }])
    const image = (await images.open(await photo())).resize({ width: 120 })
    const settings = { optimize: true, progressive: true, restartInterval: 5 } as const
    const reference = await image.jpeg({ ...settings, quality: 63 }).toBuffer()
    const target = { maxBytes: reference.length, maxAttempts: 7 }
    const cached = await encodeToSize(image.jpeg(settings), target)
    createDecoder.mockClear()
    const uncached = await encodeToSize(image.jpeg(settings), { ...target, maxCacheBytes: 1 })
    expect(uncached.attempts).toBeGreaterThan(1)
    expect(createDecoder).toHaveBeenCalledTimes(uncached.attempts)
    expect(uncached).toEqual(cached)
    expect(Buffer.from(cached.data)).toEqual(
      await image.jpeg({ ...settings, quality: cached.quality }).toBuffer(),
    )
  })

  it('only shrinks again with permission, sharing the attempt limit between sizes', async () => {
    const image = (await library.open(await photo())).resize({ width: 180 })
    const smaller = image.resize({ width: 60, withoutEnlargement: true })
    const maxBytes = (await smaller.jpeg({ quality: 70 }).toBuffer()).length
    const request = image.jpeg({ quality: 90 })
    await expect(encodeToSize(request, { maxBytes, minQuality: 60 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const result = await encodeToSize(request, {
      maxBytes,
      minQuality: 60,
      fallbackWidth: 60,
      maxAttempts: 8,
    })
    expect(
      await encodeToSize(request, { maxBytes, minQuality: 60, fallbackWidth: 60, maxAttempts: 3 }),
    ).toMatchObject({ width: 60, quality: 60, attempts: 3 })
    expect(result.width).toBe(60)
    expect(result.height).toBe(40)
    expect(result.attempts).toBeLessThanOrEqual(8)
    expect(result.quality).toBeGreaterThanOrEqual(60)
    expect(Buffer.from(result.data)).toEqual(
      await smaller.jpeg({ quality: result.quality }).toBuffer(),
    )
  })

  it('never touches the destination on an impossible target or pre-cancellation', async () => {
    const request = (await library.open(await photo())).jpeg()
    const sink = {
      write: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    }
    await expect(
      encodeToSize(request, { sink, maxBytes: 1, maxAttempts: 2 }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const reason = new Error('cancel')
    await expect(
      encodeToSize(request, { sink, maxBytes: 1, signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason)
    expect(sink.write).not.toHaveBeenCalled()
    expect(sink.close).not.toHaveBeenCalled()
    expect(sink.abort).not.toHaveBeenCalled()
  })

  it('does not cache a source-sized bitmap or exceed a short search budget', async () => {
    const createDecoder = vi.fn(jpegCodec.createDecoder)
    const images = createImageLibrary([{ ...jpegCodec, createDecoder }])
    const request = (await images.open(await photo())).jpeg()
    await expect(encodeToSize(request, { maxBytes: 1, maxAttempts: 3 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect(createDecoder).toHaveBeenCalledTimes(3)
  })

  it('aborts a cached retry without publishing the previous candidate', async () => {
    const controller = new AbortController()
    const reason = new Error('cancel retry')
    const abort = vi.fn(async () => {})
    const createDecoder = vi.fn(jpegCodec.createDecoder)
    let starts = 0
    const codec: ImageCodec = {
      ...jpegCodec,
      createDecoder,
      async createEncoder(sink) {
        starts++
        return {
          async write() {
            if (starts === 3) controller.abort(reason)
          },
          async finish() {
            await sink.write(new Uint8Array(starts === 1 ? 20 : 5))
          },
          abort,
        }
      },
    }
    const request = (await createImageLibrary([codec]).open(await photo()))
      .resize({ width: 40 })
      .jpeg()
    const sink = new Uint8ArraySink()
    const write = vi.spyOn(sink, 'write')
    await expect(
      encodeToSize(request, { maxBytes: 10, sink, signal: controller.signal }),
    ).rejects.toBe(reason)
    expect(createDecoder).toHaveBeenCalledOnce()
    expect(abort).toHaveBeenCalledExactlyOnceWith(reason)
    expect(write).not.toHaveBeenCalled()
  })

  it('propagates a failing sink and aborts without trying another quality', async () => {
    const request = (await library.open(await photo())).jpeg()
    const failure = new Error('write failed')
    const sink = {
      write: vi.fn(async () => {
        throw failure
      }),
      abort: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    }
    await expect(encodeToSize(request, { sink, maxBytes: 1_000_000 })).rejects.toBe(failure)
    expect(sink.write).toHaveBeenCalledOnce()
    expect(sink.abort).toHaveBeenCalledExactlyOnceWith(failure)
    expect(sink.close).not.toHaveBeenCalled()
  })

  it('rejects incompatible pipelines and invalid search options', async () => {
    const input = await photo()
    const image = await library.open(input)
    for (const pipeline of [
      image,
      image.png(),
      image.jpeg().webp(),
      image.webp({ lossless: true }),
      image.jpeg({ preserveCoefficients: true }),
      (await library.open(await sharp(input).png().toBuffer(), { animated: true })).webp(),
    ]) {
      await expect(encodeToSize(pipeline, { maxBytes: 100 })).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
    for (const invalid of [
      { maxBytes: 0 },
      { maxBytes: 0.5 },
      { minQuality: 60 },
      { maxAttempts: 101 },
      { maxAttempts: 0 },
      { maxCacheBytes: -1 },
      { fallbackWidth: NaN },
    ]) {
      await expect(
        encodeToSize(image.jpeg({ quality: 50 }), { maxBytes: 500, ...invalid }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})

// Make the file-size curve deterministic, including a reversal above a failed probe.
it('keeps the highest tested fit across plateaus, reversals and multiple chunks', async () => {
  const seen: number[] = []
  const codec: ImageCodec = {
    ...jpegCodec,
    async createEncoder(sink, { options }) {
      if (
        !options ||
        typeof options !== 'object' ||
        !('quality' in options) ||
        typeof options.quality !== 'number'
      )
        throw new Error('Missing quality')
      const quality = options.quality
      seen.push(quality)
      return {
        async write() {},
        async finish() {
          const data = Uint8Array.of(quality, 0)
          await sink.write(data)
          data[0] = 0
          await sink.write(new Uint8Array(quality <= 3 || quality === 6 ? 3 : 4))
        },
      }
    },
  }
  const request = (await createImageLibrary([codec]).open(await photo()))
    .resize({ width: 40 })
    .jpeg({ quality: 8 })
  const result = await encodeToSize(request, { maxBytes: 5, maxAttempts: 8 })
  expect(result.quality).toBe(6)
  expect(result.bytes).toBe(5)
  expect(result.data[0]).toBe(6)
  expect(result.attempts).toBe(seen.length)
  expect(new Set(seen).size).toBe(seen.length)
  expect(seen.length).toBeLessThanOrEqual(8)
})
