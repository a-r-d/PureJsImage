import { expect, it } from 'vitest'
import { createPngAnimationEncoder } from '../src/codecs/png-animation-encode.ts'
import { createPngEncoder } from '../src/codecs/png-encode.ts'
import { ditherSearch, nearest } from '../src/codecs/png-palette-search.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'

it('matches full search at fractional points, cell faces and outside the grid', () => {
  let seed = 123
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2 ** 24
  }
  for (const size of [33, 63, 128, 255, 256]) {
    for (const opaque of [false, true]) {
      const start = size % 2
      const centers = Float64Array.from({ length: size * 4 }, (_, i) =>
        opaque && i % 4 === 3 ? 255 : random(),
      )
      centers.copyWithin(8, 4, 8)
      const search = ditherSearch(centers, start, new Uint8Array(65536), 8192, 18432)
      if (!search) throw new Error('Expected indexed lookup')
      for (let i = 0; i < 12000; i++) {
        const r = i % 3 ? random() : 32 * (i % 9)
        const g = i % 5 ? random() : 16 * (i % 17)
        const b = i % 7 ? random() : -0.01
        const a = opaque ? 255 : i % 11 ? random() : 64 * (i % 5)
        const expected = nearest(centers, start, r, g, b, a)
        if (search(r, g, b, a) !== expected)
          throw new Error(`Mismatch at ${size}, ${i}: ${r},${g},${b},${a}`)
      }
    }
  }
})

it('keeps the first eligible tie, all 256 candidates and exact boundary decisions', () => {
  const centers = new Float64Array(256 * 4).fill(128)
  const search = ditherSearch(centers, 0, new Uint8Array(65536), 8192, 18432)
  expect(search?.(128, 128, 128, 128)).toBe(0)
  centers[4] = 127
  for (let i = 2; i < 256; i++) centers[i * 4] = 129
  // The reserved transparent entry would otherwise win. The second cell
  // cannot fit in this deliberately short pool and must use the full scan.
  const limited = ditherSearch(centers, 1, new Uint8Array(255), 8192, 18432)
  expect(limited?.(128, 128, 128, 128)).toBe(1)
  expect(limited?.(128 + 1e-12, 128, 128, 128)).toBe(2)
  expect(limited?.(127.999999999999, 128, 128, 128)).toBe(1)
  expect(limited?.(255, 128, 128, 128)).toBe(2)
  expect(ditherSearch(centers, 0, new Uint8Array(65536), 8192, 18431)).toBeUndefined()
  expect(ditherSearch(centers, 0, new Uint8Array(65536), 8191, 18432)).toBeUndefined()
})

it.each(['gray8', 'rgb8', 'rgba8'] as const)(
  'matches a minimum-budget full scan for %s PNG and APNG',
  async (pixelFormat) => {
    const width = 131,
      height = 73
    const channels = pixelFormat === 'gray8' ? 1 : pixelFormat === 'rgb8' ? 3 : 4
    const stride = width * channels
    const data = Uint8Array.from({ length: stride * height }, (_, i) => i * 71 + (i >>> 7))
    for (const frames of [1, 3]) {
      const required =
        4 * 1024 * 1024 +
        data.length * frames +
        frames * 8 +
        width * 32 +
        (width + 2) * 32 +
        (frames > 1 ? width * height : 0)
      const encode = async (maxWorkingBytes: number) => {
        const sink = new Uint8ArraySink()
        const request = {
          width,
          height,
          pixelFormat,
          runtime: nodeRuntime,
          options: { quantize: { colors: 67, dither: 0.5, maxWorkingBytes } },
        }
        const animation =
          frames > 1
            ? await createPngAnimationEncoder(sink, { ...request, frameCount: frames })
            : undefined
        for (let i = 0; i < frames; i++) {
          const frame = animation
            ? await animation.frame({ durationMs: 50 })
            : await createPngEncoder(sink, request)
          await frame.write({
            x: 0,
            y: 0,
            width,
            height,
            stride,
            format: pixelFormat,
            data: i === 1 ? data.slice().reverse() : data,
          })
          await frame.finish()
        }
        await animation?.finish()
        return Buffer.from(sink.toUint8Array())
      }
      expect((await encode(required + 18432)).equals(await encode(required))).toBe(true)
    }
  },
)
