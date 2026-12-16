import { expect, it } from 'vitest'
import { decodeJpegCoefficientImage } from '../src/codecs/jpeg-baseline.ts'

// Evaluate the two cosine sums independently, preserving frequency order.
// The full-resolution path must round the same way even at half-byte ties.
function referenceBlock(coefficients: Int16Array, table: Int32Array) {
  const basis = (k: number, x: number) =>
    0.5 * (k === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * x + 1) * k * Math.PI) / 16)
  const pixels = new Uint8Array(64)
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let value = 0
      for (let v = 0; v < 8; v++) {
        let sum = 0
        for (let u = 0; u < 8; u++) {
          const i = 8 * v + u
          sum += (coefficients[i] ?? 0) * (table[i] ?? 0) * basis(u, x)
        }
        value += sum * basis(v, y)
      }
      pixels[8 * y + x] = Math.max(0, Math.min(255, Math.floor(value + 128 + 0.5)))
    }
  }
  return pixels
}

it('matches full JPEG reconstruction at every frequency, including ties and saturation', async () => {
  const width = 64
  const height = 80
  const quantization = Int32Array.from({ length: 64 }, (_, i) => 1 + (i % 4))
  const coefficients = new Int16Array(width * height)
  const expected = new Uint8Array(width * height * 3)
  for (let i = 0; i < 80; i++) {
    const block = coefficients.subarray(64 * i, 64 * (i + 1))
    if (i < 64) block[i] = i % 2 ? -383 : 383
    else if (i === 64) {
      // The (4,4) basis lands on opposite sides of a half tie in binary64.
      block[0] = -1019
      block[36] = -1023
    } else if (i === 65) {
      block[63] = 32767
      block[0] = -32768
    } else {
      for (let j = 0; j < 64; j++) block[j] = ((j * (i + 11) + i) % 73) - 36
    }
    const pixels = referenceBlock(block, quantization)
    for (let y = 0; y < 8; y++) {
      const start = ((i >> 3) * 8 + y) * width + (i % 8) * 8
      for (let x = 0; x < 8; x++) {
        const offset = (start + x) * 3
        expected.fill(pixels[y * 8 + x] ?? 0, offset, offset + 3)
      }
    }
  }
  const component = {
    horizontalSampling: 1,
    verticalSampling: 1,
    blocksPerLineForMcu: 8,
    coefficients,
    quantization,
  }
  const jpeg = {
    width,
    height,
    components: [component],
    colorTransform: 'gray' as const,
    maximumHorizontalSampling: 1,
    maximumVerticalSampling: 1,
    mcusPerLine: 8,
    mcusPerColumn: 10,
  }
  const actual = new Uint8Array(expected.length)
  for await (const block of decodeJpegCoefficientImage(jpeg, { x: 0, y: 0, width, height })) {
    actual.set(block.data.subarray(0, block.height * block.stride), block.y * block.stride)
    block.release?.()
  }
  expect(actual).toEqual(expected)
})
