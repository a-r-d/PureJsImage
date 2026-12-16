import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { av1ToRgba, decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { parseCodedImageFrame } from '../src/codecs/avif-decode.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

// FFmpeg 7.1.5 libaom-av1 -threads 1 -cpu-used 4 -still-picture 1.
// Y=x+2*y+8, U=32+Y/2, V=212-0.6*Y, scaled by 2^(depth-8) before
// truncation. For 422, take every other chroma sample starting at x=0.
// Native y4m plane hashes match both avifdec -c dav1d and -c aom.
it.each([
  // 40x40 yuv444p -crf 32
  [8, '9fe959a9b4a94d911aad62f8289aedd3a038a4634c131bf32e2949f27cd391bc'],
  // 56x56 yuv444p10le -crf 16
  [10, '06c513531076443993ed18c44b5eaca4d0b6783075a92e92988f447c3021d5bb'],
  // 56x56 yuv422p12le -crf 16
  [12, 'cd3da828c02d350838f9b79e2b1a6ccff8010ef05e1e8e694faddc567e45db9a'],
] as const)(
  'predicts %i-bit chroma from complete luma transforms at both frame edges',
  async (depth, expected) => {
    const bytes = readFileSync(`test-fixtures/avif/cfl-edge-${depth}.avif`)
    const [item] = (await inspectAvifBitstreams(new MemorySource(bytes))).codedImages
    if (!item) throw new Error('Missing AVIF color item')
    const frame = decodeRestrictedAv1Intra(
      item.sequence,
      parseCodedImageFrame(item, defaultImageLimits),
    )
    expect(createHash('sha256').update(frame.y).update(frame.u).update(frame.v).digest('hex')).toBe(
      expected,
    )
    const image = await Image.open(bytes)
    expect((await image.toRaw()).data).toEqual(av1ToRgba(item.sequence, frame))
  },
)
