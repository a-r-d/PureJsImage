import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import {
  avifAnimationFixturePath,
  avifAnimationKeyFrames,
} from '../benchmark/avif/animation-fixture.ts'
import { avifCodec } from '../src/codecs/avif.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { HostileSource } from './hostile-source.ts'
import { Image } from './image-library.ts'

// FFmpeg 7.1, libaom: -f lavfi -i testsrc2=size=48x32:rate=3,format=gray -frames:v 6
// -c:v libaom-av1 -g 1 -cpu-used 5 -crf 27 -color_range pc -loop 3 independent.avif
const independent = readFileSync('test-fixtures/avif/independent.avif')
const animation = async (input: Uint8Array, codec = avifCodec) => {
  const decoder = await codec.createAnimationDecoder?.(new HostileSource(input), defaultImageLimits)
  if (!decoder) throw new Error('Expected animation support')
  return decoder
}

it('preserves all independent frames, fractional delays and total plays through APNG', async () => {
  expect(createHash('sha256').update(independent).digest('hex')).toBe(
    'ff753f25680b1c84ef977720aebec6e29c7155456cbeb79b7df3510f56788330',
  )
  const image = await Image.open(independent, { animated: true })
  const png = await image.png().toBuffer()
  const result = await animation(png, pngCodec)
  expect(result).toMatchObject({ width: 48, height: 32, frameCount: 6, loop: 3 })
  const hash = createHash('sha256')
  for await (const frame of result.frames()) {
    expect(frame.durationMs).toBeCloseTo(1000 / 3, 10)
    for await (const block of frame.decode()) hash.update(block.data)
  }
  // ffmpeg -c:v libdav1d -i independent.avif -map 0:1 -pix_fmt rgba -f hash -
  expect(hash.digest('hex')).toBe(
    'ed43f665750eebdad9426070d999f0957ef6e756bd2a4c4628fba822abd310f1',
  )
})

it.each(['gif', 'webp'] as const)(
  'resizes and transcodes all independent frames to %s',
  async (format) => {
    const image = await Image.open(independent, { animated: true })
    const output = await image.resize({ width: 24 })[format]().toBuffer()
    const meta = await sharp(output, { animated: true }).metadata()
    expect(meta).toMatchObject({
      width: 24,
      pageHeight: 16,
      pages: 6,
      loop: 3,
      delay: Array(6).fill(format === 'gif' ? 330 : 333),
    })
  },
)

it('plays once when the edit list does not repeat', async () => {
  const once = Buffer.from(independent)
  once[once.indexOf('elst') + 7] = 0
  once.writeUInt32BE(2000, once.indexOf('tkhd') + 24)
  const decoder = await animation(once)
  expect(decoder).toMatchObject({ loop: 1, loopIncludesFirstPlay: true })
})

it('rejects differing alpha and color play counts', async () => {
  const input = readFileSync(avifAnimationFixturePath)
  input.writeBigUInt64BE(10n, input.lastIndexOf('tkhd') + 32)
  await expect(animation(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('skips dependent samples outside a selected range and decodes aligned color and alpha', async () => {
  const image = await Image.open(readFileSync(avifAnimationFixturePath), {
    animated: true,
    frameRange: { start: 2, count: 2 },
    delayMs: [70, 90],
  })
  expect((await image.metadata()).frames).toBe(2)
  const result = await animation(await image.png().toBuffer(), pngCodec)
  expect(result).toMatchObject({ frameCount: 2, loop: 0 })
  for await (const frame of result.frames()) {
    const hash = createHash('sha256')
    for await (const block of frame.decode()) hash.update(block.data)
    expect(frame.durationMs).toBe([70, 90][frame.index])
    expect(hash.digest('hex')).toBe(avifAnimationKeyFrames[frame.index + 1]?.decodedRgbaSha256)
  }
})

it('rejects dependent frames inside the requested range', async () => {
  const image = await Image.open(readFileSync(avifAnimationFixturePath), { animated: true })
  await expect(image.png().toBuffer()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    message: expect.stringContaining('frame 1 is dependent'),
  })
})

it('enforces the animation pixel budget before decoding a frame range', async () => {
  const image = await Image.open(independent, {
    animated: true,
    frameRange: { start: 1, count: 1 },
    limits: { maxAnimationPixels: 48 * 32 * 6 - 1 },
  })
  await expect(image.png().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('rejects fractional repeats without blocking independent still selection', async () => {
  const partial = Buffer.from(independent)
  partial.writeUInt32BE(5000, partial.indexOf('tkhd') + 24)
  await expect(animation(partial)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  const still = await Image.open(partial, { frame: 0 })
  expect((await still.toRaw()).width).toBe(48)
})

it('checks cancellation before reading the selected sample', async () => {
  const decoder = await animation(independent)
  const controller = new AbortController()
  for await (const frame of decoder.frames(controller.signal)) {
    controller.abort()
    await expect(frame.decode()[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      name: 'AbortError',
    })
    break
  }
})

it('keeps the still path for AVIF images without a sequence', async () => {
  const input = readFileSync('benchmark/corpus/files/avif/lossless-q0-64x48.avif')
  const image = await Image.open(input, { animated: true })
  const single = await Image.open(input)
  expect(await image.png().toBuffer()).toEqual(await single.png().toBuffer())
})
