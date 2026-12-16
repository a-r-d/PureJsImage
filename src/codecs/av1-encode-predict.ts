import { directionalDerivatives, modeToAngle, smoothWeights } from './av1-encode-tables.ts'
import type { Av1SquareSize } from './av1-encode-transform.ts'
import type { Av1SampleArray } from './av1-intra.ts'

const angleDeltas = [-3, -2, -1, 1, 2, 3] as const
const modes = [0, 1, 2, 9, 10, 11, 12, 3, 4, 5, 6, 7, 8] as const

/** Per-plane scratch reused across candidate predictors and blocks. */
export class Av1Prediction {
  readonly #above: Av1SampleArray
  readonly #left: Av1SampleArray
  readonly samples: Av1SampleArray
  readonly #midpoint: number
  readonly #maximum: number
  readonly costs = new Float64Array(14)
  #cflAlpha = 0
  readonly #cflSamples: Av1SampleArray

  constructor(maxUvSamples: number, bitDepth: 8 | 10 | 12 = 8) {
    const Plane = bitDepth === 8 ? Uint8Array : Uint16Array
    this.#above = new Plane(64)
    this.#left = new Plane(64)
    this.samples = new Plane(1024)
    this.#cflSamples = new Plane(maxUvSamples)
    this.#midpoint = 1 << (bitDepth - 1)
    this.#maximum = (1 << bitDepth) - 1
    this.#dc = this.#corner = this.#midpoint
  }

  get alpha(): number {
    return this.#cflAlpha
  }
  #dc: number
  #corner: number

  edges(
    pixels: Av1SampleArray,
    stride: number,
    offset: number,
    size: Av1SquareSize,
    above: boolean,
    left: boolean,
    topRight: boolean,
    bottomLeft: boolean,
    rows: number,
  ): void {
    const top = this.#above,
      side = this.#left
    const defaultTop = left ? (pixels[offset - 1] ?? this.#midpoint) : this.#midpoint - 1
    const defaultLeft = above ? (pixels[offset - stride] ?? this.#midpoint) : this.#midpoint + 1
    this.#corner =
      above && left
        ? (pixels[offset - stride - 1] ?? this.#midpoint)
        : above
          ? defaultLeft
          : left
            ? defaultTop
            : this.#midpoint
    let sum = 0
    for (let i = 0; i < size; i++) {
      const t = above ? (pixels[offset - stride + i] ?? this.#midpoint) : defaultTop
      const l = left ? (pixels[offset + stride * i - 1] ?? this.#midpoint) : defaultLeft
      top[i] = t
      side[i] = l
      sum += (above ? t : 0) + (left ? l : 0)
    }
    const x = offset % stride,
      y = Math.floor(offset / stride) - 1
    for (let i = size; i < size * 2; i++) {
      top[i] =
        above && topRight
          ? (pixels[offset - stride + Math.min(i, stride - x - 1)] ?? defaultTop)
          : (top[size - 1] ?? defaultTop)
      side[i] =
        left && bottomLeft
          ? (pixels[offset + stride * Math.min(i, rows - y - 1) - 1] ?? defaultLeft)
          : (side[size - 1] ?? defaultLeft)
    }
    const count = size * (Number(above) + Number(left))
    this.#dc = count ? Math.floor((sum + (count >> 1)) / count) : this.#midpoint
  }

  predict(mode: number, size: Av1SquareSize, delta = 0): void {
    const top = this.#above,
      side = this.#left,
      out = this.samples
    if (mode === 13) {
      out.set(this.#cflSamples)
      return
    }
    if (mode === 0) {
      out.fill(this.#dc, 0, size * size)
      return
    }
    if (mode >= 1 && mode <= 8 && (mode > 2 || delta !== 0)) {
      const angle = (modeToAngle[mode] ?? 0) + delta * 3
      const mixed = angle > 90 && angle < 180
      const dx = directionalDerivatives[mixed ? 180 - angle : angle] ?? 0
      const dy = directionalDerivatives[mixed ? angle - 90 : 270 - angle] ?? 0
      const last = 2 * size - 1
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const fromTop = (x << 6) + (mixed ? -1 : 1) * (y + 1) * dx
          const useTop = angle < 90 || (mixed && fromTop >= -64)
          const position = useTop ? fromTop : (y << 6) + (mixed ? -1 : 1) * (x + 1) * dy
          const edge = useTop ? top : side
          const index = Math.min(last, position >> 6)
          const weight = (position >> 1) & 31
          const a = index < 0 ? this.#corner : (edge[index] ?? this.#midpoint)
          const b = edge[Math.min(last, index + 1)] ?? this.#midpoint
          out[y * size + x] = (a * (32 - weight) + b * weight + 16) >> 5
        }
      return
    }
    const weights = smoothWeights.get(size)
    if (!weights) throw new Error('Missing AV1 smooth weights')
    const right = top[size - 1] ?? this.#midpoint,
      bottom = side[size - 1] ?? this.#midpoint
    for (let y = 0; y < size; y++) {
      const left = side[y] ?? this.#midpoint,
        wy = weights[y] ?? 0
      const start = y * size
      if (mode === 2) {
        out.fill(left, start, start + size)
        continue
      }
      for (let x = 0; x < size; x++) {
        const above = top[x] ?? this.#midpoint,
          wx = weights[x] ?? 0
        let value = above
        if (mode === 9)
          value = (wy * above + (256 - wy) * bottom + wx * left + (256 - wx) * right + 256) >> 9
        else if (mode === 10) value = (wy * above + (256 - wy) * bottom + 128) >> 8
        else if (mode === 11) value = (wx * left + (256 - wx) * right + 128) >> 8
        else if (mode === 12) {
          const dl = Math.abs(above - this.#corner),
            da = Math.abs(left - this.#corner)
          const dc = Math.abs(above + left - 2 * this.#corner)
          value = dl <= da && dl <= dc ? left : da <= dc ? above : this.#corner
        }
        out[start + x] = value
      }
    }
  }

  scoreModes(pixels: Av1SampleArray, stride: number, offset: number, size: Av1SquareSize): void {
    this.costs.fill(Infinity)
    for (const mode of modes) {
      this.predict(mode, size)
      this.costs[mode] = this.score(pixels, stride, offset, size)
    }
  }

  score(pixels: Av1SampleArray, stride: number, offset: number, size: Av1SquareSize): number {
    let cost = 0
    // Horizontal and vertical high-pass terms discount a constant prediction
    // error, which a single DC coefficient can code cheaply.
    for (let y = 0; y < size; y += 2)
      for (let x = 0; x < size; x += 2) {
        const p = offset + y * stride + x,
          i = y * size + x
        const a = (pixels[p] ?? 0) - (this.samples[i] ?? 0)
        const b = (pixels[p + 1] ?? 0) - (this.samples[i + 1] ?? 0)
        const c = (pixels[p + stride] ?? 0) - (this.samples[i + size] ?? 0)
        const d = (pixels[p + stride + 1] ?? 0) - (this.samples[i + size + 1] ?? 0)
        cost +=
          Math.abs(a + b + c + d) * 0.35 +
          Math.abs(a - b + c - d) +
          Math.abs(a + b - c - d) +
          Math.abs(a - b - c + d)
      }
    return cost
  }

  scoreCfl(
    lumaAc: Int16Array,
    variance: number,
    pixels: Av1SampleArray,
    stride: number,
    offset: number,
    size: Av1SquareSize,
  ): void {
    let covariance = 0
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        covariance +=
          (lumaAc[y * size + x] ?? 0) * ((pixels[offset + y * stride + x] ?? 0) - this.#dc)
    const alpha = variance
      ? Math.max(-16, Math.min(16, Math.round((64 * covariance) / variance)))
      : 0
    this.#cflAlpha = alpha
    for (let i = 0; i < size * size; i++) {
      const diff = alpha * (lumaAc[i] ?? 0)
      this.samples[i] = Math.max(
        0,
        Math.min(this.#maximum, this.#dc + Math.sign(diff) * ((Math.abs(diff) + 32) >> 6)),
      )
      this.#cflSamples[i] = this.samples[i] ?? 0
    }
    this.costs[13] = this.score(pixels, stride, offset, size)
  }

  refineAngle(
    mode: number,
    pixels: Av1SampleArray,
    stride: number,
    offset: number,
    size: Av1SquareSize,
    rateWeight: number,
    cdf: Uint16Array,
    second?: Av1Prediction,
    secondPixels?: Av1SampleArray,
  ): number {
    if (mode < 1 || mode > 8) return 0
    let best = 0,
      cost = (this.costs[mode] ?? Infinity) + (second?.costs[mode] ?? 0)
    const center = (cdf[3] ?? 0) - (cdf[2] ?? 0)
    for (const delta of angleDeltas) {
      this.predict(mode, size, delta)
      const probability = (cdf[delta + 3] ?? 0) - (cdf[delta + 2] ?? 0)
      let distortion = this.score(pixels, stride, offset, size)
      if (second && secondPixels) {
        second.predict(mode, size, delta)
        distortion += second.score(secondPixels, stride, offset, size)
      }
      const value =
        distortion + rateWeight * Math.log2(Math.max(1, center) / Math.max(1, probability))
      if (value < cost) {
        best = delta
        cost = value
      }
    }
    return best
  }
}

export const bestPrediction = (
  first: Av1Prediction,
  second: Av1Prediction | undefined,
  cdf: Uint16Array,
  rateWeight: number,
): number => {
  let bestCost = Infinity,
    best = 0
  for (const mode of modes) {
    const probability = ((cdf[mode] ?? 0) - (cdf[mode - 1] ?? 0)) / 32768
    const cost =
      (first.costs[mode] ?? Infinity) +
      (second?.costs[mode] ?? 0) -
      rateWeight * Math.log2(Math.max(1 / 32768, probability))
    if (cost < bestCost) {
      bestCost = cost
      best = mode
    }
  }
  return best
}
