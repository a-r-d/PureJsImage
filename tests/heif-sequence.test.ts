import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { main10PqFixture } from '../benchmark/heif/compatibility/generated-fixtures.ts'
import { experimentalHeicCodec } from '../src/codec-entries/experimental/heic.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import type { ImageOpenOptions } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { box, heifSequence, heifUncompressedPreview } from './fixtures/heif-sequence.ts'
import { sequenceMetadata, thumbnailPixel } from './helpers/heif-sequence-metadata.ts'
import { HostileSource } from './hostile-source.ts'
import { sampledSrgbProfile } from './icc-fixtures.ts'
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
  it('retains the uncompressed thumbnail configuration between source reads', async () => {
    expect(await thumbnailPixel(heifUncompressedPreview())).toEqual([255, 0, 0, 255])
  })

  it('retains ICC and parameter sets when reads reuse a Node Buffer', async () => {
    const icc = sampledSrgbProfile()
    const bytes = heifSequence({ icc })
    const actual = await sequenceMetadata(bytes, Buffer.alloc(bytes.length))
    expect(actual.nalTypes).toEqual([32, 33, 34])
    expect(actual.icc).toEqual([...icc])
  })

  it('orients a timed thumbnail before applying crop coordinates', async () => {
    const file = 'benchmark/corpus/files/iphone12-greyhounds-4032x3024.heic'
    const options = { resolutionLevel: 1, limits: { maxWidth: 400 } }
    const still = await Image.open(file, options)
    const timed = await Image.open(file, { ...options, animated: true, delayMs: 100 })
    const crop = { x: 10, y: 280, width: 48, height: 32 }
    const expected = await still.autoOrient().crop(crop).toRaw({ format: 'rgba8' })
    const encoded = await timed.autoOrient().crop(crop).png().toBuffer()
    const actual = await (await Image.open(encoded, { frame: 0 })).toRaw({ format: 'rgba8' })
    expect(actual.data).toEqual(expected.data)
  })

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

  it('opens an independent cover even when the track has an unsupported transform', async () => {
    const input = heifSequence({ withPoster: true })
    const matrix = [0, 65536, 0, -65536, 0, 0, 32 << 16, 0, 1073741824]
    const position = input.indexOf('tkhd') + 44
    for (const [i, value] of matrix.entries()) input.writeInt32BE(value, position + 4 * i)
    const cover = await Image.open(input)
    expect((await cover.toRaw({ format: 'rgba8' })).data[0]).toBe(255)
    for (const options of [{ frame: 0 }, { animated: true }]) {
      const track = await Image.open(input, options)
      await expect(track.png().toBuffer()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })

  it('keeps cover selection separate from the animation and its thumbnail track', async () => {
    const input = heifSequence({ withPoster: true, thumbnail: true })
    const cover = await Image.open(input)
    expect((await cover.metadata()).mimeType).toBe('image/heif')
    const missing = await Image.open(input, { resolutionLevel: 1 })
    await expect(missing.metadata()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const animated = await Image.open(input, { animated: true })
    expect(await animated.metadata()).toMatchObject({
      mimeType: 'image/heif-sequence',
      resolutionLevels: 2,
      frames: 2,
    })
    const preview = await Image.open(input, { animated: true, resolutionLevel: 1 })
    expect((await preview.metadata()).mimeType).toBe('image/heif-sequence')
    const output = await Image.open(await preview.png().toBuffer(), { frame: 0 })
    expect((await output.toRaw({ format: 'rgba8' })).data[0]).toBe(255)
  })

  it('expands a partial last loop only up to its exact sample boundary', async () => {
    const sequence = heifSequence({ plays: 2 })
    sequence.writeUInt32BE(450, sequence.indexOf('tkhd') + 24)
    expect(await apngResult(sequence)).toMatchObject({ loop: 1, times: [100, 250, 100] })
    expect((await (await Image.open(sequence)).metadata()).frames).toBe(2)
    expect((await (await Image.open(sequence, { animated: true })).metadata()).frames).toBe(3)
    const last = await Image.open(sequence, { animated: true, frameRange: { start: 2 } })
    expect((await last.metadata()).frames).toBe(1)
    const output = await Image.open(await last.png().toBuffer(), { frame: 0 })
    expect((await output.toRaw({ format: 'rgba8' })).data[0]).toBe(0)
    const limited = await Image.open(sequence, { animated: true, limits: { maxFrames: 2 } })
    await expect(limited.metadata()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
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

  it('never treats an external burst cover as a local prediction reference', async () => {
    const sequence = heifSequence({ prediction: 'burst' })
    sequence.writeUInt16BE(1, sequence.indexOf('iloc') + 14) // data_reference_index
    const frame = await Image.open(sequence, { frame: 1 })
    await expect(frame.toRaw()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(apngResult(sequence)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('rejects auxiliary video tracks without losing an independent cover', async () => {
    const sequence = heifSequence({ withPoster: true, thumbnail: true })
    sequence.write('auxv', sequence.lastIndexOf('hdlr') + 12)
    sequence.write('auxl', sequence.indexOf('thmb'))
    const cover = await Image.open(sequence)
    expect((await cover.toRaw({ format: 'rgba8' })).data[0]).toBe(255)
    const frame = await Image.open(sequence, { frame: 0 })
    await expect(frame.metadata()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(apngResult(sequence)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('rejects duplicate picture track IDs before resolving thumbnails', async () => {
    const sequence = heifSequence({ thumbnail: true })
    sequence.writeUInt32BE(1, sequence.lastIndexOf('tkhd') + 16)
    const image = await Image.open(sequence, { resolutionLevel: 1 })
    await expect(image.metadata()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it.each([
    ['tref', box('tref', box('auxl', 1))],
    ['thmb', box('thmb', 999)],
    ['edts', box('edts', box('elst', 0, 1, 100, 0, 65536))],
  ] as const)('rejects conflicting %s boxes on a thumbnail track', async (type, extra) => {
    const input = heifSequence({ thumbnail: true, plays: 2 })
    const start = input.lastIndexOf(type) - 4
    const end = start + input.readUInt32BE(start)
    const parents = type === 'thmb' ? ['moov', 'trak', 'tref'] : ['moov', 'trak']
    for (const parent of parents) {
      const offset = input.lastIndexOf(parent) - 4
      input.writeUInt32BE(input.readUInt32BE(offset) + extra.length, offset)
    }
    const sequence = Buffer.concat([input.subarray(0, end), extra, input.subarray(end)])
    await expect(apngResult(sequence, { resolutionLevel: 1 })).rejects.toMatchObject({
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

  it.each([
    {
      pocStep: 1,
      chainLength: 258,
      digest: 'b648460e97e5e80214226d66d7912157ad775ea32f65a30ce0e2796bbb0edf7e',
    },
    {
      pocStep: 64,
      chainLength: 6,
      digest: 'ffc3ac7e77d7ba4075239119843dee7e531d4848fe2a74bccfeaa00f849e866f',
    },
  ] as const)(
    'resolves a wrapped POC with step $pocStep on a seek and during playback',
    async ({ pocStep, chainLength, digest }) => {
      // The final picture requires POC 256, whose low bits match the IDR.
      const sequence = heifSequence({ prediction: 'chain', chainLength, pocStep })
      const image = await Image.open(sequence, { frame: chainLength - 1 })
      const pixels = await image.toRaw({ format: 'rgba8' })
      expect(createHash('sha256').update(pixels.data).digest('hex')).toBe(
        'df894663e850afa3619ed3d3825d9d1c6520f15fcd76aac25c4407c405fa8cfe',
      )
      const decoder = await experimentalHeicCodec.createAnimationDecoder?.(
        new HostileSource(sequence),
        defaultImageLimits,
      )
      if (!decoder) throw new Error('Missing HEIC animation decoder')
      const playback = createHash('sha256')
      for await (const frame of decoder.frames()) {
        for await (const block of frame.decode()) playback.update(block.data)
      }
      expect(playback.digest('hex')).toBe(digest)
    },
  )

  it('stops reconstructing a chain when a frame read is cancelled', async () => {
    const input = heifSequence({ prediction: 'chain', chainLength: 32 })
    const start = Buffer.from(input).indexOf('mdat') + 4
    const end = Buffer.from(input).indexOf('moov') - 4
    const controller = new AbortController()
    const reason = new Error('cancel seek')
    let reads = 0
    const source = {
      size: input.length,
      async read(offset: number, length: number) {
        if (offset >= start && offset < end && ++reads === 3) controller.abort(reason)
        return input.subarray(offset, offset + length)
      },
    }
    await expect(
      experimentalHeicCodec.createDecoder?.(source, defaultImageLimits, {
        frame: 31,
        signal: controller.signal,
      }),
    ).rejects.toBe(reason)
    expect(reads).toBeLessThan(6)
  })

  it('bounds repeated reconstruction of a P chain presented in reverse', async () => {
    const chainLength = 32
    // Add twice the remaining decode time to present the last sample first.
    const offsets = Array.from({ length: chainLength }, (_, i) => (chainLength - 1 - i) * 18000)
    const sequence = heifSequence({
      prediction: 'chain',
      chainLength,
      composition: { version: 0, offsets },
    })
    const limits = { maxAnimationPixels: chainLength * 32 * 32 }
    await expect(apngResult(sequence, { limits })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(apngResult(sequence)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
})
