import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { type AstroFrame, validateAstroFrame } from './frame.ts'

export interface LuptonOptions {
  readonly stretch?: number
  readonly q?: number
  readonly minimum?: number
  readonly gains?: readonly [number, number, number]
  readonly maxOutputBytes?: number
  readonly signal?: AbortSignal
}

/** Shared intensity stretch with hue-preserving saturation. Transparent where any band is missing. */
export function luptonRgb(
  red: AstroFrame,
  green: AstroFrame,
  blue: AstroFrame,
  options: LuptonOptions = {},
): Uint8ClampedArray<ArrayBuffer> {
  const {
    stretch = 1,
    q = 8,
    minimum = 0,
    gains = [1, 1, 1],
    maxOutputBytes = 128 * 1024 * 1024,
    signal,
  } = options
  throwIfAborted(signal)
  for (const frame of [red, green, blue]) {
    validateAstroFrame(frame)
    if (frame.width !== red.width || frame.height !== red.height)
      throw invalidInput('Align RGB planes before compositing')
  }
  if (
    !Number.isFinite(minimum) ||
    gains.length !== 3 ||
    !gains.every((v) => Number.isFinite(v) && v >= 0) ||
    !Number.isFinite(stretch) ||
    stretch <= 0 ||
    !Number.isFinite(q) ||
    q < 0 ||
    !Number.isFinite(q / stretch) ||
    !Number.isSafeInteger(maxOutputBytes) ||
    maxOutputBytes < 1
  )
    throw invalidInput('Invalid RGB stretch options')
  if (red.data.length > maxOutputBytes / 4)
    throw limitExceeded('RGB display exceeds maxOutputBytes')
  const rgba = new Uint8ClampedArray(red.data.length * 4)
  const factor = 0.1 / Math.asinh(0.1 * q)
  for (let i = 0; i < red.data.length; i++) {
    if ((i & 16383) === 0) throwIfAborted(signal)
    if (red.mask?.[i] === 0 || green.mask?.[i] === 0 || blue.mask?.[i] === 0) continue
    const r = ((red.data[i] ?? NaN) - minimum) * gains[0]
    const g = ((green.data[i] ?? NaN) - minimum) * gains[1]
    const b = ((blue.data[i] ?? NaN) - minimum) * gains[2]
    const mean = (r + g + b) / 3
    if (!Number.isFinite(mean)) continue
    rgba[4 * i + 3] = 255
    if (mean <= 0) continue
    const scaled = q < 1e-10 ? 1 / stretch : (factor * Math.asinh((q * mean) / stretch)) / mean
    const gain = 255 * Math.min(scaled, 1 / Math.max(r, g, b))
    rgba[4 * i] = r * gain
    rgba[4 * i + 1] = g * gain
    rgba[4 * i + 2] = b * gain
  }
  return rgba
}

export function narrowbandRgb(
  filters: { ha: AstroFrame; oiii: AstroFrame } & (
    | { palette: 'HOO' }
    | { palette: 'SHO'; sii: AstroFrame }
  ),
  options?: LuptonOptions,
): Uint8ClampedArray<ArrayBuffer> {
  if (filters.palette === 'SHO') return luptonRgb(filters.sii, filters.ha, filters.oiii, options)
  if (filters.palette === 'HOO') return luptonRgb(filters.ha, filters.oiii, filters.oiii, options)
  throw invalidInput('Expected SHO or HOO')
}

/** IRAF-style display estimate. Sample once per equal-sized span of valid pixels.
 * Fit a line to sorted samples and clip 2.5 sigma residuals up to five times.
 */
export function zScale(
  frame: AstroFrame,
  options: { samples?: number; contrast?: number; signal?: AbortSignal } = {},
): readonly [number, number] {
  validateAstroFrame(frame)
  const { contrast = 0.25, samples = 1000, signal } = options
  throwIfAborted(signal)
  if (
    !Number.isFinite(contrast) ||
    contrast <= 0 ||
    !Number.isSafeInteger(samples) ||
    samples < 2 ||
    samples > 65536
  )
    throw invalidInput('Expected positive contrast and 2 to 65536 ZScale samples')
  const { data: pixels, mask } = frame
  let count = 0,
    minimum = Infinity,
    maximum = -Infinity
  for (let i = 0; i < pixels.length; i++) {
    const value = pixels[i] ?? NaN
    if (mask?.[i] === 0 || !Number.isFinite(value)) continue
    count++
    if (value < minimum) minimum = value
    if (value > maximum) maximum = value
  }
  if (!count) throw invalidInput('No valid samples for ZScale')
  if (minimum === maximum) return [minimum, maximum]
  const n = Math.min(count, samples)
  const data = new Float64Array(n)
  let seed = 1,
    start = 0,
    seen = 0,
    cursor = 0
  for (let k = 0; k < n; k++) {
    // A fixed seed keeps the stretch reproducible. Vary the offset within
    // each span to avoid locking onto a column or one phase of a Bayer filter.
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const end = Math.floor(((k + 1) * count) / n)
    const rank = start + Math.floor((seed / 0x100000000) * (end - start))
    start = end
    if (count === pixels.length) {
      data[k] = pixels[rank] ?? NaN
      continue
    }
    while (cursor < pixels.length) {
      const i = cursor++
      const value = pixels[i] ?? NaN
      if (mask?.[i] === 0 || !Number.isFinite(value)) continue
      if (seen++ === rank) {
        data[k] = value
        break
      }
    }
  }
  data.sort()
  const low = data[0] ?? 0,
    high = data[n - 1] ?? 0
  if (low === high) return [minimum, maximum]
  const median = (data[Math.floor((n - 1) / 2)] ?? 0) / 2 + (data[Math.floor(n / 2)] ?? 0) / 2
  const skip = new Uint8Array(n)
  const mid = (n - 1) / 2
  let slope = 0
  for (let pass = 0; pass <= 5; pass++) {
    throwIfAborted(signal)
    let sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0,
      m = 0
    for (let i = 0; i < n; i++)
      if (!skip[i]) {
        const y = (data[i] ?? 0) - median
        sx += i
        sy += y
        sxx += i * i
        sxy += i * y
        m++
      }
    if (m < Math.max(5, n / 2)) return [low, high]
    slope = (sxy - (sx * sy) / m) / (sxx - (sx * sx) / m)
    if (pass === 5) break
    const intercept = (sy - slope * sx) / m
    const residual = (i: number) => (data[i] ?? 0) - median - intercept - slope * i
    let squared = 0
    for (let i = 0; i < n; i++) if (!skip[i]) squared += residual(i) ** 2
    const limit = 2.5 * Math.sqrt(squared / m)
    let changed = false
    for (let i = 0; i < n; i++)
      if (!skip[i] && Math.abs(residual(i)) > limit) {
        skip[i] = 1
        changed = true
      }
    if (!changed) break
  }
  const half = (mid * slope) / contrast
  if (!Number.isFinite(half) || half <= 0) return [low, high]
  return [Math.max(low, median - half), Math.min(high, median + half)]
}
