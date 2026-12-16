import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codecs/avif.ts'
import { inspectAvifInput } from '../src/codecs/avif-metadata.ts'
import { defaultImageLimits } from '../src/limits.ts'
import type { AvifEncodeOptions } from '../src/pipeline.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

const width = 17
const height = 67
const stride = width * 4

// Consecutive changes touch both the first and last transform rows. Only
// color changes at frame 3. Frame 4 can repeat both tracks independently.
const pixels = (index: number) => {
  const color = [0, 0, 1, 2, 2, 3, 4][index] ?? 0
  const alpha = [0, 0, 1, 1, 1, 2, 3][index] ?? 0
  return Uint8Array.from({ length: height * stride }, (_, i) => {
    const delta = i < stride || i >= (height - 1) * stride ? (i % 4 === 3 ? alpha : color) * 43 : 0
    return (i * 31 + (i >> 3) + delta) & 255
  })
}

const panWidth = 48,
  panHeight = 72
const panPixels = (index: number) => {
  const shift = [0, 0, 2, 4, 6, 8][index] ?? 0
  return Uint8Array.from({ length: panWidth * panHeight }, (_, i) => {
    if (!index) return 128
    const x = i % panWidth,
      y = Math.floor(i / panWidth)
    const u = (x + shift) % panWidth
    const v = (y + (x < 24 ? 0 : shift)) % panHeight
    const p = v * panWidth + u
    return (p * 31 + (p >> 3) + ((p * p) >> 4)) & 255
  })
}

const rgba = { width, height, stride, frameCount: 7, format: 'rgba8', pixels } as const
const pan = {
  width: panWidth,
  height: panHeight,
  stride: panWidth,
  frameCount: 6,
  format: 'gray8',
  pixels: panPixels,
} as const

const encode = async (
  keyFrameInterval: number,
  rows: number,
  options: AvifEncodeOptions = { lossless: 'rgb' },
  source: typeof rgba | typeof pan = rgba,
) => {
  const { width, height, stride, frameCount, format, pixels } = source
  const sink = new Uint8ArraySink()
  const encoder = await avifCodec.createAnimationEncoder?.(sink, {
    width,
    height,
    pixelFormat: format,
    frameCount,
    options: { ...options, keyFrameInterval },
  })
  if (!encoder) throw new Error('Missing AVIF animation encoder')
  for (let i = 0; i < frameCount; i++) {
    const data = pixels(i)
    const frame = await encoder.frame({ durationMs: 40 })
    for (let y = 0; y < height; y += rows) {
      const end = Math.min(y + rows, height)
      await frame.write({
        x: 0,
        y,
        width,
        height: end - y,
        format,
        stride,
        data: data.subarray(y * stride, end * stride),
      })
    }
    await frame.finish()
  }
  await encoder.finish()
  return sink.toUint8Array()
}

it('predicts lossless samples, repeats showable pictures and seeks from the nearest key', async () => {
  // FFmpeg 7.1 libaom-av1 and libdav1d also reproduce pixels() byte for byte
  // with -map 0:2 -pix_fmt rgb24 and -map 0:3 -pix_fmt gray.
  const bytes = await encode(5, 7)
  expect(Buffer.from(bytes).equals(await encode(5, height))).toBe(true)
  expect(bytes.length).toBeLessThan((await encode(1, height)).length)
  const { tracks } = await inspectAvifInput(new MemorySource(bytes), defaultImageLimits)
  if (!tracks?.alpha) throw new Error('Missing AVIF inter tracks')
  for (const { samples } of [tracks.color, tracks.alpha]) {
    expect(Array.from(samples.syncSamples)).toEqual([1, 0, 0, 0, 0, 1, 0])
    // A displayed key cannot be shown again, so even an unchanged
    // second picture needs to establish a showable reference.
    expect(samples.sizes[1]).toBeGreaterThan(3)
    expect(samples.sizes[4]).toBe(3)
  }
  expect(tracks.color.samples.sizes[3]).toBeGreaterThan(3)
  expect(tracks.alpha.samples.sizes[3]).toBe(3)
  const decoder = await avifCodec.createAnimationDecoder?.(
    new MemorySource(bytes),
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing AVIF animation decoder')
  let count = 0
  for await (const frame of decoder.frames()) {
    const expected = pixels(count++)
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
  expect(count).toBe(7)
  const limits = { maxAnimationPixels: width * height * 2 }
  const last = await (await Image.open(bytes, { frame: 6, limits })).toRaw()
  expect(Buffer.from(last.data).equals(pixels(6))).toBe(true)
  await expect((await Image.open(bytes, { frame: 4, limits })).toRaw()).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})

const independent = readFileSync('test-fixtures/avif/independent.avif')

it.each([10, 12] as const)(
  'preserves %i-bit 4:2:0 samples across public animation transcodes',
  async (bitDepth) => {
    const source = await Image.open(independent, {
      animated: true,
      frameRange: { start: 0, count: 3 },
    })
    const transcode = async (keyFrameInterval: number) => {
      const bytes = await source.avif({ bitDepth, lossless: true, keyFrameInterval }).toUint8Array()
      return (await Image.open(bytes, { frame: 2 })).toRaw()
    }
    const inter = await transcode(65535)
    expect(inter.data).toEqual((await transcode(1)).data)
  },
)

it('rejects invalid intervals, stills and excess reference memory', async () => {
  const direct = (keyFrameInterval: number, lossless: boolean | 'rgb', maxDecodedBytes = 1 << 24) =>
    avifCodec.createAnimationEncoder?.(new Uint8ArraySink(), {
      width,
      height,
      pixelFormat: 'rgba8',
      options: { lossless, keyFrameInterval },
      limits: { ...defaultImageLimits, maxDecodedBytes },
    })
  for (const interval of [0, 1.5, 65536]) {
    await expect(direct(interval, 'rgb')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  await expect(direct(2, false, 24 * 72 * 4)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  await expect(direct(2, 'rgb', 24 * 72 * 4)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const still = await Image.open(independent)
  await expect(
    still.avif({ keyFrameInterval: 2, lossless: 'rgb' }).toBuffer(),
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

// Both FFmpeg decoders gave the same hash for these six native frames.
// ffmpeg -c:v libdav1d (or libaom-av1) -i pan.avif -map 0:1 -pix_fmt gray -f hash -
it('predicts horizontal and diagonal motion across the 64-row boundary', async () => {
  const encodePan = (interval: number, rows: number) => encode(interval, rows, { quality: 72 }, pan)
  const bytes = await encodePan(6, 7)
  expect(Buffer.from(bytes).equals(await encodePan(6, panHeight))).toBe(true)
  expect(bytes.length).toBeLessThan((await encodePan(1, panHeight)).length)
  const decoder = await avifCodec.createAnimationDecoder?.(
    new MemorySource(bytes),
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing AVIF decoder')
  const hash = createHash('sha256')
  for await (const frame of decoder.frames()) {
    for await (const block of frame.decode()) hash.update(block.data.filter((_, i) => i % 4 === 0))
  }
  expect(hash.digest('hex')).toBe(
    '9043fcba723516ebbc824b5f6527f748c39caa77c060fae9d470e349a2879be8',
  )
})

it.each([
  { bitDepth: 8, chromaSubsampling: '420', alpha: undefined },
  { bitDepth: 10, chromaSubsampling: '420', alpha: undefined },
  { bitDepth: 12, chromaSubsampling: '444', alpha: 85 },
] as const)(
  'preserves $bitDepth-bit $chromaSubsampling motion references during alpha seeks',
  async ({ bitDepth, chromaSubsampling, alpha }) => {
    const bytes = await encode(5, 7, {
      bitDepth,
      chromaSubsampling,
      effort: 2,
      ...(alpha ? { alpha } : {}),
    })
    const decoder = await avifCodec.createAnimationDecoder?.(
      new MemorySource(bytes),
      defaultImageLimits,
    )
    if (!decoder) throw new Error('Missing AVIF decoder')
    const output: Uint8Array[] = []
    for await (const frame of decoder.frames()) {
      for await (const block of frame.decode()) if (frame.index === 3) output.push(block.data)
    }
    const image = await Image.open(bytes, { frame: 3 })
    const decoded = await image.toRaw()
    expect(Buffer.concat(output).equals(Buffer.from(decoded.data))).toBe(true)
    if (!alpha) {
      const expected = pixels(3).filter((_, i) => i % 4 === 3)
      const actual = Buffer.from(decoded.data).filter((_, i) => i % 4 === 3)
      expect(Buffer.from(actual).equals(expected)).toBe(true)
    }
  },
)
