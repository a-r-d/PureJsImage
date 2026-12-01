import { invalidInput } from './errors.ts'
import type { SharpenOptions } from './pipeline.ts'
import {
  type PixelBlock,
  type PixelFormat,
  pixelStorage,
  filterPixelRows,
  type PixelRowFilter,
} from './pixel.ts'

// Blur the low byte of each 16-bit lane. Q11 weights for sigma one are
// [9,111,496,816,496,111,9]. Dividing by eight leaves the safe Q8 sum
// [1,14,62,102,62,14,1] plus (far - next) / 8. Bias before shifting so
// neither lane borrows from the other. Both lanes round independently.
// On byte input, changing the 2D weights moves the sum by at most 0.254.
// Rounding the first axis adds at most 0.5, so the final bytes differ by at most one.
const packedPair = (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
): number => {
  const mask = 0xff00ff
  const far = (a & mask) + (g & mask)
  const next = (b & mask) + (f & mask)
  const near = (c & mask) + (e & mask)
  const correction = ((0x02000200 + far - next) >>> 3) & 0x007f007f
  return ((far + 14 * next + 62 * near + 102 * (d & mask) + correction + 0x00400040) >>> 8) & mask
}

const blurSeven = (
  taps: readonly DataView[],
  target: DataView,
  offset: number,
  length: number,
  center?: DataView,
  alpha = 0,
): void => {
  const [a, b, c, d, e, f, g] = taps
  if (!a || !b || !c || !d || !e || !f || !g) throw invalidInput('Missing sharpen taps')
  for (let i = 0; i < length; i += 4) {
    const p0 = a.getUint32(i, true)
    const p1 = b.getUint32(i, true)
    const p2 = c.getUint32(i, true)
    const p3 = d.getUint32(i, true)
    const p4 = e.getUint32(i, true)
    const p5 = f.getUint32(i, true)
    const p6 = g.getUint32(i, true)
    const low = packedPair(p0, p1, p2, p3, p4, p5, p6)
    const high = packedPair(p0 >>> 8, p1 >>> 8, p2 >>> 8, p3 >>> 8, p4 >>> 8, p5 >>> 8, p6 >>> 8)
    let word = low | (high << 8)
    if (center) {
      const pixel = center.getUint32(i, true)
      const sharpened = sharpenPair(pixel, low) | (sharpenPair(pixel >>> 8, high) << 8)
      word = (sharpened & ~alpha) | (pixel & alpha)
    }
    target.setUint32(offset + i, word, true)
  }
}

// Subtract the blurred byte from twice its source. Bias by 256 per lane:
// values in [256,511] keep their low byte, larger values saturate to 255.
const sharpenPair = (source: number, blur: number): number => {
  const value = 0x01000100 + 2 * (source & 0xff00ff) - (blur & 0xff00ff)
  return (value & (((value >>> 8) & 0x10001) * 255)) | (((value >>> 9) & 0x10001) * 255)
}

// Copy the first and last pixel into the halo once per row.
const extendEdges = (
  row: Uint8Array | Float64Array,
  pad: number,
  stride: number,
  channels: number,
): void => {
  for (let i = 0; i < pad; i++) {
    row[i] = Number(row[pad + (i % channels)])
    row[pad + stride + i] = Number(row[pad + stride - channels + (i % channels)])
  }
}

const createDefaultFilter = (
  stride: number,
  rowBytes: number,
  channels: number,
): PixelRowFilter => {
  const pad = 3 * channels
  const padded = new Uint8Array(rowBytes + 2 * pad)
  const intermediate = new DataView(padded.buffer)
  const horizontal = Array.from(
    { length: 7 },
    (_, k) => new DataView(padded.buffer, k * channels, rowBytes),
  )
  const alpha = channels === 4 ? 0xff000000 : 0
  return (taps, { view: center }, { view: output }, offset) => {
    blurSeven(taps, intermediate, pad, rowBytes)
    extendEdges(padded, pad, stride, channels)
    blurSeven(horizontal, output, offset, rowBytes, center, alpha)
  }
}

const createGaussianFilter = (
  stride: number,
  channels: number,
  radius: number,
  sigma: number,
  amount: number,
  threshold: number,
): PixelRowFilter => {
  const weights = Float64Array.from({ length: radius }, (_, k) =>
    Math.exp(-((k + 1) ** 2) / (2 * sigma * sigma)),
  )
  const middle = 1 / (1 + 2 * weights.reduce((sum, weight) => sum + weight, 0))
  for (let k = 0; k < radius; k++) weights[k] = Number(weights[k]) * middle
  const pad = radius * channels
  const blur = new Float64Array(stride + 2 * pad)
  return (taps, { view: center }, { view: output }, offset) => {
    for (let i = 0; i < stride; i++) blur[pad + i] = middle * center.getUint8(i)
    for (let k = 1; k <= radius; k++) {
      const above = taps[radius - k]
      const below = taps[radius + k]
      if (!above || !below) throw invalidInput('Missing sharpen row')
      const weight = Number(weights[k - 1])
      for (let i = 0; i < stride; i++) {
        blur[pad + i] = Number(blur[pad + i]) + weight * (above.getUint8(i) + below.getUint8(i))
      }
    }
    extendEdges(blur, pad, stride, channels)
    for (let i = 0; i < stride; i++) {
      const value = center.getUint8(i)
      let result = value
      if (channels !== 4 || (i & 3) !== 3) {
        const centerIndex = i + pad
        let sum = middle * Number(blur[centerIndex])
        for (let k = 1; k <= radius; k++) {
          const dx = k * channels
          sum +=
            Number(weights[k - 1]) *
            (Number(blur[centerIndex - dx]) + Number(blur[centerIndex + dx]))
        }
        const detail = value - sum
        if (Math.abs(detail) >= threshold)
          result = Math.max(0, Math.min(255, (value + amount * detail + 0.5) | 0))
      }
      output.setUint8(offset + i, result)
    }
  }
}

export async function* sharpenPixelBlocks(
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  { sigma, amount, threshold }: Required<SharpenOptions>,
  signal?: AbortSignal,
): AsyncGenerator<PixelBlock> {
  if (amount === 0 || threshold === 255) {
    yield* blocks
    return
  }
  const channels = pixelStorage(format).channels
  const stride = width * channels
  const radius = Math.ceil(3 * sigma)
  const filter =
    sigma === 1 && amount === 1 && threshold === 0
      ? createDefaultFilter(stride, Math.ceil(stride / 4) * 4, channels)
      : createGaussianFilter(stride, channels, radius, sigma, amount, threshold)
  yield* filterPixelRows(blocks, width, height, format, radius, filter, signal)
}
