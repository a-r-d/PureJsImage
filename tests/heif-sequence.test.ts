import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { main10PqFixture } from '../benchmark/heif/compatibility/generated-fixtures.ts'
import { experimentalHeicCodec } from '../src/codec-entries/experimental/heic.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import type { ImageOpenOptions } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { heifSequence } from './fixtures/heif-sequence.ts'
import { HostileSource } from './hostile-source.ts'
import { createTestImageLibrary } from './image-library.ts'

const Image = createTestImageLibrary([experimentalHeicCodec, pngCodec])

// FFmpeg 7.1.5 -i sequence.heic -fps_mode passthrough -pix_fmt rgba -f rawvideo -
const rgbaDigest = '85c1851e1ab85c408cc4020882ed677ff36339128bfcbaf91c76a9efb8eb1a11'
const whiteDigest = 'f47a8ec3e9aff2318d896942282ad4fe37d6391c82914f54a5da8a37de1300c6'
const shiftedDigest = '1696278480a1a82561d8e63b537cbadedea2531682341336e4e07dfa80683200'
const movingDigest = '0b2759182042950bf74b0d700f138691865f53dcd97cf8b56df66eb72da51bed'

const apngResult = async (sequence: Uint8Array, options: ImageOpenOptions = {}) => {
  const image = await Image.open(sequence, { ...options, animated: true })
  const png = await image.png().toBuffer()
  const decoder = await pngCodec.createAnimationDecoder?.(
    new HostileSource(png),
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing PNG animation decoder')
  const pixels = createHash('sha256')
  const times: number[] = []
  for await (const frame of decoder.frames()) {
    times.push(frame.durationMs)
    for await (const block of frame.decode()) pixels.update(block.data)
  }
  return { loop: decoder.loop, times, digest: pixels.digest('hex') }
}

describe('HEIC picture sequences', () => {
  it('reports the track length and decodes each independent sample exactly', async () => {
    const sequence = heifSequence()
    const pixels = createHash('sha256')
    for (const frame of [0, 1]) {
      const image = await Image.open(sequence, { frame })
      expect(await image.metadata()).toMatchObject({
        format: 'heif',
        width: 32,
        height: 32,
        frames: 2,
        hasAlpha: false,
      })
      pixels.update((await image.toRaw({ format: 'rgba8' })).data)
    }
    expect(pixels.digest('hex')).toBe(rgbaDigest)
  })

  it('selects a sample when each source read invalidates the preceding buffer', async () => {
    const source = new HostileSource(heifSequence())
    const decoder = await experimentalHeicCodec.createDecoder?.(source, defaultImageLimits, {
      frame: 1,
    })
    if (!decoder) throw new Error('Missing HEIC decoder')
    const pixels = createHash('sha256')
    for await (const block of decoder.decode()) pixels.update(block.data)
    expect(pixels.digest('hex')).toBe(whiteDigest)
  })

  it.each([1, 3, 0])('preserves timing, pixels and play count %i in APNG', async (plays) => {
    expect(await apngResult(heifSequence({ plays }))).toEqual({
      loop: plays,
      times: [100, 250],
      digest: rgbaDigest,
    })
  })

  it('defaults to the poster when present and selects the track explicitly', async () => {
    const sequence = heifSequence({ withPoster: true })
    const poster = await Image.open(sequence)
    expect((await poster.metadata()).frames).toBe(2)
    expect((await poster.toRaw({ format: 'rgba8' })).data[0]).toBe(255)
    const first = await Image.open(sequence, { frame: 0 })
    expect((await first.toRaw({ format: 'rgba8' })).data[0]).toBe(0)
    const animated = await Image.open(sequence, { animated: true })
    const output = await Image.open(await animated.png().toBuffer(), { frame: 0 })
    expect((await output.metadata()).frames).toBe(2)
    expect((await output.toRaw({ format: 'rgba8' })).data[0]).toBe(0)
  })

  it('expands a partial last loop only up to its exact sample boundary', async () => {
    const sequence = heifSequence({ plays: 2 })
    sequence.writeUInt32BE(450, sequence.indexOf('tkhd') + 24)
    expect(await apngResult(sequence)).toMatchObject({ loop: 1, times: [100, 250, 100] })
    const limited = await Image.open(sequence, { animated: true, limits: { maxFrames: 2 } })
    await expect(limited.png().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('selects the linked thumbnail track for a single sample and for animated export', async () => {
    const sequence = heifSequence({ thumbnail: true })
    const image = await Image.open(sequence, { frame: 0, resolutionLevel: 1 })
    expect(await image.metadata()).toMatchObject({ frames: 2, resolutionLevels: 2 })
    expect((await image.toRaw({ format: 'rgba8' })).data[0]).toBe(255)
    const animated = await Image.open(sequence, { animated: true, resolutionLevel: 1 })
    const result = await Image.open(await animated.png().toBuffer(), { frame: 1 })
    expect((await result.toRaw({ format: 'rgba8' })).data[0]).toBe(0)
  })

  it('retimes a frame range on the selected HEIC thumbnail track', async () => {
    const result = await apngResult(heifSequence({ thumbnail: true }), {
      resolutionLevel: 1,
      frameRange: { start: 1, count: 1 },
      delayMs: 80,
    })
    // The thumbnail track reverses the two frames. Its second frame is opaque black.
    expect(result.times).toEqual([80])
    expect(result.digest).toBe('df894663e850afa3619ed3d3825d9d1c6520f15fcd76aac25c4407c405fa8cfe')
  })

  it('rejects external sequence data and invalid media timescales', async () => {
    const external = heifSequence()
    external.writeUInt32BE(0, external.indexOf('url ') + 4)
    await expect((await Image.open(external)).metadata()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const invalid = heifSequence()
    invalid.writeUInt32BE(0, invalid.indexOf('mdhd') + 16)
    await expect((await Image.open(invalid)).metadata()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('allows sample extraction but rejects playback of a trimmed edit', async () => {
    const sequence = heifSequence({ plays: 3 })
    sequence.writeUInt32BE(100, sequence.indexOf('elst') + 12) // Trim each play to 100 ms.
    const sample = await Image.open(sequence, { frame: 1 })
    expect((await sample.toRaw({ format: 'rgba8' })).data[0]).toBe(255)
    const animated = await Image.open(sequence, { animated: true })
    await expect(animated.png().toBuffer()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('rejects out-of-range selection for both timed tracks and still items', async () => {
    const timed = await Image.open(heifSequence(), { frame: 2 })
    const still = await Image.open(main10PqFixture(), { frame: 1 })
    await expect(timed.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(still.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('enforces frame count limits and applies the animation budget only to full playback', async () => {
    const sequence = heifSequence()
    const blocked = await Image.open(sequence, { limits: { maxFrames: 1 } })
    await expect(blocked.metadata()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const limits = { maxAnimationPixels: 2 * 32 * 32 - 1 }
    const image = await Image.open(sequence, { animated: true, limits })
    await expect(image.png().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const single = await Image.open(sequence, { frame: 1, limits })
    await expect(single.toRaw()).resolves.toMatchObject({ width: 32, height: 32 })
  })

  it('rejects a sample inside the file but outside media data', async () => {
    const image = await Image.open(heifSequence({ chunkOffset: 0 }))
    await expect(image.metadata()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it.each([
    { prediction: 'flat', frame: whiteDigest, animation: rgbaDigest },
    { prediction: 'moving-block', frame: shiftedDigest, animation: movingDigest },
  ] as const)(
    'matches FFmpeg on selected and animated $prediction P pictures',
    async ({ prediction, frame, animation }) => {
      const sequence = heifSequence({ prediction })
      const image = await Image.open(new HostileSource(sequence), { frame: 1 })
      expect((await image.metadata()).frames).toBe(2)
      const pixels = await image.toRaw({ format: 'rgba8' })
      expect(createHash('sha256').update(pixels.data).digest('hex')).toBe(frame)
      expect(await apngResult(sequence)).toEqual({ loop: 1, times: [100, 250], digest: animation })
    },
  )

  // FFmpeg's three-frame x265 output supplies the digests for both containers.
  // The burst moves the IDR out of the track, so its APNG only has frames 1 and 2.
  it.each([
    {
      prediction: 'chain',
      frames: 3,
      digest: '2af3724c420cefd28536855dc373175eaee0d73921faf9e6537cc140ccbd7034',
    },
    {
      prediction: 'burst',
      frames: 2,
      digest: 'c6c9701761546e32c96473b2cede41f44becec791751dcf6056161319b964e75',
    },
  ] as const)(
    'follows IDR → P → P references for $prediction seeks and sequential playback',
    async ({ prediction, frames, digest }) => {
      const sequence = heifSequence({ prediction })
      const last = await Image.open(sequence, { frame: frames - 1 })
      expect((await last.metadata()).frames).toBe(frames)
      const pixels = await last.toRaw({ format: 'rgba8' })
      expect(createHash('sha256').update(pixels.data).digest('hex')).toBe(
        '1ba54a22fe6a0cca7925e2e4e4b1af65877a454c1a9080d0d1b0a3d20604db16',
      )
      expect(await apngResult(sequence)).toEqual({
        loop: 1,
        times: Array.from({ length: frames }, () => 100),
        digest,
      })
    },
  )

  it('uses only the matching burst group to decode the first P picture', async () => {
    const sequence = heifSequence({ prediction: 'burst' })
    const poster = await Image.open(sequence)
    expect(
      createHash('sha256')
        .update((await poster.toRaw({ format: 'rgba8' })).data)
        .digest('hex'),
    ).toBe('03e16c5ce480ec44f02b8109e4d7a7c619421b032e5518ddb2bc8727861872dd')
    const first = await Image.open(sequence, { frame: 0 })
    expect(
      createHash('sha256')
        .update((await first.toRaw({ format: 'rgba8' })).data)
        .digest('hex'),
    ).toBe(shiftedDigest)
    sequence.writeUInt32BE(9, sequence.indexOf('brst') + 16) // no matching picture track
    const unlinked = await Image.open(sequence, { frame: 0 })
    await expect(unlinked.toRaw()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('bounds the work of a random seek through a chain of P pictures', async () => {
    const sequence = heifSequence({ prediction: 'chain' })
    const image = await Image.open(sequence, {
      frame: 2,
      limits: { maxAnimationPixels: 3 * 32 * 32 - 1 },
    })
    await expect(image.toRaw()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('retains a hidden IDR for prediction while presenting only its P picture', async () => {
    const sequence = heifSequence({
      prediction: 'moving-block',
      composition: { version: 1, offsets: [-0x80000000, 0] },
    })
    const image = await Image.open(sequence, { frame: 0 })
    expect((await image.metadata()).frames).toBe(1)
    const pixels = await image.toRaw({ format: 'rgba8' })
    expect(createHash('sha256').update(pixels.data).digest('hex')).toBe(shiftedDigest)
    expect(await apngResult(sequence)).toEqual({ loop: 1, times: [250], digest: shiftedDigest })
    const absent = await Image.open(sequence, { frame: 1 })
    await expect(absent.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('counts hidden references toward the decode limits', async () => {
    const sequence = heifSequence({
      prediction: 'moving-block',
      composition: { version: 1, offsets: [-0x80000000, 0] },
    })
    const limited = await Image.open(sequence, { limits: { maxFrames: 1 } })
    await expect(limited.metadata()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const animated = await Image.open(sequence, {
      animated: true,
      limits: { maxAnimationPixels: 2 * 32 * 32 - 1 },
    })
    await expect(animated.png().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it.each([
    { version: 0, offsets: [0x80000000 + 11250, 0x80000000] },
    { version: 1, offsets: [2250, -9000] },
  ] as const)(
    'uses ctts v$version presentation order and delays for selection and APNG',
    async (composition) => {
      // At 90 kHz the second sample precedes the first by 2250 ticks (25 ms).
      // The last visible sample retains its original decode duration of 100 ms.
      const sequence = heifSequence({ composition })
      const image = await Image.open(sequence, { frame: 0 })
      expect((await image.toRaw({ format: 'rgba8' })).data[0]).toBe(255)
      expect(await apngResult(sequence)).toEqual({
        loop: 1,
        times: [25, 100],
        digest: '5943f021db4a8c98592139a2ee6252c2dc37af2c6f3acceaabee6eb1c7a54e07',
      })
    },
  )

  it.each([
    ['invalid version', 4, 2 << 24],
    ['wrong entry count', 8, 1],
    ['empty run', 12, 0],
    ['extra run', 12, 2],
    ['overlong run', 20, 2],
  ] as const)('rejects a malformed ctts table with %s', async (_reason, offset, value) => {
    const sequence = heifSequence({ composition: { version: 1, offsets: [0, 0] } })
    sequence.writeUInt32BE(value, sequence.indexOf('ctts') + offset)
    await expect((await Image.open(sequence)).metadata()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects a track with no visible samples', async () => {
    const sequence = heifSequence({
      composition: { version: 1, offsets: [-0x80000000, -0x80000000] },
    })
    await expect((await Image.open(sequence)).metadata()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects P pictures without a preceding reference for selection and playback', async () => {
    const sequence = heifSequence({ prediction: 'missing-reference' })
    const image = await Image.open(sequence, { frame: 0 })
    await expect(image.toRaw()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(apngResult(sequence)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
})
