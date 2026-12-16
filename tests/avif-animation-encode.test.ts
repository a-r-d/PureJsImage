import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import type { AnimationEncodeRequest, ImageAnimationEncoder } from '../src/codec.ts'
import { avifCodec } from '../src/codecs/avif.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

const width = 32
const height = 32
const stride = width * 4
const animationEncoder = (
  sink: Uint8ArraySink,
  overrides: Partial<AnimationEncodeRequest> = {},
) => {
  if (!avifCodec.createAnimationEncoder) throw new Error('Missing AVIF animation encoder')
  return avifCodec.createAnimationEncoder(sink, {
    width,
    height,
    pixelFormat: 'rgba8',
    options: undefined,
    ...overrides,
  })
}

const animation = async (input: Uint8Array) => {
  const decoder = await avifCodec.createAnimationDecoder?.(
    new MemorySource(input),
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing AVIF animation decoder')
  return decoder
}

const pixels = (index: number) => {
  const data = new Uint8Array(height * stride)
  for (let j = 0; j < data.length; j++) {
    data[j] = j % 4 === 3 ? (index === 0 ? 255 : index + j) : index * 32 + j
  }
  return data
}

const append = async (
  encoder: ImageAnimationEncoder,
  index: number,
  durationMs: number,
  rows = height,
) => {
  const frame = await encoder.frame({ durationMs })
  const data = pixels(index)
  for (let y = 0; y < height; y += rows) {
    const end = Math.min(height, y + rows)
    await frame.write({
      x: 0,
      y,
      width,
      height: end - y,
      stride,
      format: 'rgba8',
      data: data.subarray(y * stride, end * stride),
    })
  }
  await frame.finish()
}

it('streams independent color and alpha samples with an opaque first frame', async () => {
  const encode = async (rows: number) => {
    const sink = new Uint8ArraySink()
    const encoder = await animationEncoder(sink, {
      frameCount: 4,
      options: { loop: 3, lossless: 'rgb' },
    })
    let written = 0
    for (const [i, duration] of [0, 1, 1000 / 3, 100].entries()) {
      await append(encoder, i, duration, rows)
      const size = sink.toUint8Array().length
      expect(size).toBeGreaterThan(written)
      written = size
    }
    await encoder.finish()
    return sink.toUint8Array()
  }
  const output = await encode(height)
  expect(Buffer.from(await encode(7)).equals(output)).toBe(true)
  const decoder = await animation(output)
  expect(decoder).toMatchObject({
    width,
    height,
    frameCount: 4,
    loop: 3,
    loopIncludesFirstPlay: true,
  })
  // Also verified byte-for-byte with FFmpeg 7.1 libdav1d and libaom-av1:
  // -map 0:2 -fps_mode passthrough -pix_fmt rgb24 and -map 0:3 -fps_mode passthrough -pix_fmt gray.
  for await (const frame of decoder.frames()) {
    expect(frame.durationMs).toBe([1, 1, 1000 / 3, 100][frame.index])
    const expected = pixels(frame.index)
    let rows = 0
    for await (const block of frame.decode()) {
      const end = rows + block.height
      expect(Buffer.from(block.data).equals(expected.subarray(rows * stride, end * stride))).toBe(
        true,
      )
      rows = end
    }
    expect(rows).toBe(height)
  }
  // Sharp probes for the still brand. Select that compatible brand to verify
  // the primary item independently from the tracks.
  const poster = Buffer.from(output)
  expect(poster.toString('ascii', 8, 12)).toBe('avis')
  poster.write('avif', 8)
  expect((await sharp(poster).raw().toBuffer()).equals(pixels(0))).toBe(true)
  const last = await (await Image.open(output, { frame: 3 })).toRaw()
  expect(Buffer.from(last.data).equals(pixels(3))).toBe(true)
})

const independent = readFileSync('test-fixtures/avif/independent.avif')

it('transcodes a sequence with its original fractional delays and total plays', async () => {
  const source = await Image.open(independent, { animated: true })
  const decoder = await animation(await source.avif({ lossless: 'rgb' }).toBuffer())
  expect(decoder).toMatchObject({ frameCount: 6, loop: 3 })
  const hash = createHash('sha256')
  for await (const frame of decoder.frames()) {
    expect(frame.durationMs).toBe(1000 / 3)
    for await (const block of frame.decode()) hash.update(block.data)
  }
  // ffmpeg -c:v libdav1d -i independent.avif -map 0:1 -pix_fmt rgba -f hash -
  expect(hash.digest('hex')).toBe(
    'ed43f665750eebdad9426070d999f0957ef6e756bd2a4c4628fba822abd310f1',
  )
})

it.each([0, 1, 65535])(
  'encodes a selected range with an opaque background and loop %i',
  async (loop) => {
    const image = await Image.open(independent, {
      animated: true,
      frameRange: { start: 1, count: 2 },
      delayMs: [70, 90],
    })
    const output = await image.avif({ loop, background: '#fff000' }).toBuffer()
    const decoder = await animation(output)
    expect(decoder).toMatchObject({ frameCount: 2, loop })
    expect((await (await Image.open(output)).metadata()).hasAlpha).toBe(false)
    const delays: number[] = []
    for await (const frame of decoder.frames()) {
      delays.push(frame.durationMs)
      for await (const block of frame.decode()) expect(block.height).toBeGreaterThan(0)
    }
    expect(delays).toEqual([70, 90])
  },
)

it('checks animation limits ahead of known frames and as unknown frames arrive', async () => {
  const limits = { ...defaultImageLimits, maxAnimationPixels: width * height }
  await expect(
    animationEncoder(new Uint8ArraySink(), { frameCount: 2, limits }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const encoder = await animationEncoder(new Uint8ArraySink(), { limits })
  await append(encoder, 0, 100)
  await expect(encoder.frame({ durationMs: 100 })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('rejects invalid timing, out-of-order frames and partial sequences', async () => {
  await expect(
    animationEncoder(new Uint8ArraySink(), { options: { loop: 65536 } }),
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const encoder = await animationEncoder(new Uint8ArraySink(), { frameCount: 2 })
  for (const durationMs of [-1, NaN, Infinity]) {
    await expect(encoder.frame({ durationMs })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  await append(encoder, 0, 1)
  await expect(encoder.finish()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await append(encoder, 1, 0xffff_ffff)
  await expect(encoder.frame({ durationMs: 2 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(encoder.finish()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('stops before writing a movie header after cancellation', async () => {
  const sink = new Uint8ArraySink()
  const controller = new AbortController()
  const encoder = await animationEncoder(sink, { signal: controller.signal })
  await append(encoder, 0, 40)
  const before = sink.toUint8Array()
  controller.abort()
  await expect(encoder.finish()).rejects.toMatchObject({ name: 'AbortError' })
  expect(sink.toUint8Array()).toEqual(before)
})

it('negotiates 16-bit PNG animation input at the requested AVIF depth', async () => {
  const data = Uint16Array.from({ length: 8 * 8 * 4 }, (_, i) => 335 * i + 4)
  const png = await Image.fromRaw(data, { width: 8, height: 8, format: 'rgba16' })
    .png()
    .toUint8Array()
  const source = await Image.open(png, { animated: true, delayMs: 80 })
  for (const bitDepth of [8, 12] as const) {
    const bytes = await source.avif({ bitDepth, lossless: 'rgb' }).toUint8Array()
    const frame = await Image.open(bytes, { frame: 0 })
    expect(await frame.metadata()).toMatchObject({ bitDepth, frames: 1, hasAlpha: true })
    const max = (1 << bitDepth) - 1
    const expected = Uint8Array.from(data, (word) =>
      Math.round((Math.round((word * max) / 65535) * 255) / max),
    )
    expect((await frame.toRaw()).data).toEqual(expected)
  }
})
