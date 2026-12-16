import { invalidInput, unsupportedOperation } from './errors.ts'
import { byte, type Channels, channelCurves, requireAlpha, rows } from './filter-rows.ts'
import { rec709Luma } from './luma.ts'
import type { ImageFilter } from './pipeline.ts'
import type { PixelRowFilter } from './pixel.ts'

export type { ImageFilter } from './pipeline.ts'

export interface ConvolveOptions {
  /** Odd dimensions from 1 to 31. The middle sample is the anchor. */
  readonly width: number
  readonly height: number
  /** Row-major weights, applied in the supplied order (cross-correlation). */
  readonly kernel: readonly number[] | Float32Array | Float64Array
  /** Positive divisor. Defaults to the sum of the weights, with a minimum of 1. */
  readonly scale?: number
  /** Added after division, before rounding and clamping to a byte. */
  readonly offset?: number
}

const oddSize = (size: number): boolean =>
  Number.isInteger(size) && size >= 1 && size <= 31 && size % 2 === 1

// Add a shifted row in three contiguous runs. Clamp only the two ends, even
// when the kernel is wider than the image. The middle loop has no edge tests.
function accumulate(
  sums: Float64Array,
  source: Uint8Array,
  channels: Channels,
  shift: number,
  weight: number,
): void {
  const end = sums.length
  const left = Math.min(end, -shift)
  const right = Math.min(end, end - shift)
  let i = 0
  for (; i < left; i++) sums[i] = Number(sums[i]) + weight * Number(source[i % channels])
  for (; i < right; i++) sums[i] = Number(sums[i]) + weight * Number(source[i + shift])
  for (; i < end; i++)
    sums[i] = Number(sums[i]) + weight * Number(source[end - channels + (i % channels)])
}

/** Filter color samples in encoded byte space, repeating edges and preserving alpha. */
export function convolve(options: ConvolveOptions): ImageFilter {
  if (!options || typeof options !== 'object') throw invalidInput('Expected convolution options')
  const { width, height, kernel, offset = 0 } = options
  if (
    !oddSize(width) ||
    !oddSize(height) ||
    !(Array.isArray(kernel) || kernel instanceof Float32Array || kernel instanceof Float64Array) ||
    kernel.length !== width * height
  )
    throw invalidInput('Expected an odd 1–31 by 1–31 kernel with width × height weights')
  const weights = new Float64Array(kernel.length)
  let sum = 0
  let magnitude = 0
  for (let i = 0; i < weights.length; i++) {
    const value = kernel[i]
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw invalidInput('Expected finite kernel weights')
    weights[i] = value
    sum += value
    magnitude += Math.abs(value)
  }
  const { scale = Math.max(1, sum) } = options
  if (
    !Number.isFinite(scale) ||
    scale <= 0 ||
    !Number.isFinite(offset) ||
    !Number.isFinite(magnitude * 255)
  )
    throw invalidInput('Expected a positive finite scale and finite offset and kernel range')
  const rx = width >> 1
  const ry = height >> 1
  return rows('convolve', ry, (pixels, channels) => {
    const stride = pixels * channels
    const sums = new Float64Array(stride)
    return (rowAt, center, { data }, start, y) => {
      sums.fill(0)
      for (let j = 0, k = 0; j < height; j++) {
        const source = rowAt(y + j - ry).data
        for (let i = 0; i < width; i++, k++) {
          const weight = Number(weights[k])
          if (weight !== 0) accumulate(sums, source, channels, (i - rx) * channels, weight)
        }
      }
      for (let i = 0; i < stride; i++) data[start + i] = byte(Number(sums[i]) / scale + offset)
      if (channels === 4) copyAlpha(center.data, data, start, stride)
    }
  })
}

function copyAlpha(input: Uint8Array, output: Uint8Array, start: number, stride: number): void {
  for (let i = 3; i < stride; i += 4) output[start + i] = Number(input[i])
}

const middle = (a: number, b: number, c: number) =>
  Math.max(Math.min(a, b), Math.min(Math.max(a, b), c))

// Keep the previous two sorted columns. The median is the middle of
// three candidates: the largest minimum, median of medians and smallest maximum.
function median3(width: number, channels: Channels): PixelRowFilter {
  const colors = Math.min(channels, 3)
  const stride = width * channels
  return (rowAt, center, { data }, start, y) => {
    const top = rowAt(y - 1).data
    const mid = center.data
    const bottom = rowAt(y + 1).data
    for (let c = 0; c < colors; c++) {
      let min = Math.min(Number(top[c]), Number(mid[c]), Number(bottom[c]))
      let max = Math.max(Number(top[c]), Number(mid[c]), Number(bottom[c]))
      let median = Number(top[c]) + Number(mid[c]) + Number(bottom[c]) - min - max
      let leftMin = min
      let leftMax = max
      let leftMedian = median
      for (let i = c; i < stride; i += channels) {
        const next = i + channels < stride ? i + channels : i
        const a = Number(top[next])
        const b = Number(mid[next])
        const z = Number(bottom[next])
        const rightMin = Math.min(a, b, z)
        const rightMax = Math.max(a, b, z)
        const rightMedian = a + b + z - rightMin - rightMax
        data[start + i] = middle(
          Math.max(leftMin, min, rightMin),
          middle(leftMedian, median, rightMedian),
          Math.min(leftMax, max, rightMax),
        )
        leftMin = min
        leftMax = max
        leftMedian = median
        min = rightMin
        max = rightMax
        median = rightMedian
      }
    }
    if (channels === 4) copyAlpha(center.data, data, start, stride)
  }
}

// Track both byte values and groups of 16. A median needs at most 32 probes.
// Even the largest supported window fits in a 16-bit bin.
function medianByte(fine: Uint16Array, coarse: Uint16Array, rank: number): number {
  let group = 0
  while (rank >= Number(coarse[group])) rank -= Number(coarse[group++])
  let value = group << 4
  while (rank >= Number(fine[value])) rank -= Number(fine[value++])
  return value
}

/** Per-channel square median. Size is an odd side length, in pixels. */
export function median(size = 3): ImageFilter {
  if (!oddSize(size)) throw invalidInput('Median size must be odd and between 1 and 31')
  if (size === 1) return Object.freeze<ImageFilter>({ type: 'median', render: () => undefined })
  const radius = size >> 1
  const rank = (size * size) >> 1
  return rows('median', radius, (width, channels) => {
    if (size === 3) return median3(width, channels)
    const fine = new Uint16Array(256)
    const coarse = new Uint16Array(16)
    const taps = new Array<Uint8Array>(size)
    const colors = Math.min(3, channels)
    return (rowAt, center, { data }, start, y) => {
      for (let k = 0; k < size; k++) taps[k] = rowAt(y + k - radius).data
      for (let c = 0; c < colors; c++) {
        fine.fill(0)
        coarse.fill(0)
        for (const row of taps) {
          for (let dx = -radius; dx <= radius; dx++) {
            const x = Math.min(width - 1, Math.max(0, dx))
            const v = Number(row[x * channels + c])
            fine[v] = Number(fine[v]) + 1
            coarse[v >> 4] = Number(coarse[v >> 4]) + 1
          }
        }
        data[start + c] = medianByte(fine, coarse, rank)
        for (let x = 1; x < width; x++) {
          const left = Math.max(0, x - radius - 1) * channels + c
          const right = Math.min(width - 1, x + radius) * channels + c
          for (let k = 0; k < size; k++) {
            const row = taps[k]
            if (!row) throw invalidInput('Missing median row')
            const a = Number(row[left])
            const b = Number(row[right])
            fine[a] = Number(fine[a]) - 1
            coarse[a >> 4] = Number(coarse[a >> 4]) - 1
            fine[b] = Number(fine[b]) + 1
            coarse[b >> 4] = Number(coarse[b >> 4]) + 1
          }
          data[start + x * channels + c] = medianByte(fine, coarse, rank)
        }
      }
      if (channels === 4) copyAlpha(center.data, data, start, width * channels)
    }
  })
}

export interface MorphologyOptions {
  /** Square radius in pixels, from 1 to 15. Defaults to 1 (3 × 3). */
  readonly radius?: number
  /** Light foreground makes dilation a maximum and erosion a minimum. */
  readonly foreground?: 'light' | 'dark'
  /** Select alpha to change coverage while preserving the original RGB values. */
  readonly channel?: 'color' | 'alpha'
}

// For a 3 × 3 square, retain two column extrema in registers. Calculate
// the third just once as the window moves, without a row of scratch bytes.
function morphology3(
  width: number,
  channels: Channels,
  maximum: boolean,
  alpha: boolean,
): PixelRowFilter {
  const stride = width * channels
  const first = alpha ? 3 : 0
  const stop = alpha ? 4 : Math.min(channels, 3)
  return (rowAt, center, { data }, start, y) => {
    const top = rowAt(y - 1).data
    const middle = center.data
    const bottom = rowAt(y + 1).data
    if (alpha) data.set(middle, start)
    for (let c = first; c < stop; c++) {
      let current = maximum
        ? Math.max(Number(top[c]), Number(middle[c]), Number(bottom[c]))
        : Math.min(Number(top[c]), Number(middle[c]), Number(bottom[c]))
      let left = current
      for (let i = c; i < stride; i += channels) {
        const next = i + channels < stride ? i + channels : i
        const a = Number(top[next])
        const b = Number(middle[next])
        const z = Number(bottom[next])
        const right = maximum ? Math.max(a, b, z) : Math.min(a, b, z)
        data[start + i] = maximum ? Math.max(left, current, right) : Math.min(left, current, right)
        left = current
        current = right
      }
    }
    if (channels === 4 && !alpha) copyAlpha(middle, data, start, stride)
  }
}

function morphology(type: 'dilate' | 'erode', options: MorphologyOptions): ImageFilter {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected morphology options')
  const { radius = 1, foreground = 'light', channel = 'color' } = options
  if (!Number.isInteger(radius) || radius < 1 || radius > 15)
    throw invalidInput('Morphology radius must be an integer from 1 to 15')
  if (foreground !== 'light' && foreground !== 'dark')
    throw invalidInput('Expected light or dark foreground')
  if (channel !== 'color' && channel !== 'alpha')
    throw invalidInput('Expected color or alpha channel')
  const maximum = (type === 'dilate') === (foreground === 'light')
  const alpha = channel === 'alpha'
  return rows(
    type,
    radius,
    (width, channels) => {
      const stride = width * channels
      if (radius === 1) return morphology3(width, channels, maximum, alpha)
      const step = alpha ? 4 : 1
      const first = alpha ? 3 : 0
      const vertical = new Uint8Array(stride)
      // A square min/max separates into two linear passes. Repeating an edge
      // sample cannot change an extremum, so the horizontal span can be clipped.
      return (rowAt, center, { data }, start, y) => {
        vertical.set(center.data.subarray(0, stride))
        for (let dy = -radius; dy <= radius; dy++) {
          if (dy === 0) continue
          const row = rowAt(y + dy).data
          for (let i = first; i < stride; i += step) {
            const a = Number(vertical[i])
            const b = Number(row[i])
            vertical[i] = maximum ? Math.max(a, b) : Math.min(a, b)
          }
        }
        if (alpha) data.set(center.data.subarray(0, stride), start)
        for (let i = first; i < stride; i += step) {
          let v = Number(vertical[i])
          for (let k = 1; k <= radius; k++) {
            const d = k * channels
            const a = i >= d ? Number(vertical[i - d]) : v
            const b = i + d < stride ? Number(vertical[i + d]) : v
            v = maximum ? Math.max(a, b, v) : Math.min(a, b, v)
          }
          data[start + i] = v
        }
        if (channels === 4 && !alpha) copyAlpha(center.data, data, start, stride)
      }
    },
    alpha ? requireAlpha : undefined,
  )
}

/** Expand foreground features with a square structuring element. */
export const dilate = (options: MorphologyOptions = {}): ImageFilter =>
  morphology('dilate', options)
/** Shrink foreground features with a square structuring element. */
export const erode = (options: MorphologyOptions = {}): ImageFilter => morphology('erode', options)

export interface ThresholdOptions {
  /** Compare rounded Rec. 709 luma by default, or each color channel independently. */
  readonly grayscale?: boolean
}

/** Map values at or above the cutoff to white and lower values to black. Keep alpha. */
export function threshold(cutoff = 128, options: ThresholdOptions = {}): ImageFilter {
  if (!Number.isInteger(cutoff) || cutoff < 0 || cutoff > 255)
    throw invalidInput('Threshold must be an integer from 0 to 255')
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    (options.grayscale !== undefined && typeof options.grayscale !== 'boolean')
  )
    throw invalidInput('Expected threshold options with a boolean grayscale flag')
  const grayscale = options.grayscale !== false
  // For an integer cutoff, rounded luma reaches it at exactly this half step.
  const lumaCutoff = cutoff - 0.5
  return rows('threshold', 0, (width, channels) => {
    const stride = width * channels
    if (channels === 1 || !grayscale) {
      return (_rowAt, { data: source }, { data }, start) => {
        for (let i = 0; i < stride; i++) data[start + i] = Number(source[i]) >= cutoff ? 255 : 0
        if (channels === 4) copyAlpha(source, data, start, stride)
      }
    }
    return (_rowAt, { data: source }, { data }, start) => {
      for (let i = 0; i < stride; i += channels) {
        const gray = rec709Luma(Number(source[i]), Number(source[i + 1]), Number(source[i + 2]))
        const value = gray >= lumaCutoff ? 255 : 0
        data[start + i] = value
        data[start + i + 1] = value
        data[start + i + 2] = value
        if (channels === 4) data[start + i + 3] = Number(source[i + 3])
      }
    }
  })
}

type Matrix = readonly (readonly number[])[]

/** One row per output channel. A 3 × 3 matrix preserves alpha. A 4 × 4 matrix mixes RGBA. A fifth column adds offsets in units of 255. */
export function recomb(matrix: Matrix): ImageFilter {
  return colorMatrix('recomb', matrix)
}

/** Apply the standard sepia RGB matrix in encoded byte space. */
export function sepia(): ImageFilter {
  return colorMatrix('sepia', [
    [0.393, 0.769, 0.189],
    [0.349, 0.686, 0.168],
    [0.272, 0.534, 0.131],
  ])
}

function colorMatrix(type: 'recomb' | 'sepia', matrix: Matrix): ImageFilter {
  if (!Array.isArray(matrix) || (matrix.length !== 3 && matrix.length !== 4))
    throw invalidInput('Expected a 3 × 3, 4 × 4 or 4 × 5 color matrix')
  const n = matrix.length
  const columns = n === 4 && Array.isArray(matrix[0]) && matrix[0].length === 5 ? 5 : n
  const weights = new Float64Array(n * columns)
  for (let i = 0; i < n; i++) {
    const row: unknown = matrix[i]
    if (!Array.isArray(row) || row.length !== columns)
      throw invalidInput('Expected equally sized color matrix rows')
    let magnitude = 0
    for (let j = 0; j < columns; j++) {
      const value: unknown = row[j]
      if (typeof value !== 'number' || !Number.isFinite(value))
        throw invalidInput('Expected finite matrix weights')
      magnitude += Math.abs(value)
      weights[i * columns + j] = j === 4 ? value * 255 : value
    }
    if (!Number.isFinite(255 * magnitude)) throw invalidInput('Color matrix range is too large')
  }
  return rows(
    type,
    0,
    (width, channels) => {
      const stride = width * channels
      if (columns === 5) {
        // Match ImageScript's Uint8ClampedArray rounding, including ties to even.
        let output: Uint8ClampedArray | undefined
        return (_rowAt, { data: source }, { data }, start) => {
          if (!output || output.buffer !== data.buffer) output = new Uint8ClampedArray(data.buffer)
          let dest = data.byteOffset + start
          for (let i = 0; i < stride; i += 4) {
            const r = Number(source[i]),
              g = Number(source[i + 1]),
              b = Number(source[i + 2]),
              a = Number(source[i + 3])
            for (let k = 0; k < 20; k += 5)
              output[dest++] =
                r * Number(weights[k]) +
                g * Number(weights[k + 1]) +
                b * Number(weights[k + 2]) +
                a * Number(weights[k + 3]) +
                Number(weights[k + 4])
          }
        }
      }
      return (_rowAt, { data: source }, { data }, start) => {
        for (let i = 0; i < stride; i += channels) {
          const red = Number(source[i])
          const green = Number(source[i + 1])
          const blue = Number(source[i + 2])
          for (let c = 0, k = 0; c < n; c++, k += n) {
            const rgb =
              red * Number(weights[k]) +
              green * Number(weights[k + 1]) +
              blue * Number(weights[k + 2])
            data[start + i + c] = byte(
              n === 4 ? rgb + Number(source[i + 3]) * Number(weights[k + 3]) : rgb,
            )
          }
          if (n === 3 && channels === 4) data[start + i + 3] = Number(source[i + 3])
        }
      }
    },
    n === 4
      ? requireAlpha
      : (format) => {
          if (format === 'gray8')
            throw unsupportedOperation('A color matrix requires rgb8 or rgba8 pixels')
        },
  )
}

/** Use one value for all colors or separate red, green and blue values. */
export type ColorFactors = number | readonly [number, number, number]

export interface AdjustmentOptions {
  /** Linear color gain and offset, in byte space. */
  readonly gain?: ColorFactors
  readonly offset?: ColorFactors
  /** Positive exponent denominator. Values above one lighten midtones. */
  readonly gamma?: number
  /** -1 through 1. Zero is neutral. */
  readonly contrast?: number
  readonly invert?: boolean
  /** Number of levels per color channel, 2 through 256. */
  readonly posterize?: number
  /** Scale alpha by 0 through 1 or set it to full coverage. Requires RGBA. */
  readonly opacity?: number | 'opaque'
}

/** Combine linear adjustment, gamma, contrast, inversion, posterization and
 * opacity in that order. Only the prepared byte tables run per pixel. */
export function adjust(options: Readonly<AdjustmentOptions>): ImageFilter {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected color adjustments')
  const {
    gain = 1,
    offset = 0,
    gamma = 1,
    contrast = 0,
    invert = false,
    posterize,
    opacity,
  } = options
  for (const factors of [gain, offset]) {
    if (typeof factors !== 'number' && !(Array.isArray(factors) && factors.length === 3))
      throw invalidInput('Expected a number or three RGB values')
  }
  if (!Number.isFinite(gamma) || gamma <= 0) throw invalidInput('Gamma must be positive and finite')
  if (!Number.isFinite(contrast) || contrast < -1 || contrast > 1)
    throw invalidInput('Contrast must be from -1 to 1')
  if (typeof invert !== 'boolean') throw invalidInput('Expected a boolean invert option')
  if (posterize !== undefined && (!Number.isInteger(posterize) || posterize < 2 || posterize > 256))
    throw invalidInput('Posterization requires 2 to 256 levels')
  if (
    opacity !== undefined &&
    opacity !== 'opaque' &&
    (!Number.isFinite(opacity) || opacity < 0 || opacity > 1)
  )
    throw invalidInput('Opacity must be from 0 to 1 or opaque')
  const slope = contrast === 1 ? 0 : (1 + contrast) / (1 - contrast)
  function curve(channel: number): Uint8Array {
    const a = typeof gain === 'number' ? gain : gain[channel]
    const b = typeof offset === 'number' ? offset : offset[channel]
    if (
      typeof a !== 'number' ||
      typeof b !== 'number' ||
      !Number.isFinite(Math.abs(a) * 255 + Math.abs(b))
    )
      throw invalidInput('Expected finite linear adjustment')
    const color = new Uint8Array(256)
    for (let i = 0; i < 256; i++) {
      let v = byte(a * i + b)
      if (gamma !== 1) v = byte(255 * (v / 255) ** (1 / gamma))
      // Jimp 1.7 uses a pivot of 127 and truncates the adjusted sample.
      if (contrast === 1) v = v > 127 ? 255 : 0
      else if (contrast !== 0) v = Math.max(0, Math.min(255, Math.floor((v - 127) * slope + 127)))
      if (invert) v = 255 - v
      if (posterize !== undefined) {
        const intervals = posterize - 1
        v = Math.round((Math.round((v * intervals) / 255) * 255) / intervals)
      }
      color[i] = v
    }
    return color
  }
  const red = curve(0)
  const single = typeof gain === 'number' && typeof offset === 'number'
  const alpha =
    opacity === undefined
      ? undefined
      : Uint8Array.from({ length: 256 }, (_, i) =>
          opacity === 'opaque' ? 255 : Math.floor(i * opacity),
        )
  return channelCurves('adjust', red, single ? red : curve(1), single ? red : curve(2), alpha)
}

export const linear = (gain: ColorFactors, offset: ColorFactors = 0): ImageFilter =>
  adjust({ gain, offset })
export const gamma = (value = 2.2): ImageFilter => adjust({ gamma: value })
export const contrast = (value: number): ImageFilter => adjust({ contrast: value })
export const invert = (): ImageFilter => adjust({ invert: true })
export const posterize = (levels: number): ImageFilter => adjust({ posterize: levels })
export const opacity = (factor: number): ImageFilter => adjust({ opacity: factor })
export const fade = (amount: number): ImageFilter => {
  if (!Number.isFinite(amount) || amount < 0 || amount > 1)
    throw invalidInput('Fade must be from 0 to 1')
  return opacity(1 - amount)
}
export const opaque = (): ImageFilter => adjust({ opacity: 'opaque' })

export {
  type BooleanOperator,
  bandbool,
  boolean,
  grain,
  type NoiseOptions,
  noise,
  orderedDither,
  tint,
  unflatten,
  vibrance,
} from './effects.ts'
export {
  type ColorToAlphaOptions,
  colorToAlpha,
  invertLightness,
  invertValue,
  recolor,
} from './filter-colors.ts'
