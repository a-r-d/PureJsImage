import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'

import {
  avifCommonPhotoSyntaxFixturePath,
  avifCommonPhotoSyntaxFixtures,
} from '../benchmark/avif/common-photo-syntax-fixtures.ts'
import {
  avifNonstillSequenceFixture,
  avifNonstillSequenceFixturePath,
} from '../benchmark/avif/nonstill-sequence-fixture.ts'
import {
  avifStillPictureEntropyFixturePath,
  avifStillPictureEntropyFixtures,
} from '../benchmark/avif/still-picture-entropy-fixtures.ts'
import { av1ObuType } from '../src/codecs/av1.ts'
import { parseAv1Frame } from '../src/codecs/av1-frame.ts'
import { type Av1DecodedFrame, decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { parseCodedImageFrame } from '../src/codecs/avif-decode.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

// FFmpeg 7.1.5, libaom 3.12.1. The native YUV hash below matches both
// ffmpeg -c:v libdav1d and ffmpeg -c:v libaom-av1 with -f rawvideo -pix_fmt yuv420p.
// ffmpeg -f lavfi -i 'nullsrc=size=32x32:rate=30,geq=lum=X*4+Y*3+16:cb=128:cr=128' \
//   -frames:v 1 -c:v libaom-av1 -still-picture 0 -error-resilience default \
//   -aom-params timing-info=model timing-frame-id.avif
// The equal-interval variant sets one tick per picture and omits both optional
// frame timestamps. It uses the same tile bytes and has the same oracle hashes.
const timingFixture = new URL('../test-fixtures/avif/timing-frame-id.avif', import.meta.url)
const equalTimingFixture = new URL('timing-equal-frame-id.avif', timingFixture)
// The layered variant adds a white key frame at spatial ID 1. Operating point 0
// covers both layers (0x301), point 1 covers only the gradient (0x101). The base
// frame carries two buffer removal times, the white frame one. Native hashes
// use libdav1d -oppoint 0/1. RGBA hashes match @jsquash/avif 2.1.1.
const layeredTimingFixture = new URL('timing-operating-points.avif', timingFixture)
const gradientHashes = {
  native: '2ac3a5a7ad31510a9218b850e6af1aa16fc25965dcf678b501bbd06b7ed24e8d',
  rgba: 'bad26ef17443cbf500099e890ef0bba05041420f63d88746826d2356181e3489',
}
const whiteHashes = {
  native: 'ef59c5892873e3b4f0e3bb7965651754573a44d269b901bb35f92192748e01dd',
  rgba: 'f47a8ec3e9aff2318d896942282ad4fe37d6391c82914f54a5da8a37de1300c6',
}

const visibleYuvSha256 = (frame: Av1DecodedFrame): string => {
  const hash = createHash('sha256')
  for (let row = 0; row < frame.height; row += 1) {
    hash.update(frame.y.subarray(row * frame.yStride, row * frame.yStride + frame.width))
  }
  for (const plane of [frame.u, frame.v]) {
    for (let row = 0; row < frame.chromaHeight; row += 1) {
      hash.update(
        plane.subarray(row * frame.chromaStride, row * frame.chromaStride + frame.chromaWidth),
      )
    }
  }
  return hash.digest('hex')
}

describe('AVIF entropy decode', () => {
  it.each([
    { file: timingFixture, presentationBits: 10, point: undefined, expected: gradientHashes },
    { file: equalTimingFixture, presentationBits: 0, point: undefined, expected: gradientHashes },
    { file: layeredTimingFixture, presentationBits: 10, point: 1, expected: gradientHashes },
    { file: layeredTimingFixture, presentationBits: 10, point: 0, expected: whiteHashes },
  ])(
    'decodes a key frame with a frame ID, $presentationBits presentation time bits and a1op=$point',
    async ({ file, presentationBits, point, expected }) => {
      const input = await readFile(file)
      if (point !== undefined) input[input.indexOf('a1op') + 4] = point
      const inspection = await inspectAvifBitstreams(new MemorySource(input))
      const coded = inspection.codedImages[0]
      if (!coded) throw new Error('Timing fixture has no coded item')
      expect(coded.sequence).toMatchObject({
        reducedStillPictureHeader: false,
        framePresentationTimeBits: presentationBits,
        bufferRemovalTimeBits: 10,
        frameIdBits: 15,
      })
      const frame = parseCodedImageFrame(coded, defaultImageLimits)
      expect(visibleYuvSha256(decodeRestrictedAv1Intra(coded.sequence, frame))).toBe(
        expected.native,
      )
      const output = PNG.sync.read(await (await Image.open(input)).png().toBuffer())
      expect(createHash('sha256').update(output.data).digest('hex')).toBe(expected.rgba)
    },
  )

  it('rejects an a1op selection outside the declared operating points', async () => {
    const input = await readFile(layeredTimingFixture)
    input[input.indexOf('a1op') + 4] = 2
    await expect((await Image.open(input)).png().toBuffer()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'AVIF item 1 selects a missing AV1 operating point',
    })
  })

  it.each([
    { field: 'display tick', offset: 4, value: 0 },
    { field: 'time scale', offset: 8, value: 1 },
    { field: 'decoding tick', offset: 13, value: 2 },
    { field: 'frame ID length', offset: 25, value: 0xf0 },
  ])('rejects an invalid $field before decoding tiles', async ({ offset, value }) => {
    const input = await readFile(timingFixture)
    // The sequence header OBU has a one-byte header and a one-byte size.
    input[input.indexOf('mdat') + 6 + offset] = value
    await expect((await Image.open(input)).png().toBuffer()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('still rejects inter frames with decoder-model timing', async () => {
    const input = await readFile(timingFixture)
    const frameStart = input.indexOf('mdat') + 4 + 32 + 2
    input[frameStart] = 0x30 // show_existing_frame=0, frame_type=INTER, show_frame=1
    await expect((await Image.open(input)).png().toBuffer()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('decodes a non-still sequence header containing one shown key frame', async () => {
    const fixture = avifNonstillSequenceFixture
    const input = await readFile(avifNonstillSequenceFixturePath)
    const metadata = await (await Image.open(input)).metadata()
    const inspection = await inspectAvifBitstreams(new MemorySource(input))
    const coded = inspection.codedImages.find((image) => image.role === 'color')
    if (!coded) throw new Error('Non-still sequence fixture has no color item')
    const output = PNG.sync.read(await (await Image.open(input)).png().toBuffer())

    expect(createHash('sha256').update(input).digest('hex')).toBe(fixture.fileSha256)
    expect(coded.sequence).toMatchObject({
      stillPicture: false,
      reducedStillPictureHeader: false,
    })
    expect(metadata).toMatchObject({
      bitDepth: 8,
      chromaSubsampling: '420',
      frames: 1,
      height: fixture.height,
      width: fixture.width,
    })
    expect([output.width, output.height]).toEqual([fixture.width, fixture.height])
    expect(createHash('sha256').update(output.data).digest('hex')).toBe(fixture.decodedRgbaSha256)
  }, 20_000)

  it.each(avifCommonPhotoSyntaxFixtures)(
    'matches native YUV for mixed prediction and transform sizes in $file',
    async (fixture) => {
      const input = await readFile(avifCommonPhotoSyntaxFixturePath(fixture))
      const inspection = await inspectAvifBitstreams(new MemorySource(input))
      const coded = inspection.codedImages.find((image) => image.role === 'color')
      if (!coded) throw new Error(`${fixture.file} has no color item`)
      const frame = parseCodedImageFrame(coded, defaultImageLimits)
      const decoded = decodeRestrictedAv1Intra(coded.sequence, frame)

      // Compare before chroma resampling and RGB clamping can hide residual errors.
      expect(visibleYuvSha256(decoded)).toBe(fixture.nativeYuvSha256)
    },
    20_000,
  )

  it.each(avifStillPictureEntropyFixtures)(
    'decodes $file through AV1 still-picture entropy termination',
    async (fixture) => {
      const input = new Uint8Array(await readFile(avifStillPictureEntropyFixturePath(fixture)))
      const inspection = await inspectAvifBitstreams(new MemorySource(input))
      const coded = inspection.codedImages.find((image) => image.role === 'color')
      const frameObu = coded?.obus.find((obu) => obu.type === av1ObuType.frame)
      if (!coded || !frameObu) throw new Error(`${fixture.file} has no color frame OBU`)
      const frame = parseAv1Frame(coded.sequence, frameObu.payload)
      const decoded = decodeRestrictedAv1Intra(coded.sequence, frame)
      const output = PNG.sync.read(await (await Image.open(input)).png().toBuffer())

      expect(createHash('sha256').update(input).digest('hex')).toBe(fixture.fileSha256)
      expect(frame.header.allowIntrabc).toBe(fixture.allowIntrabc)
      expect([decoded.width, decoded.height]).toEqual([fixture.width, fixture.height])
      expect(visibleYuvSha256(decoded)).toBe(fixture.nativeYuvSha256)
      expect([output.width, output.height]).toEqual([fixture.width, fixture.height])
      expect(createHash('sha256').update(output.data).digest('hex')).toBe(fixture.rgbaSha256)
    },
    20_000,
  )
})
