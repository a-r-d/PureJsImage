import { throwIfAborted } from '../abort.ts'
import type { EncodeRequest, ImageAnimationEncoder } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { scanlineBlockRows } from './png-common.ts'
import { type QuantizeOptions, quantizeLayout } from './png-options.ts'

export interface Palette {
  rgb: Uint8Array
  alpha: Uint8Array
}

// The first three coordinates are RGB composited on neutral gray. Including
// half alpha makes squared distance approximate the average squared error
// on black and white. Use luminance weights for the RGB differences.
const weights = [0.299, 0.587, 0.114, 0.25]
const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v)))
const bin = (r: number, g: number, b: number, a: number) =>
  a === 255
    ? ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    : 32768 | ((a >> 5) << 12) | ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)

const nearest = (
  centers: Float64Array,
  start: number,
  r: number,
  g: number,
  b: number,
  a: number,
) => {
  let best = Infinity,
    index = start
  for (let j = start * 4; j < centers.length; j += 4) {
    const dr = r - (centers[j] ?? 0),
      dg = g - (centers[j + 1] ?? 0),
      db = b - (centers[j + 2] ?? 0),
      da = a - (centers[j + 3] ?? 0)
    const error = 0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db + 0.25 * da * da
    if (error < best) {
      best = error
      index = j >> 2
    }
  }
  return index
}

const buildPalette = (pixels: Uint8Array, channels: number, colors: number) => {
  const exact = new Map<number, number>()
  for (let i = 0; i < pixels.length; i += channels) {
    const key = sampleKey(pixels, i, channels)
    if (!exact.has(key)) exact.set(key, exact.size)
    if (exact.size > 8192) break
  }
  if (exact.size <= colors) {
    const rgb = new Uint8Array(exact.size * 3),
      alpha = new Uint8Array(exact.size)
    for (const [key, i] of exact) {
      rgb[i * 3] = key >>> 24
      rgb[i * 3 + 1] = key >>> 16
      rgb[i * 3 + 2] = key >>> 8
      alpha[i] = key
    }
    return { rgb, alpha, exact }
  }

  // Keep distinct shades of antialiased text and logos until clustering.
  // For photos use fixed RGB and RGBA bins to bound histogram growth.
  const keys = exact.size <= 8192 ? exact : undefined
  const counts = new Uint32Array(65536),
    points = new Float64Array(65536 * 4),
    bins = new Uint16Array(65536)
  let n = 0,
    start = 0
  for (let i = 0; i < pixels.length; i += channels) {
    const a = channels === 4 ? (pixels[i + 3] ?? 0) : 255
    if (!a) {
      start = 1
      continue
    }
    const r = pixels[i] ?? 0,
      g = channels === 1 ? r : (pixels[i + 1] ?? 0),
      b = channels === 1 ? r : (pixels[i + 2] ?? 0)
    const k = keys?.get(sampleKey(pixels, i, channels)) ?? bin(r, g, b, a)
    if (!counts[k]) bins[n++] = k
    counts[k] = (counts[k] ?? 0) + 1
    const j = k * 4
    points[j] = (points[j] ?? 0) + 128 + ((r - 128) * a) / 255
    points[j + 1] = (points[j + 1] ?? 0) + 128 + ((g - 128) * a) / 255
    points[j + 2] = (points[j + 2] ?? 0) + 128 + ((b - 128) * a) / 255
    points[j + 3] = (points[j + 3] ?? 0) + a
  }
  for (let i = 0; i < n; i++) {
    const k = bins[i] ?? 0
    for (let j = k * 4; j < k * 4 + 4; j++) points[j] = (points[j] ?? 0) / (counts[k] ?? 1)
  }
  // Split the population with the highest weighted variance at its mean.
  const box = (lo: number, hi: number) => {
    const mean = new Float64Array(4)
    let axis = 0,
      score = 0
    for (let c = 0; c < 4; c++) {
      let sum = 0,
        squares = 0,
        total = 0
      for (let i = lo; i < hi; i++) {
        const k = bins[i] ?? 0,
          weight = counts[k] ?? 0,
          v = points[k * 4 + c] ?? 0
        total += weight
        sum += weight * v
        squares += weight * v * v
      }
      const variance = (squares - (sum * sum) / total) * (weights[c] ?? 1)
      if (variance > score && hi - lo > 1) {
        axis = c
        score = variance
      }
      mean[c] = sum / total
    }
    return { lo, hi, axis, score, mean }
  }
  const boxes = [box(0, n)]
  while (boxes.length < colors - start) {
    let selected = 0
    for (let i = 1; i < boxes.length; i++)
      if ((boxes[i]?.score ?? 0) > (boxes[selected]?.score ?? 0)) selected = i
    const current = boxes[selected]
    if (!current?.score) break
    const { lo, hi, axis, mean } = current
    let mid = lo
    for (let i = lo; i < hi; i++) {
      const k = bins[i] ?? 0
      if ((points[k * 4 + axis] ?? 0) < (mean[axis] ?? 0)) {
        bins[i] = bins[mid] ?? 0
        bins[mid++] = k
      }
    }
    if (mid === lo || mid === hi) {
      current.score = 0
      continue
    }
    boxes[selected] = box(lo, mid)
    boxes.push(box(mid, hi))
  }
  const size = boxes.length + start
  const centers = new Float64Array(size * 4),
    lut = new Uint8Array(65536)
  for (const [i, b] of boxes.entries()) centers.set(b.mean, (start + i) * 4)
  const sums = new Float64Array(size * 4),
    totals = new Float64Array(size)
  for (let pass = 0; pass < 3; pass++) {
    sums.fill(0)
    totals.fill(0)
    for (let i = 0; i < n; i++) {
      const k = bins[i] ?? 0,
        j = k * 4,
        count = counts[k] ?? 0
      const index = nearest(
        centers,
        start,
        points[j] ?? 0,
        points[j + 1] ?? 0,
        points[j + 2] ?? 0,
        points[j + 3] ?? 0,
      )
      lut[k] = index
      if (pass === 2) continue
      totals[index] = (totals[index] ?? 0) + count
      for (let c = 0; c < 4; c++)
        sums[index * 4 + c] = (sums[index * 4 + c] ?? 0) + (points[j + c] ?? 0) * count
    }
    for (let i = start; i < size; i++) {
      const total = totals[i] ?? 0
      if (total) for (let j = i * 4; j < i * 4 + 4; j++) centers[j] = (sums[j] ?? 0) / total
    }
  }
  const rgb = new Uint8Array(size * 3),
    alpha = new Uint8Array(size)
  for (let i = start; i < size; i++) {
    const a = centers[i * 4 + 3] ?? 255
    alpha[i] = byte(a)
    for (let c = 0; c < 3; c++)
      rgb[i * 3 + c] = byte(128 + (((centers[i * 4 + c] ?? 0) - 128) * 255) / a)
  }
  return { rgb, alpha, centers, lut, start, keys }
}

const sampleKey = (pixels: Uint8Array, i: number, channels: number) => {
  const r = pixels[i] ?? 0,
    g = channels === 1 ? r : (pixels[i + 1] ?? 0),
    b = channels === 1 ? r : (pixels[i + 2] ?? 0)
  const a = channels === 4 ? (pixels[i + 3] ?? 0) : 255
  return a ? (r << 24) | (g << 16) | (b << 8) | a : 0
}

export const collectIndexed = (
  request: EncodeRequest,
  frames: number,
  options: QuantizeOptions,
  open: (palette: Palette) => Promise<ImageAnimationEncoder>,
  animated: boolean,
): ImageAnimationEncoder => {
  const { width, height, pixelFormat, signal } = request
  const { channels, stride, bytes } = quantizeLayout(request, options, frames, animated)
  throwIfAborted(signal)
  const pixels = new Uint8Array(bytes),
    delays = new Float64Array(frames)
  let count = 0,
    active = false,
    finished = false
  return {
    async frame({ durationMs }) {
      throwIfAborted(signal)
      if (finished || active || count >= frames) throw invalidInput('Unexpected indexed PNG frame')
      active = true
      delays[count] = durationMs
      let y = 0,
        closed = false
      return {
        async write(block) {
          throwIfAborted(signal)
          if (
            closed ||
            finished ||
            block.format !== pixelFormat ||
            block.x !== 0 ||
            block.width !== width ||
            block.y !== y ||
            !Number.isSafeInteger(block.height) ||
            block.height < 1 ||
            y + block.height > height ||
            !Number.isSafeInteger(block.stride) ||
            block.stride < stride ||
            block.data.length < (block.height - 1) * block.stride + stride
          )
            throw invalidInput('PNG requires complete ordered rows')
          for (let row = 0; row < block.height; row++, y++)
            pixels.set(
              block.data.subarray(row * block.stride, row * block.stride + stride),
              (count * height + y) * stride,
            )
        },
        async finish() {
          if (closed || finished || y !== height) throw invalidInput('Incomplete indexed PNG frame')
          closed = true
          active = false
          count++
        },
      }
    },
    async finish() {
      if (finished || active || count !== frames) throw invalidInput('Incomplete indexed PNG')
      finished = true
      throwIfAborted(signal)
      const palette = buildPalette(pixels, channels, options.colors)
      const rows = new Uint8Array(width * Math.min(height, scanlineBlockRows))
      const strength = palette.exact ? 0 : options.dither
      let errors = new Float32Array(strength ? (width + 2) * 4 : 0),
        next = new Float32Array(errors.length)
      const output = await open(palette)
      try {
        let i = 0
        for (const durationMs of delays) {
          const frame = await output.frame({ durationMs })
          errors.fill(0)
          for (let y = 0; y < height; y++) {
            throwIfAborted(signal)
            const row = (y % scanlineBlockRows) * width
            for (let x = 0; x < width; x++, i += channels) {
              if (palette.exact) {
                rows[row + x] = palette.exact.get(sampleKey(pixels, i, channels)) ?? 0
                continue
              }
              const a = channels === 4 ? (pixels[i + 3] ?? 0) : 255
              if (!a) {
                rows[row + x] = 0
                continue
              }
              const r = pixels[i] ?? 0,
                g = channels === 1 ? r : (pixels[i + 1] ?? 0),
                b = channels === 1 ? r : (pixels[i + 2] ?? 0)
              if (!strength) {
                rows[row + x] =
                  palette.lut[
                    palette.keys?.get(sampleKey(pixels, i, channels)) ?? bin(r, g, b, a)
                  ] ?? 0
                continue
              }
              const j = (x + 1) * 4
              const red = 128 + ((r - 128) * a) / 255 + (errors[j] ?? 0),
                green = 128 + ((g - 128) * a) / 255 + (errors[j + 1] ?? 0),
                blue = 128 + ((b - 128) * a) / 255 + (errors[j + 2] ?? 0),
                alpha = a + (errors[j + 3] ?? 0)
              const index = nearest(palette.centers, palette.start, red, green, blue, alpha)
              rows[row + x] = index
              for (let c = 0; c < 4; c++) {
                const v = c === 0 ? red : c === 1 ? green : c === 2 ? blue : alpha
                const e = ((v - (palette.centers[index * 4 + c] ?? 0)) * strength) / 16
                const p = j + c
                errors[p + 4] = (errors[p + 4] ?? 0) + 7 * e
                next[p - 4] = (next[p - 4] ?? 0) + 3 * e
                next[p] = (next[p] ?? 0) + 5 * e
                next[p + 4] = (next[p + 4] ?? 0) + e
              }
            }
            const swap = errors
            errors = next
            next = swap
            next.fill(0)
            if (y % scanlineBlockRows === scanlineBlockRows - 1 || y === height - 1) {
              const h = (y % scanlineBlockRows) + 1
              await frame.write({
                x: 0,
                y: y + 1 - h,
                width,
                height: h,
                stride: width,
                format: 'gray8',
                data: rows,
              })
            }
          }
          await frame.finish()
        }
        await output.finish()
      } catch (error) {
        await output.abort?.(error)
        throw error
      }
    },
    async abort() {
      finished = true
    },
  }
}
