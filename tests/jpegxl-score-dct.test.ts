import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { forwardJpegXlLibjxlTransform } from '../src/codecs/jpegxl-libjxl-transforms.ts'
import { forwardScoreDct, inverseScoreDct } from '../src/codecs/jpegxl-score-dct.ts'
import { inverseJpegXlTransform } from '../src/codecs/jpegxl-vardct-render.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'

it('round-trips JPEG XL DCT2 blocks with reused scratch and preserves the coefficients', () => {
  const pixels = new Float32Array(64)
  const output = new Float32Array(64)
  const scratch = new Float64Array(64)
  const coefficients = new Float64Array(64)
  const active = new Uint16Array(8)
  for (let block = 0; block < 4; block++) {
    for (let i = 0; i < 64; i++) pixels[i] = ((i * 67 + block * i * i) % 251) - 125
    forwardJpegXlLibjxlTransform(2, pixels, scratch, coefficients, scratch)
    const original = coefficients.slice()
    scratch.fill(NaN)
    inverseJpegXlTransform(2, coefficients, scratch, output, active)
    expect(output).toEqual(pixels)
    expect(coefficients).toEqual(original)
  }
})

for (const [strategy, width, height] of [
  [0, 8, 8],
  [4, 16, 16],
  [5, 32, 32],
  [6, 8, 16],
  [7, 16, 8],
  [10, 16, 32],
  [11, 32, 16],
] as const) {
  it(`matches the JPEG XL ${width}x${height} writer basis and decoder layout`, () => {
    const n = width * height
    const x = new Float32Array(n),
      pixels = new Float32Array(n),
      reference = new Float32Array(n)
    const t = new Float64Array(n),
      pairs = new Float64Array(64),
      a = new Float64Array(n),
      b = new Float64Array(n)
    const active = new Uint16Array(n)
    let forwardError = 0,
      inverseError = 0,
      roundTripError = 0
    for (let k = 0; k <= n; k++) {
      x.fill(0)
      if (k < n) x[k] = 1
      else for (let i = 0; i < n; i++) x[i] = Math.sin(i * 3.7)
      forwardJpegXlLibjxlTransform(strategy, x, t, a, pairs)
      forwardScoreDct(width, height, x, t, b, pairs)
      inverseScoreDct(width, height, b, t, pixels, pairs)
      for (let i = 0; i < n; i++) {
        forwardError = Math.max(forwardError, Math.abs((a[i] ?? 0) - (b[i] ?? 0)))
        roundTripError = Math.max(roundTripError, Math.abs((pixels[i] ?? 0) - (x[i] ?? 0)))
      }
      a.set(x)
      inverseJpegXlTransform(strategy, a, t, reference, active)
      inverseScoreDct(width, height, a, t, pixels, pairs)
      for (let i = 0; i < n; i++)
        inverseError = Math.max(inverseError, Math.abs((pixels[i] ?? 0) - (reference[i] ?? 0)))
    }
    expect(forwardError).toBeLessThan(1e-12)
    expect(roundTripError).toBeLessThan(1e-6)
    expect(inverseError).toBeLessThan(1e-5)
  })
}

// Complete public streams and managed peaks captured at 39d866bd. The tight
// budgets require the two-pass schedule, including on the partial second group.
for (const [width, height, distance, limit, sha] of [
  [256, 256, 3, 761347, '8cd1241b5c44736e840eb26dcc0017b10801381c76f3e965e17d06611fc4569a'],
  [269, 137, 1, 464229, '40b9c9331238072af84a2c65b6d99f341e8ea4420cc1b98c8f82d3f43dede145'],
  [269, 137, 3, 488658, 'dfff564aebfb5bde0a973199178b2b58aecdd29c77a436b723fa4d1d02b219a4'],
] as const) {
  it(`preserves ${width}x${height} JPEG XL bytes at distance ${distance} within the original memory limit`, async () => {
    let seed = 953
    const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const p = Math.floor(i / 3)
      return (((p % width) + 2 * Math.floor(p / width)) % 174) + (seed >>> 27) + (i % 3) * 20
    })
    for (const maxWorkingBytes of [limit, defaultImageLimits.maxDecodedBytes]) {
      const sink = new Uint8ArraySink()
      const encoder = await jpegxlCodec.createEncoder?.(sink, {
        width,
        height,
        pixelFormat: 'rgb8',
        colorSemantics: {
          family: 'rgb',
          primaries: 'srgb',
          transfer: { kind: 'srgb' },
          matrix: 'identity',
          range: 'full',
          alpha: 'none',
          provenance: 'assumed-default',
          renderingIntent: 'relative',
        },
        options: { mode: 'lossy', distance, effort: 7, container: false, maxWorkingBytes },
        limits: defaultImageLimits,
      })
      if (!encoder) throw new Error('Missing JPEG XL encoder')
      await encoder.write({ x: 0, y: 0, width, height, stride: width * 3, format: 'rgb8', data })
      await encoder.finish()
      expect(createHash('sha256').update(sink.toUint8Array()).digest('hex')).toBe(sha)
      expect('managedLiveBytes' in encoder && encoder.managedLiveBytes).toBe(0)
      expect('managedPeakBytes' in encoder && encoder.managedPeakBytes).toBeLessThanOrEqual(
        Math.min(maxWorkingBytes, limit + 39_000),
      )
    }
  })
}
