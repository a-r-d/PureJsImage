import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { predictAv1InterPlane, predictAv1WarpPlane } from '../src/codecs/av1-inter-predict.ts'

import { Image } from './image-library.ts'

// FFmpeg 7.1.5, full-range yuv420p / yuv422p10le / yuv444p12le,
// 64x64 at 4 fps, 2 frames. -c:v libaom-av1 -g 20 -cpu-used 2
// -lag-in-frames 0 -crf 0 -enable-intrabc 0 -enable-global-motion 0
// -color_range pc -loop 1. The second frame has a four-byte tile with
// no residual. libdav1d and libaom-av1 agree on these raw hashes (-map 0:1).
it.each([
  [8, 1, 1, '4554369cfc9f4bbdceedcaf19e1635bc6ef096e0b55f4f403d532ed66867d2a0'],
  [10, 1, 0, 'c3b305437193ef917ae1762c427c8e2caad085729758c7bbf788618a0335be1f'],
  [12, 0, 0, '5858809414040ffe51e32fda351e3f2bdc53e4a3b26bfb03e44059d7253395e1'],
] as const)(
  'matches dav1d and libaom for a %i-bit diagonal half-pixel shift',
  (depth, sx, sy, hash) => {
    const frameSize = 4096 + 2 * (64 >> sx) * (64 >> sy)
    const samples = depth === 8 ? new Uint8Array(2 * frameSize) : new Uint16Array(2 * frameSize)
    let offset = 0
    for (let plane = 0; plane < 3; plane++) {
      const shiftX = plane ? sx : 0
      const shiftY = plane ? sy : 0
      const width = 64 >> shiftX
      const height = 64 >> shiftY
      const end = offset + width * height
      const reference = samples.subarray(offset, end)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const value =
            127 +
            36 * Math.cos(x / 2 + plane) +
            30 * Math.sin(y / 2) +
            30 * Math.cos((x + y) / 4) +
            22 * Math.sin((y - x) / 3)
          reference[y * width + x] = Math.round(value * 2 ** (depth - 8))
        }
      }
      const dest = {
        width,
        height,
        stride: width,
        data: samples.subarray(frameSize + offset, frameSize + end),
      }
      predictAv1InterPlane(
        dest,
        reference,
        width,
        width,
        height,
        0,
        0,
        width,
        height,
        4,
        -4,
        shiftX,
        shiftY,
        0,
        0,
        depth,
      )
      offset = end
    }
    expect(createHash('sha256').update(samples).digest('hex')).toBe(hash)
  },
)

// Use the 8-bit luma pattern above for the half-pixel shift. The second
// fixture uses -cpu-used 5 and samples the pattern at x' = x + y/16,
// y' = y - x'/16 in frame 1, producing 52 locally warped blocks.
// FFmpeg -c:v libaom-av1 or libdav1d -map 0:1 -pix_fmt rgba -f framehash -
it.each([
  ['half-pixel', '3fa2c55d638f7c98c2602fb148c9be112c9e188fe0fd13649fa60c87623668a7'],
  ['rotation', 'e7b3c7060d930d8907e382c04831b64a589dbe3cdbddadadf41f270ede2ce766'],
] as const)('decodes %s motion when seeking to a dependent AVIF frame', async (name, hash) => {
  const input = readFileSync(`test-fixtures/avif/${name}-motion.avif`)
  const image = await Image.open(input, { frame: 1 })
  const { data } = await image.toRaw()
  expect(createHash('sha256').update(data).digest('hex')).toBe(hash)
})

it('replicates visible reference edges for integer motion and preserves destination padding', () => {
  const source = Uint8Array.of(1, 2, 3, 99, 4, 5, 6, 99)
  const dest = { width: 3, height: 2, stride: 4, data: new Uint8Array(8).fill(22) }
  predictAv1InterPlane(dest, source, 4, 3, 2, 0, 0, 4, 4, -8, 8, 0, 0, 4, 4, 8)
  expect(dest.data).toEqual(Uint8Array.of(4, 4, 5, 22, 4, 4, 5, 22))
})

it.each([
  [0, [0, 151, 151, 0]],
  [1, [24, 104, 104, 24]],
  [2, [0, 151, 151, 0]],
  [3, [0, 128, 128, 0]],
] as const)(
  'selects the four-sample kernel for filter %i on a small chroma block',
  (filter, expected) => {
    const source = Uint8Array.of(0, 0, 255, 0, 0)
    const dest = { width: 4, height: 4, stride: 4, data: new Uint8Array(16) }
    // A full luma pixel is half a sample in subsampled chroma.
    predictAv1InterPlane(dest, source, 5, 5, 1, 0, 0, 4, 4, 8, 0, 1, 1, filter, 4, 8)
    expect(Array.from(dest.data.subarray(0, 4))).toEqual(expected)
  },
)

it('keeps translated pixels identical when the decoder splits an inter block', () => {
  const reference = Uint16Array.from({ length: 24 * 16 }, (_, i) => (i * 193 + i * i) & 4095)
  const whole = { width: 24, height: 16, stride: 24, data: new Uint16Array(24 * 16) }
  const split = { ...whole, data: new Uint16Array(24 * 16) }
  for (let phase = 0; phase < 16; phase++) {
    const dx = phase - 11
    const dy = 19 - phase
    const fx = phase % 4
    const fy = 3 - fx
    predictAv1InterPlane(whole, reference, 24, 24, 16, 0, 0, 32, 16, dx, dy, 1, 1, fx, fy, 12)
    for (let y = 0; y < 16; y += 8)
      for (let x = 0; x < 24; x += 8) {
        predictAv1InterPlane(split, reference, 24, 24, 16, x, y, 8, 8, dx, dy, 1, 1, fx, fy, 12)
      }
    expect(split.data).toEqual(whole.data)
  }
})

it('rejects an unresolved switchable filter on a fractional axis', () => {
  const dest = { width: 8, height: 8, stride: 8, data: new Uint8Array(64) }
  expect(() =>
    predictAv1InterPlane(dest, new Uint8Array(64), 8, 8, 8, 0, 0, 8, 8, 0, 1, 0, 0, 0, 4, 8),
  ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
})

it('applies the warped filter even with identity projection', () => {
  const reference = new Uint8Array(64)
  reference[36] = 255
  const dest = { width: 8, height: 8, stride: 8, data: new Uint8Array(64) }
  const identity = {
    params: Int32Array.of(0, 0, 65536, 0, 0, 65536),
    alpha: 0,
    beta: 0,
    gamma: 0,
    delta: 0,
  }
  predictAv1WarpPlane(dest, reference, 8, 8, 8, 0, 0, 8, 8, 0, 0, 8, identity)
  // Warped_Filters[64] has nonzero taps 127, 1 on both axes.
  const expected = new Uint8Array(64)
  expected[36] = 251
  expected[35] = 2
  expected[28] = 2
  expect(dest.data).toEqual(expected)
  expect(() =>
    predictAv1WarpPlane(dest, reference, 8, 8, 8, 0, 0, 8, 8, 0, 0, 8, {
      ...identity,
      alpha: 16384,
    }),
  ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
})

it('keeps warped chroma samples identical across section boundaries and clipped edges', () => {
  const reference = Uint16Array.from({ length: 21 * 17 }, (_, i) => (i * 193 + i * i) & 4095)
  const whole = { width: 19, height: 17, stride: 21, data: new Uint16Array(21 * 17) }
  const split = { ...whole, data: new Uint16Array(21 * 17) }
  const shear = {
    params: Int32Array.of(32768, -16384, 65536, 1024, 0, 65536),
    alpha: 0,
    beta: 1024,
    gamma: 0,
    delta: 0,
  }
  predictAv1WarpPlane(whole, reference, 21, 19, 17, 0, 0, 32, 32, 1, 1, 12, shear)
  for (let y = 0; y < 17; y += 8)
    for (let x = 0; x < 19; x += 8)
      predictAv1WarpPlane(split, reference, 21, 19, 17, x, y, 8, 8, 1, 1, 12, shear)
  expect(split.data).toEqual(whole.data)
})
