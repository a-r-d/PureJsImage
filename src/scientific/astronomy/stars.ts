import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../../limits.ts'
import { type AstroFrame, validateAstroFrame } from './frame.ts'
import { middle, positiveInteger, positiveValue, validSample } from './stack-common.ts'

interface BackgroundOptions extends AbortOptions {
  /** Limit on typed-array scratch. Default 256 MiB. Select a smaller region for larger exposures. */
  readonly maxWorkingBytes?: number
}

export interface StarDetectionOptions extends BackgroundOptions {
  /** Override the median sky level and/or Gaussian-equivalent MAD. */
  readonly background?: number
  readonly noise?: number
  /** Minimum height above background in standard deviations. Default 5. */
  readonly thresholdSigma?: number
  /** Minimum 8-connected group size. Default 5. */
  readonly minPixels?: number
  /** Return the brightest maxStars groups by thresholded flux. Default 1000. */
  readonly maxStars?: number
}

export interface DetectedStar {
  /** Zero-based intensity-weighted centroid. */
  readonly x: number
  readonly y: number
  readonly pixels: number
  readonly peak: number
  /** Background-subtracted flux above the threshold only. */
  readonly flux: number
  /** RMS semi-axis lengths in pixels. */
  readonly major: number
  readonly minor: number
  /** Radians measured from positive X toward positive Y. */
  readonly orientation: number
  /** Width of the circular Gaussian matching the mean axis variance. */
  readonly fwhm: number
  readonly touchesEdge: boolean
}

const workArray = (frame: AstroFrame, options: BackgroundOptions): Float64Array => {
  throwIfAborted(options.signal)
  validateAstroFrame(frame)
  const maxDecodedBytes = positiveInteger(
    options.maxWorkingBytes ?? 256 * 1024 * 1024,
    'Star detection working bytes',
  )
  validateImageDimensions(
    frame.width,
    frame.height,
    1,
    { ...defaultImageLimits, maxDecodedBytes },
    8,
  )
  return new Float64Array(frame.data.length)
}

const backgroundStats = (frame: AstroFrame, work: Float64Array, level?: number) => {
  let count = 0
  for (let i = 0; i < frame.data.length; i++) {
    if (validSample(frame, i)) work[count++] = frame.data[i] ?? 0
  }
  if (count === 0) throw invalidInput('Sky estimation requires valid samples')
  const values = work.subarray(0, count)
  const background = level ?? middle(values.sort(), count)
  for (let i = 0; i < count; i++) values[i] = Math.abs((values[i] ?? 0) - background)
  const noise = 1.482602218505602 * middle(values.sort(), count)
  if (!Number.isFinite(noise)) throw invalidInput('Sky deviation exceeds numeric range')
  return { background, noise }
}

/** Global exact median and scaled median absolute deviation of the selected valid samples. */
export const estimateSkyBackground = (frame: AstroFrame, options: BackgroundOptions = {}) =>
  backgroundStats(frame, workArray(frame, options))

const byFlux = (a: DetectedStar, b: DetectedStar) => b.flux - a.flux || a.y - b.y || a.x - b.x

/** Measure threshold connected components. No deblending or stellar classification. */
export function detectStars(frame: AstroFrame, options: StarDetectionOptions = {}) {
  const min = positiveInteger(options.minPixels ?? 5, 'Minimum source area')
  const max = positiveInteger(options.maxStars ?? 1000, 'Maximum stars', 100_000)
  const sigma = positiveValue(options.thresholdSigma ?? 5, 'Threshold sigma')
  const work = workArray(frame, options)
  const { width, height } = frame
  const { background, noise } =
    options.background === undefined || options.noise === undefined
      ? backgroundStats(frame, work, options.background)
      : { background: options.background, noise: options.noise }
  const rms = options.noise ?? noise
  const threshold = background + sigma * rms
  if (!Number.isFinite(threshold) || rms < 0)
    throw invalidInput('Expected finite background, nonnegative noise and finite threshold')
  // The sky samples are dead. Reuse their allocation for both labels and the component queue.
  const queue = new Uint32Array(work.buffer, 0, work.length)
  const pending = new Uint8Array(work.buffer, queue.byteLength, work.length)
  for (let i = 0; i < pending.length; i++)
    pending[i] = validSample(frame, i) && (frame.data[i] ?? 0) > threshold ? 1 : 0
  const stars: DetectedStar[] = []
  for (let i = 0; i < pending.length; i++) {
    if (!pending[i]) continue
    pending[i] = 0
    queue[0] = i
    let pixels = 1,
      flux = 0,
      x = 0,
      y = 0,
      xx = 0,
      xy = 0,
      yy = 0,
      peak = -Infinity,
      touchesEdge = false
    for (let cursor = 0; cursor < pixels; cursor++) {
      const j = queue[cursor] ?? 0
      const col = j % width,
        row = Math.floor(j / width)
      const raw = frame.data[j] ?? 0,
        weight = raw - background
      peak = Math.max(raw, peak)
      if (col === 0 || row === 0 || col === width - 1 || row === height - 1) touchesEdge = true
      // Weighted central moments avoid subtracting two large absolute sums far from the origin.
      const dx = col - x,
        dy = row - y
      flux += weight
      x += (weight / flux) * dx
      y += (weight / flux) * dy
      xx += weight * dx * (col - x)
      xy += weight * dx * (row - y)
      yy += weight * dy * (row - y)
      for (let r = Math.max(0, row - 1); r <= Math.min(height - 1, row + 1); r++) {
        for (let c = Math.max(0, col - 1); c <= Math.min(width - 1, col + 1); c++) {
          const neighbor = r * width + c
          if (pending[neighbor]) {
            pending[neighbor] = 0
            queue[pixels++] = neighbor
          }
        }
      }
    }
    if (pixels < min) continue
    xx /= flux
    yy /= flux
    xy /= flux
    const trace = xx + yy,
      split = Math.hypot(xx - yy, 2 * xy)
    if (!Number.isFinite(trace) || !Number.isFinite(split) || !Number.isFinite(flux))
      throw invalidInput('Star moments exceed numeric range')
    stars.push({
      x,
      y,
      pixels,
      peak,
      flux,
      major: Math.sqrt(Math.max(0, (trace + split) / 2)),
      minor: Math.sqrt(Math.max(0, (trace - split) / 2)),
      orientation: 0.5 * Math.atan2(2 * xy, xx - yy),
      fwhm: 2 * Math.sqrt(Math.LN2 * Math.max(0, trace)),
      touchesEdge,
    })
    if (stars.length >= max * 2) {
      stars.sort(byFlux)
      stars.length = max
    }
  }
  stars.sort(byFlux)
  stars.length = Math.min(max, stars.length)
  return { background, noise: rms, threshold, stars }
}
