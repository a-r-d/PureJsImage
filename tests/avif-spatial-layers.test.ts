import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  avifDependentLayerFixture,
  avifDependentLayerFixturePath,
  avifSelectedBaseLayerFixturePath,
} from '../benchmark/avif/dependent-layer-fixture.ts'
import { avifLayeredFixturePath } from '../benchmark/avif/layered-fixture.ts'
import { av1ObuType } from '../src/codecs/av1.ts'
import { parseAv1AnimationFrame } from '../src/codecs/av1-frame.ts'
import { predictAv1InterPlane, predictAv1ScaledPlane } from '../src/codecs/av1-inter-predict.ts'
import type { Av1AnimationReference } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { decodeAvifReference } from '../src/codecs/avif-track-decode.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

// Extract the item up to each complete a1lx boundary, prefix a temporal
// delimiter (12 00), and decode with FFmpeg 7.1.5. Both -c:v libdav1d
// and -c:v libaom-av1 -f obu -i prefix.obu -f rawvideo - agree.
it('matches native YUV at each of the three spatial resolutions', async () => {
  const data = readFileSync(avifDependentLayerFixturePath)
  const [item] = (await inspectAvifBitstreams(new MemorySource(data))).codedImages
  if (!item) throw new Error('Missing layered color item')
  const slots: (Av1AnimationReference | undefined)[] = []
  const hashes = []
  for (const obu of item.obus) {
    if (obu.type !== av1ObuType.frame) continue
    const frame = parseAv1AnimationFrame(
      item.sequence,
      [obu],
      slots.map((slot) => slot?.header),
    )
    if ('showExisting' in frame) throw new Error('Unexpected existing frame')
    const { decoded } = decodeAvifReference(item.sequence, frame, slots, item.payloadBytes, 4)
    hashes.push(
      createHash('sha256').update(decoded.y).update(decoded.u).update(decoded.v).digest('hex'),
    )
  }
  expect(hashes).toEqual([
    '475bbf6b5f2f4418ba27b883934a4f84d7f328300bac02b821aa2b04d7446327',
    '5f3727132e5adcaafc579046c82af1e89a30c9a3c701c756e12f2cab415d2bf0',
    '8917cb2b62c661c51c28e77df233079189d895a1cc5a3b2168baf420e1f18f5e',
  ])
})

const middleLayer = () => {
  const input = readFileSync(avifSelectedBaseLayerFixturePath)
  input.writeUInt16BE(1, input.indexOf('lsel') + 4)
  const ispe = input.indexOf('ispe')
  input.writeUInt32BE(608, ispe + 8)
  input.writeUInt32BE(416, ispe + 12)
  return input
}

it('applies image limits to the lower reference before reconstructing the selected frame', async () => {
  const input = middleLayer()
  // Toggle bit nine of frame_width_minus_1 in the key frame's payload.
  const key = input.indexOf('mdat') + 4 + 13 + 3
  input[key] = (input[key] ?? 0) | 1
  const image = await Image.open(input, { limits: { maxWidth: 608 } })
  await expect(image.toRaw()).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
    message: expect.stringMatching(/width 816 exceeds maxWidth 608/),
  })
})

it('selects the middle layer without decoding the larger frame', async () => {
  const input = middleLayer()
  // Preserve the third OBU's size and extension but invalidate its frame payload.
  const [base, middle] = avifDependentLayerFixture.layerSizes
  const last = input.indexOf('mdat') + 4 + base + middle
  input.fill(255, last + 5, last + 16)
  const image = await Image.open(input, {
    limits: { maxWidth: 608, maxHeight: 416, maxPixels: 608 * 416 },
  })
  const raw = await image.toRaw()
  expect([raw.width, raw.height]).toEqual([608, 416])
  expect(createHash('sha256').update(raw.data).digest('hex')).toBe(
    '91cb0a6cce401a15cfedaab9aa119d5916d6346276402eaac389d45927982b0a',
  )
})

it('selects all same-size quality layers for the 0xffff selector', async () => {
  const input = readFileSync(avifLayeredFixturePath)
  input.writeUInt16BE(0xffff, input.indexOf('lsel') + 4)
  const raw = await (await Image.open(input)).toRaw()
  expect(createHash('sha256').update(raw.data).digest('hex')).toBe(
    'a6981783a8d898f2e00aaf237a3241f2b1d04057751edde62720f5b1bb265234',
  )
})

it('rejects a repeated spatial identifier before processing enhancement tiles', async () => {
  const input = readFileSync(avifDependentLayerFixturePath)
  const middle = input.indexOf('mdat') + 4 + avifDependentLayerFixture.layerSizes[0]
  expect(input[middle + 1]).toBe(8)
  input[middle + 1] = 0
  await expect((await Image.open(input)).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringMatching(/increasing order/),
  })
})

it('rejects an oversized reference scale before reconstruction', async () => {
  const input = readFileSync(avifDependentLayerFixturePath)
  // The key frame starts after the 13-byte sequence header and a three-byte
  // OBU header. Its 11-bit frame_width_minus_1 starts at payload bit six.
  const start = input.indexOf('mdat') + 4 + 13 + 3
  input[start] = (input[start] ?? 0) & 252
  input[start + 1] = 0
  input[start + 2] = (input[start + 2] ?? 0) & 127
  await expect((await Image.open(input)).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringMatching(/scale range/),
  })
})

it('reduces scaled prediction to ordinary interpolation at unit scale', () => {
  const reference = Uint16Array.from({ length: 24 * 16 }, (_, i) => (i * i + 179 * i) & 4095)
  const regular = { width: 24, height: 16, stride: 24, data: new Uint16Array(24 * 16) }
  const scaled = { ...regular, data: new Uint16Array(24 * 16) }
  for (let phase = 0; phase < 16; phase++) {
    const args = [
      reference,
      24,
      24,
      16,
      0,
      0,
      32,
      16,
      phase - 13,
      9 - phase,
      1,
      1,
      phase % 4,
      3 - (phase % 4),
      12,
    ] as const
    predictAv1InterPlane(regular, ...args)
    predictAv1ScaledPlane(scaled, ...args, 47, 31, 47, 31)
    expect(scaled.data).toEqual(regular.data)
  }
})
