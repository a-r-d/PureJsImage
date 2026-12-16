import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import {
  avifAnimationAlphaFixturePath,
  avifAnimationFixturePath,
  avifAnimationKeyFrames,
} from '../benchmark/avif/animation-fixture.ts'
import type { ImageAnimationFrame } from '../src/codec.ts'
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

const frameHashes = async (input: Uint8Array, codec = avifCodec) => {
  const decoder = await animation(input, codec)
  const hashes: string[] = []
  for await (const frame of decoder.frames()) {
    const hash = createHash('sha256')
    for await (const block of frame.decode()) hash.update(block.data)
    hashes.push(hash.digest('hex'))
  }
  return hashes
}

it('agrees on dependent frames across linear playback, seeks and APNG ranges', async () => {
  const input = readFileSync(avifAnimationFixturePath)
  const hashes = await frameHashes(input)
  expect(hashes).toEqual([
    avifAnimationKeyFrames[0].decodedRgbaSha256,
    '47773eaf665c1ad8eda4db48a4a62e2d232b5da265e8a15fd8cf1efb1426407e',
    avifAnimationKeyFrames[1].decodedRgbaSha256,
    avifAnimationKeyFrames[2].decodedRgbaSha256,
    '0504a348cc9abd02bfa92aa9f69d507e2685f2b167c938a42eee0eea913efbdd',
  ])
  for (const frame of [4, 1]) {
    const { data } = await (await Image.open(input, { frame })).toRaw()
    expect(createHash('sha256').update(data).digest('hex')).toBe(hashes[frame])
    const selected = await Image.open(input, {
      animated: true,
      frameRange: { start: frame, count: 1 },
    })
    expect(await frameHashes(await selected.png().toBuffer(), pngCodec)).toEqual([hashes[frame]])
  }
})

it('rebuilds each track from its own nearest sync sample on a seek', async () => {
  const input = readFileSync(avifAnimationFixturePath)
  const expected = await (await Image.open(input, { frame: 4 })).toRaw()
  // In this file color frame 4 needs frame 3. Alpha frame 4 is independent.
  // Corrupt all earlier samples and verify that neither track reads them.
  const alphaStart = input.readUInt32BE(input.lastIndexOf('stco') + 12)
  const colorStart = input.readUInt32BE(input.indexOf('stco') + 12)
  for (const [offset, table, count] of [
    [alphaStart, input.lastIndexOf('stsz'), 4],
    [colorStart, input.indexOf('stsz'), 3],
  ] as const) {
    let bytes = 0
    for (let i = 0; i < count; i++) bytes += input.readUInt32BE(table + 16 + 4 * i)
    input.fill(255, offset, offset + bytes)
  }
  const actual = await (await Image.open(input, { frame: 4 })).toRaw()
  expect(actual.data).toEqual(expected.data)
  await expect((await Image.open(input, { frame: 1 })).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
})

it('applies the work limit to the dependency chain for single-frame selection', async () => {
  const input = readFileSync(avifAnimationAlphaFixturePath)
  const image = await Image.open(input, {
    frame: 2,
    limits: { maxAnimationPixels: 150 * 150 * 3 - 1 },
  })
  await expect(image.toRaw()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('rejects a dependent sample without a preceding sync point', async () => {
  const input = readFileSync(avifAnimationAlphaFixturePath)
  input.writeUInt32BE(3, input.indexOf('stss') + 12)
  await expect((await Image.open(input, { frame: 1 })).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringContaining('sync sample'),
  })
})

it('honors a premultiplied alpha track on both key and dependent samples', async () => {
  const input = readFileSync(avifAnimationFixturePath)
  // Replace the 44-byte color edit box with a 20-byte track reference and padding.
  const start = input.indexOf('edts') - 4
  input.writeUInt32BE(20, start)
  input.write('tref', start + 4)
  input.writeUInt32BE(12, start + 8)
  input.write('prem', start + 12)
  input.writeUInt32BE(2, start + 16)
  input.writeUInt32BE(24, start + 20)
  input.write('free', start + 24)
  for (const [frame, alpha] of [
    [2, 125],
    [4, 2],
  ] as const) {
    const { data } = await (await Image.open(input, { frame })).toRaw()
    expect([...data.slice(0, 4)]).toEqual([0, 255, 0, alpha])
  }
  input.writeUInt32BE(99, start + 16)
  await expect((await Image.open(input)).metadata()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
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

it('reuses both reference sets on playback and can replay a previous frame', async () => {
  const input = readFileSync(avifAnimationAlphaFixturePath)
  const borrowed = new HostileSource(input)
  const offsets: number[] = []
  const decoder = await avifCodec.createAnimationDecoder?.(
    {
      size: input.length,
      read(offset, length) {
        offsets.push(offset)
        return borrowed.read(offset, length)
      },
    },
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing AVIF animation decoder')
  const frames: ImageAnimationFrame[] = []
  for await (const frame of decoder.frames()) frames.push(frame)
  offsets.length = 0
  const hashFrame = async (index: number) => {
    const frame = frames[index]
    if (!frame) throw new Error('Missing AVIF frame')
    const hash = createHash('sha256')
    for await (const block of frame.decode()) hash.update(block.data)
    return hash.digest('hex')
  }
  const hashes = []
  for (let i = 0; i < 5; i++) hashes.push(await hashFrame(i))
  expect(hashes[4]).toBe('63e8f5ea36938e810215bd84d07e666b897243d43b45fa67e4bcae213a0175d2')
  expect(offsets).toHaveLength(10)
  expect(new Set(offsets).size).toBe(10)
  expect(await hashFrame(2)).toBe(hashes[2])
  expect(await hashFrame(3)).toBe(hashes[3])
  const image = await Image.open(input, { animated: true, frameRange: { start: 2, count: 3 } })
  expect(await frameHashes(await image.png().toBuffer(), pngCodec)).toEqual(hashes.slice(2))
})

// FFmpeg 7.1 libaom-av1 testsrc2=64x64:d=0.25:r=12, yuv420p, -g 16 -cpu-used 6
// -aom-params film-grain-test=1:enable-global-motion=0 -lag-in-frames 0.
// Verified all three reconstructed YUV frames byte-for-byte with avifdec (dav1d).
it('applies grain only for display on both sequential playback and random access', async () => {
  const input = readFileSync('test-fixtures/avif/grain-motion.avif')
  const expected = [
    '4cdab11da259d58e3679d9291252209a4f290e570d072d3c999dda9fb6936fab',
    'ddd3b736ef24068cafa7c9c56f09da297898cc993edea57df1c5934998d20d0b',
    'b3f3b833ca11aba047a13c5da8705340f406b5c6fdb25097cd870147de3a62d5',
  ]
  expect(await frameHashes(input)).toEqual(expected)
  for (const frame of [2, 0, 1]) {
    const { data } = await (await Image.open(input, { frame })).toRaw()
    expect(createHash('sha256').update(data).digest('hex')).toBe(expected[frame])
  }
})
