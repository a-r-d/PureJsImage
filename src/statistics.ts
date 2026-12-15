import type { AbortOptions } from './abort.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import { byte, channelCurves, luma, rows } from './filter-rows.ts'
import { threshold } from './filters.ts'
import type { Image } from './image-core.ts'
import { validateImageDimensions } from './limits.ts'
import { type ImageFilter, readPixels } from './pipeline.ts'
import { isByteColorFormat, orderedPixelBlocks, type PixelBlock } from './pixel.ts'

type ByteFormat = 'gray8' | 'rgb8' | 'rgba8'

interface Dimensions {
  readonly width: number
  readonly height: number
  readonly format: ByteFormat
}

export interface ImageHistogram extends Dimensions {
  /** 256 counts per channel, in storage order. Includes alpha when present. */
  readonly channels: readonly Float64Array[]
  /** Rounded Rec. 709 luma, independent of alpha. */
  readonly luma: Float64Array
}

export interface ChannelStatistics {
  readonly histogram: Float64Array
  readonly min: number
  readonly max: number
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
  readonly sum: number
  readonly squaresSum: number
  readonly mean: number
  /** Sample standard deviation. Zero for a single pixel. */
  readonly stdev: number
}

export interface AverageColor {
  readonly r: number
  readonly g: number
  readonly b: number
}

export interface PaletteColor extends AverageColor {
  /** Number of nontransparent pixels in this bucket. */
  readonly count: number
}

export interface DominantColorOptions extends AbortOptions {
  /** Skip pixels with all three channels below threshold. Defaults to false. */
  readonly ignoreBlack?: boolean
  /** Skip pixels with all three channels above 255 minus threshold. Defaults to false. */
  readonly ignoreWhite?: boolean
  /** Distance from black and white in channel levels, 0 through 256. Defaults to 60. */
  readonly threshold?: number
  /** Smallest alpha byte to count, 1 through 255. Defaults to 1. */
  readonly minAlpha?: number
}

export interface PaletteOptions extends AbortOptions {
  /** Maximum entries, 1 through 256. Defaults to 8. */
  readonly colors?: number
}

export interface ImageStatistics extends Dimensions {
  readonly pixels: number
  readonly channels: readonly ChannelStatistics[]
  readonly luma: ChannelStatistics
  readonly isOpaque: boolean
  /** Shannon entropy of the luma histogram, in bits. */
  readonly entropy: number
  /** Sample standard deviation of a four-neighbor Laplacian divided by nine. */
  readonly sharpness: number
  readonly otsuThreshold: number
  readonly dominant: PaletteColor | null
  readonly palette: readonly PaletteColor[]
}

interface Bins {
  readonly counts: Float64Array
  readonly first: Float64Array
}

const bins = (): Bins => ({ counts: new Float64Array(256), first: new Float64Array(256) })

function add({ counts, first }: Bins, value: number, index: number): void {
  const count = Number(counts[value])
  if (count === 0) first[value] = index
  counts[value] = count + 1
}

function summarize({ counts, first }: Bins, width: number, pixels: number): ChannelStatistics {
  let sum = 0,
    squaresSum = 0,
    min = 255,
    max = 0
  for (let i = 0; i < 256; i++) {
    const n = Number(counts[i])
    if (!n) continue
    min = Math.min(i, min)
    max = i
    sum += i * n
    squaresSum += i * i * n
  }
  const mean = sum / pixels
  // Center before summing to avoid cancellation for nearly constant inputs.
  let variance = 0
  for (let i = 0; i < 256; i++) variance += Number(counts[i]) * (i - mean) ** 2
  const lo = Number(first[min]),
    hi = Number(first[max])
  return {
    histogram: counts,
    min,
    max,
    minX: lo % width,
    minY: Math.floor(lo / width),
    maxX: hi % width,
    maxY: Math.floor(hi / width),
    sum,
    squaresSum,
    mean,
    stdev: pixels === 1 ? 0 : Math.sqrt(variance / (pixels - 1)),
  }
}

function entropy(counts: Float64Array, pixels: number): number {
  let bits = 0
  for (const n of counts)
    if (n > 0) {
      const probability = n / pixels
      bits -= probability * Math.log2(probability)
    }
  return bits
}

// The upper class starts *at* the cutoff used by threshold(). Prefer the
// smallest cutoff on a plateau. A constant image has no two-class split.
function otsuCutoff(counts: Float64Array): number {
  let total = 0,
    sum = 0
  for (let i = 0; i < 256; i++) {
    const n = Number(counts[i])
    total += n
    sum += n * i
  }
  let left = 0,
    leftSum = 0,
    best = 0,
    cutoff = 128
  for (let i = 0; i < 255; i++) {
    const n = Number(counts[i])
    if (!n) continue
    left += n
    leftSum += n * i
    const right = total - left
    if (right === 0) break
    const delta = leftSum / left - (sum - leftSum) / right
    const score = left * right * delta * delta
    if (score > best) {
      best = score
      cutoff = i + 1
    }
  }
  return cutoff
}

function laplacianSquares(above: Uint8Array, center: Uint8Array, below: Uint8Array): number {
  let sum = 0
  for (let x = 0; x < center.length; x++) {
    const value = Number(center[x])
    const response =
      4 * value -
      Number(above[x]) -
      Number(below[x]) -
      (center[x - 1] ?? value) -
      (center[x + 1] ?? value)
    sum += response * response
  }
  return sum
}

// Four bits per channel, four sums per bucket. Keep actual mean colors
// within each bucket, including the endpoints for flat black and white.
function addColor(table: Float64Array, bucket: number, r: number, g: number, b: number): void {
  const i = bucket * 4
  table[i] = Number(table[i]) + 1
  table[i + 1] = Number(table[i + 1]) + r
  table[i + 2] = Number(table[i + 2]) + g
  table[i + 3] = Number(table[i + 3]) + b
}

function topColors(table: Float64Array, limit: number): PaletteColor[] {
  const indices = new Uint16Array(table.length / 4)
  let used = 0
  for (let i = 0; i < table.length; i += 4) if (table[i]) indices[used++] = i
  indices.subarray(0, used).sort((a, b) => Number(table[b]) - Number(table[a]) || a - b)
  const result: PaletteColor[] = []
  for (let rank = 0; rank < Math.min(limit, used); rank++) {
    const i = Number(indices[rank])
    const count = Number(table[i])
    result.push({
      r: Math.round(Number(table[i + 1]) / count),
      g: Math.round(Number(table[i + 2]) / count),
      b: Math.round(Number(table[i + 3]) / count),
      count,
    })
  }
  return result
}

interface Measurement extends Dimensions {
  readonly channels: readonly Bins[]
  readonly gray: Bins
  readonly colors: PaletteColor[]
  readonly squares: number
}

async function readStatistics<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  signal: AbortSignal | undefined,
  consume: (
    blocks: AsyncIterable<PixelBlock>,
    width: number,
    height: number,
    format: ByteFormat,
    step: 1 | 3 | 4,
  ) => Promise<void>,
): Promise<void> {
  await image[readPixels](
    signal ? { signal } : {},
    async (blocks, width, height, format, limits, _options, semantics, depths) => {
      if (
        !isByteColorFormat(format) ||
        depths?.some((depth) => depth !== 8) ||
        semantics?.alpha === 'premultiplied'
      )
        throw unsupportedOperation(
          'Statistics require full-range gray8, rgb8 or straight rgba8 pixels',
        )
      const step = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
      validateImageDimensions(width, height, 1, limits, step)
      await consume(
        orderedPixelBlocks(blocks, width, height, format, signal),
        width,
        height,
        format,
        step,
      )
    },
  )
}

async function measure<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<PaletteOptions>,
  mode: 'stats' | 'histogram' | 'palette' | 'luma' | 'channels',
): Promise<Measurement> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected statistics options')
  const { signal, colors = 8 } = options
  if (!Number.isInteger(colors) || colors < 1 || colors > 256)
    throw invalidInput('Expected 1 to 256 palette colors')
  let result: Measurement | undefined
  await readStatistics(
    image,
    signal,
    async function collectMeasurements(blocks, width, height, format, step) {
      const collectChannels = mode !== 'palette' && mode !== 'luma' && step !== 1
      const collectLuma = mode !== 'palette' && (mode !== 'channels' || step === 1)
      const gray = bins()
      const red = collectChannels ? bins() : undefined
      const green = collectChannels ? bins() : undefined
      const blue = collectChannels ? bins() : undefined
      const alpha = collectChannels && step === 4 && mode !== 'channels' ? bins() : undefined
      const channels = red && green && blue ? [red, green, blue] : [gray]
      if (alpha) channels.push(alpha)
      const buckets = step === 1 ? 16 : 4096
      const table =
        mode === 'stats' || mode === 'palette' ? new Float64Array(buckets * 4) : undefined
      // Reuse three luma rows for sharpness. Histogram and palette queries
      // don't allocate these rows or calculate the Laplacian.
      let previous = mode === 'stats' ? new Uint8Array(width) : undefined
      let current = mode === 'stats' ? new Uint8Array(width) : undefined
      let next = mode === 'stats' ? new Uint8Array(width) : undefined
      let squares = 0
      for await (const block of blocks) {
        try {
          const { data, stride } = block
          for (let row = 0; row < block.height; row++) {
            signal?.throwIfAborted()
            const y = block.y + row
            let p = row * stride
            if (step === 1) {
              for (let x = 0; x < width; x++, p++) {
                const v = Number(data[p])
                if (collectLuma) add(gray, v, y * width + x)
                if (next) next[x] = v
                if (table) addColor(table, v >> 4, v, v, v)
              }
            } else {
              for (let x = 0; x < width; x++, p += step) {
                const r = Number(data[p]),
                  g = Number(data[p + 1]),
                  b = Number(data[p + 2])
                const a = step === 4 ? Number(data[p + 3]) : 255
                if (table && a !== 0) {
                  const bucket = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
                  addColor(table, bucket, r, g, b)
                }
                const index = y * width + x
                if (red && green && blue) {
                  add(red, r, index)
                  add(green, g, index)
                  add(blue, b, index)
                  if (alpha) add(alpha, a, index)
                }
                if (!collectLuma) continue
                const v = luma(r, g, b)
                add(gray, v, index)
                if (next) next[x] = v
              }
            }
            if (previous && current && next) {
              if (y > 0) squares += laplacianSquares(y === 1 ? current : previous, current, next)
              const spare = previous
              previous = current
              current = next
              next = spare
            }
          }
        } finally {
          block.release?.()
        }
      }
      if (previous && current)
        squares += laplacianSquares(height === 1 ? current : previous, current, current)
      result = {
        width,
        height,
        format,
        channels,
        gray,
        squares,
        colors: table ? topColors(table, colors) : [],
      }
    },
  )
  if (!result) throw invalidInput('Missing image statistics')
  return result
}

/** Measure the current pipeline before encoding. No output bitmap is collected. */
export async function stats<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<PaletteOptions> = {},
): Promise<ImageStatistics> {
  const { width, height, format, channels, gray, squares, colors } = await measure(
    image,
    options,
    'stats',
  )
  const pixels = width * height
  const summaries = channels.map((channel) => summarize(channel, width, pixels))
  return {
    width,
    height,
    format,
    pixels,
    channels: summaries,
    luma: summarize(gray, width, pixels),
    isOpaque: format !== 'rgba8' || summaries[3]?.min === 255,
    entropy: entropy(gray.counts, pixels),
    sharpness: pixels === 1 ? 0 : Math.sqrt(squares / (pixels - 1)) / 9,
    otsuThreshold: otsuCutoff(gray.counts),
    palette: colors,
    dominant: colors[0] ?? null,
  }
}

export async function histogram<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<AbortOptions> = {},
): Promise<ImageHistogram> {
  const { width, height, format, channels, gray } = await measure(image, options, 'histogram')
  return { width, height, format, channels: channels.map((b) => b.counts), luma: gray.counts }
}

export async function palette<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<PaletteOptions> = {},
): Promise<readonly PaletteColor[]> {
  return (await measure(image, options, 'palette')).colors
}

/** Opacity-weighted RGB mean. Fully transparent images return black. */
export async function averageColor<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<AbortOptions> = {},
): Promise<AverageColor> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected statistics options')
  const { signal } = options
  let r = 0,
    g = 0,
    b = 0,
    weight = 0
  await readStatistics(image, signal, async (blocks, width, height, _format, step) => {
    if (step !== 4) weight = width * height
    for await (const block of blocks) {
      try {
        const { data, stride } = block
        for (let row = 0; row < block.height; row++) {
          signal?.throwIfAborted()
          const start = row * stride
          const end = start + width * step
          if (step === 1) {
            for (let p = start; p < end; p++) r += Number(data[p])
          } else if (step === 3) {
            for (let p = start; p < end; p += 3) {
              r += Number(data[p])
              g += Number(data[p + 1])
              b += Number(data[p + 2])
            }
          } else {
            for (let p = start; p < end; p += 4) {
              const a = Number(data[p + 3])
              r += Number(data[p]) * a
              g += Number(data[p + 1]) * a
              b += Number(data[p + 2]) * a
              weight += a
            }
          }
        }
      } finally {
        block.release?.()
      }
    }
    if (step === 1) g = b = r
  })
  if (!weight) return { r: 0, g: 0, b: 0 }
  return { r: Math.round(r / weight), g: Math.round(g / weight), b: Math.round(b / weight) }
}

/** Ignore near-black or near-white pixels unless doing so removes every eligible pixel. */
export async function dominantColor<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<DominantColorOptions> = {},
): Promise<PaletteColor | null> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected dominant color options')
  const { signal, ignoreBlack = false, ignoreWhite = false, threshold = 60, minAlpha = 1 } = options
  if (typeof ignoreBlack !== 'boolean' || typeof ignoreWhite !== 'boolean')
    throw invalidInput('Expected boolean ignoreBlack and ignoreWhite')
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 256)
    throw invalidInput('Expected a black and white threshold from 0 to 256')
  if (!Number.isInteger(minAlpha) || minAlpha < 1 || minAlpha > 255)
    throw invalidInput('Expected a minimum alpha byte from 1 to 255')
  const low = ignoreBlack ? threshold : 0
  const high = ignoreWhite ? 255 - threshold : 255
  if (low === 0 && high === 255 && minAlpha === 1)
    return (await palette(image, { ...options, colors: 1 }))[0] ?? null
  let result: PaletteColor | null = null
  await readStatistics(image, signal, async (blocks, width, _height, _format, step) => {
    const table = new Float64Array((step === 1 ? 16 : 4096) * 4)
    const delta = step === 1 ? 0 : 1
    let fallback = true
    for await (const block of blocks) {
      try {
        const { data, stride } = block
        for (let row = 0; row < block.height; row++) {
          signal?.throwIfAborted()
          const start = row * stride
          const end = start + width * step
          for (let p = start; p < end; p += step) {
            if (step === 4 && Number(data[p + 3]) < minAlpha) continue
            const r = Number(data[p]),
              g = Number(data[p + delta]),
              b = Number(data[p + 2 * delta])
            // Count rejected colors only until the first accepted pixel. This
            // handles an all-black or all-white background without a second pass.
            if ((r < low && g < low && b < low) || (r > high && g > high && b > high)) {
              if (!fallback) continue
            } else if (fallback) {
              table.fill(0)
              fallback = false
            }
            const bucket = step === 1 ? r >> 4 : ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
            addColor(table, bucket, r, g, b)
          }
        }
      } finally {
        block.release?.()
      }
    }
    result = topColors(table, 1)[0] ?? null
  })
  return result
}

export async function otsuThreshold<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<AbortOptions> = {},
): Promise<number> {
  return otsuCutoff((await measure(image, options, 'luma')).gray.counts)
}

/** Measure now and apply a binary threshold when the returned image is rendered. */
export async function otsu<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<AbortOptions> = {},
): Promise<Image<Input, Output>> {
  return image.filter(threshold(await otsuThreshold(image, options)))
}

export interface NormalizeOptions extends AbortOptions {
  /** Stretch color channels individually or rescale them together by luma. */
  readonly mode?: 'channels' | 'luma'
  /** Lower and upper percentiles, from 0 to 100. Defaults to the full range. */
  readonly lower?: number
  readonly upper?: number
}

function stretch(counts: Float64Array, pixels: number, lower: number, upper: number): Uint8Array {
  const lowRank = Math.floor((pixels * lower) / 100)
  const highRank = Math.ceil((pixels * upper) / 100) - 1
  let lo = 0,
    hi = 255,
    total = 0
  for (let value = 0; value < 256; value++) {
    total += Number(counts[value])
    if (total <= lowRank) lo = value + 1
    if (total > highRank) {
      hi = value
      break
    }
  }
  // Keep flat channels intact, including a constant nonzero gray.
  return Uint8Array.from({ length: 256 }, (_, v) =>
    lo >= hi ? v : byte(((v - lo) * 255) / (hi - lo)),
  )
}

function normalizeLuma(curve: Uint8Array): ImageFilter {
  const scale = Float64Array.from(curve, (value, i) => (i === 0 ? 1 : value / i))
  return rows('normalize', 0, (width, channels) => {
    const stride = width * channels
    return (_rowAt, { data: source }, { data }, target) => {
      for (let p = 0; p < stride; p += channels) {
        const r = Number(source[p]),
          g = Number(source[p + 1]),
          b = Number(source[p + 2])
        const factor = Number(scale[luma(r, g, b)])
        data[target + p] = byte(r * factor)
        data[target + p + 1] = byte(g * factor)
        data[target + p + 2] = byte(b * factor)
        if (channels === 4) data[target + p + 3] = Number(source[p + 3])
      }
    }
  })
}

/** Find percentile endpoints in one pass, then return a lazily normalized image. */
export async function normalize<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<NormalizeOptions> = {},
): Promise<Image<Input, Output>> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected normalization options')
  const { mode = 'channels', lower = 0, upper = 100 } = options
  if (mode !== 'channels' && mode !== 'luma')
    throw invalidInput('Expected channels or luma normalization')
  if (
    !Number.isFinite(lower) ||
    !Number.isFinite(upper) ||
    lower < 0 ||
    upper > 100 ||
    lower >= upper
  )
    throw invalidInput('Expected increasing percentiles from 0 to 100')
  const { width, height, format, channels, gray } = await measure(image, options, mode)
  const pixels = width * height
  if (mode === 'luma' && format !== 'gray8')
    return image.filter(normalizeLuma(stretch(gray.counts, pixels, lower, upper)))
  const [r, g, b] = channels.map(({ counts }) => stretch(counts, pixels, lower, upper))
  if (!r) throw invalidInput('Missing color histogram')
  return image.filter(channelCurves('normalize', r, g, b))
}
