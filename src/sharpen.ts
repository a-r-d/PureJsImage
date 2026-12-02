import { invalidInput } from './errors.ts'
import type { BlurOptions, SharpenOptions } from './pipeline.ts'
import {
  type PixelBlock,
  type PixelFormat,
  pixelStorage,
  orderedPixelBlocks,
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
  if (!a || !b || !c || !d || !e || !f || !g) throw invalidInput('Missing Gaussian taps')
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
  sharpen: boolean,
): PixelRowFilter => {
  const pad = 3 * channels
  const padded = new Uint8Array(rowBytes + 2 * pad)
  const intermediate = new DataView(padded.buffer)
  const horizontal = Array.from(
    { length: 7 },
    (_, k) => new DataView(padded.buffer, k * channels, rowBytes),
  )
  const alpha = channels === 4 ? 0xff000000 : 0
  const taps = new Array<DataView>(7)
  return (rowAt, { view: center }, { view: output }, offset, y) => {
    for (let k = 0; k < 7; k++) taps[k] = rowAt(y + k - 3).view
    blurSeven(taps, intermediate, pad, rowBytes)
    extendEdges(padded, pad, stride, channels)
    blurSeven(horizontal, output, offset, rowBytes, sharpen ? center : undefined, alpha)
    if (!sharpen && channels === 4) {
      for (let i = 3; i < stride; i += 4) output.setUint8(offset + i, center.getUint8(i))
    }
  }
}

// A double holds two independent 26-bit integers exactly. Each holds one
// sample from a different half of the same row, so both use the same taps.
// With Q15 weights and Q3 horizontal pixels, 255 * 8 * 32768 fits one lane.
const gaussianLane = 2 ** 26

const packGaussianRow = (source: Uint8Array, dest: Float64Array, half: number): void => {
  for (let i = 0; i < dest.length; i++)
    dest[i] = Number(source[i]) + gaussianLane * Number(source[half + i])
}

// Convert Q15 horizontal sums to Q3 pixels in each lane.
const roundGaussianRow = (row: Float64Array): void => {
  for (let i = 0; i < row.length; i++) {
    const value = Number(row[i])
    const lo = ((value & (gaussianLane - 1)) + 2048) >>> 12
    const hi = (Math.floor(value / gaussianLane) + 2048) >>> 12
    row[i] = lo + gaussianLane * hi
  }
}

// The second Q15 pass produces Q18 sums. Round each lane to its output byte.
const writeGaussianRow = (
  row: Float64Array,
  dest: Uint8Array,
  start: number,
  bytes: number,
): void => {
  const half = row.length
  for (let i = 0; i < bytes - half; i++) {
    const value = Number(row[i])
    dest[start + i] = ((value & (gaussianLane - 1)) + 131072) >>> 18
    dest[start + half + i] = (Math.floor(value / gaussianLane) + 131072) >>> 18
  }
  if (bytes % 2)
    dest[start + half - 1] = ((Number(row[half - 1]) & (gaussianLane - 1)) + 131072) >>> 18
}

const createGaussianFilter = (
  stride: number,
  channels: number,
  height: number,
  radius: number,
  sigma: number,
  amount: number | undefined,
  threshold: number,
): PixelRowFilter => {
  // Each sweep folds three symmetric tap pairs. Extra outer taps have zero weight.
  const pairCount = Math.ceil(radius / 3) * 3
  const packed = amount === undefined && channels !== 1
  // RGBA blur only convolves color. Its alpha comes from the center source row.
  const compactRgba = packed && channels === 4
  const colorChannels = compactRgba ? 3 : channels
  const colorBytes = compactRgba ? (stride / 4) * 3 : stride
  const length = packed ? Math.ceil(colorBytes / 2) : stride
  const gaussian = new Float64Array(pairCount + 1)
  let total = 0
  for (let k = 1; k <= radius; k++) {
    const weight = Math.exp(-(k * k) / (2 * sigma * sigma))
    gaussian[k] = weight
    total += weight
  }
  const normalizedCenter = 1 / (1 + 2 * total)
  const weights = packed ? new Int32Array(pairCount + 1) : gaussian
  let sideSum = 0
  for (let k = 1; k <= radius; k++) {
    const weight = Number(gaussian[k]) * normalizedCenter
    weights[k] = packed ? Math.round(weight * 32768) : weight
    sideSum += Number(weights[k])
  }
  // Assign the residual to the center so flat fields stay exact. For each axis,
  // coefficient rounding changes a byte by at most 255 * radius / 32768.
  // Both axes plus half a Q3 unit stay below 0.54 levels, even at radius 30.
  const middle = packed ? 32768 - 2 * sideSum : normalizedCenter
  if (channels === 1 && amount === undefined && radius <= 2) {
    // For three or five taps, finish the vertical sum in one row and write
    // the horizontal result directly. A second row ring costs more than the math.
    const row = new Float64Array(stride + 4)
    const near = Number(weights[1])
    const far = Number(weights[2])
    return (sourceAt, { data: center }, { data: output }, offset, y) => {
      const a = sourceAt(y - 1).data,
        b = sourceAt(y + 1).data
      const c = sourceAt(y - radius).data,
        d = sourceAt(y + radius).data
      for (let i = 0; i < stride; i++) {
        row[i + 2] =
          middle * Number(center[i]) +
          near * (Number(a[i]) + Number(b[i])) +
          far * (Number(c[i]) + Number(d[i]))
      }
      extendEdges(row, 2, stride, 1)
      for (let i = 0; i < stride; i++) {
        output[offset + i] = Math.round(
          middle * Number(row[i + 2]) +
            near * (Number(row[i + 1]) + Number(row[i + 3])) +
            far * (Number(row[i]) + Number(row[i + 4])),
        )
      }
    }
  }
  const pad = pairCount * colorChannels
  // The final spare byte is the unused upper lane when stride is odd.
  const sourceRow = packed ? new Uint8Array(colorBytes + 2 * pad + 1) : undefined
  const padded = new Float64Array(length + 2 * pad)
  const horizontal = Array.from({ length: 2 * pairCount + 1 }, (_, k) =>
    padded.subarray(k * colorChannels, k * colorChannels + length),
  )
  const ring = Array.from(
    { length: Math.min(height, 2 * radius + 1) },
    () => new Float64Array(length),
  )
  const rowAt = (y: number): Float64Array => {
    const row = ring[Math.min(height - 1, Math.max(0, y)) % ring.length]
    if (!row) throw invalidInput('Missing Gaussian row')
    return row
  }
  const middleRow = padded.subarray(pad, pad + length)
  const sum = new Float64Array(length)
  const vertical = new Array<Float64Array>(horizontal.length)
  const convolve = (rows: readonly Float64Array[], dest: Float64Array): void => {
    const center = rows[pairCount]
    if (!center) throw invalidInput('Missing Gaussian row')
    for (let k = 1; k <= pairCount; k += 3) {
      const previous = k === 1 ? center : dest
      const w0 = k === 1 ? middle : 1
      const a = rows[pairCount - k],
        b = rows[pairCount + k]
      const c = rows[pairCount - k - 1],
        d = rows[pairCount + k + 1]
      const e = rows[pairCount - k - 2],
        f = rows[pairCount + k + 2]
      if (!a || !b || !c || !d || !e || !f) throw invalidInput('Missing Gaussian row')
      const w1 = Number(weights[k]),
        w2 = Number(weights[k + 1]),
        w3 = Number(weights[k + 2])
      for (let i = 0; i < length; i++) {
        dest[i] =
          w0 * Number(previous[i]) +
          w1 * (Number(a[i]) + Number(b[i])) +
          w2 * (Number(c[i]) + Number(d[i])) +
          w3 * (Number(e[i]) + Number(f[i]))
      }
    }
  }
  let next = 0
  return (sourceAt, { data: center }, { data: output }, offset, y) => {
    while (next < height && next <= y + radius) {
      const source = sourceAt(next).data
      const row = rowAt(next++)
      if (sourceRow) {
        if (compactRgba) {
          for (let i = 0, j = pad; i < stride; i += 4) {
            sourceRow[j++] = Number(source[i])
            sourceRow[j++] = Number(source[i + 1])
            sourceRow[j++] = Number(source[i + 2])
          }
        } else sourceRow.set(source, pad)
        extendEdges(sourceRow, pad, colorBytes, colorChannels)
        packGaussianRow(sourceRow, padded, length)
        convolve(horizontal, row)
        roundGaussianRow(row)
      } else row.set(source.subarray(0, stride))
    }
    for (let k = -pairCount; k <= pairCount; k++)
      vertical[k + pairCount] = rowAt(y + Math.max(-radius, Math.min(radius, k)))
    if (packed) {
      convolve(vertical, sum)
      const dest = compactRgba && sourceRow ? sourceRow : output
      const start = compactRgba ? 0 : offset
      writeGaussianRow(sum, dest, start, colorBytes)
      if (compactRgba) {
        for (let i = 0, j = 0; i < stride; i += 4) {
          output[offset + i] = Number(dest[j++])
          output[offset + i + 1] = Number(dest[j++])
          output[offset + i + 2] = Number(dest[j++])
          output[offset + i + 3] = Number(center[i + 3])
        }
      }
    } else {
      // A threshold can fall arbitrarily close to the Gaussian detail. Keep
      // the original vertical-first order for sharpen and exact grayscale bytes.
      convolve(vertical, middleRow)
      extendEdges(padded, pad, stride, channels)
      convolve(horizontal, sum)
      if (amount === undefined) {
        for (let i = 0; i < stride; i++) output[offset + i] = Math.round(Number(sum[i]))
      } else {
        for (let i = 0; i < stride; i++) {
          const value = Number(center[i])
          const detail = value - Number(sum[i])
          output[offset + i] =
            Math.abs(detail) < threshold
              ? value
              : Math.max(0, Math.min(255, (value + amount * detail + 0.5) | 0))
        }
      }
    }
    if (!packed && channels === 4) {
      for (let i = 3; i < stride; i += 4) output[offset + i] = Number(center[i])
    }
  }
}

export async function* gaussianPixelBlocks(
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  options: Required<SharpenOptions> | Required<BlurOptions>,
  signal?: AbortSignal,
): AsyncGenerator<PixelBlock> {
  const { sigma } = options
  const sharpen = 'amount' in options
  const amount = sharpen ? options.amount : undefined
  const threshold = sharpen ? options.threshold : 0
  if (amount === 0 || threshold === 255 || (!sharpen && sigma === 0.3)) {
    yield* orderedPixelBlocks(blocks, width, height, format, signal)
    return
  }
  const channels = pixelStorage(format).channels
  const stride = width * channels
  const radius = Math.ceil(3 * sigma)
  const filter =
    sigma === 1 && (!sharpen || amount === 1) && threshold === 0
      ? createDefaultFilter(stride, Math.ceil(stride / 4) * 4, channels, sharpen)
      : createGaussianFilter(stride, channels, height, radius, sigma, amount, threshold)
  yield* filterPixelRows(blocks, width, height, format, radius, filter, signal)
}
