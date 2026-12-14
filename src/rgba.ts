import { invalidInput, limitExceeded } from './errors.ts'
import type { RawPixels } from './raw-output.ts'
import {
  type CornerRadii,
  checkedRows,
  checkMaskChannel,
  circleRow,
  cornerRadii,
  type MaskChannel,
  maskRow,
  maskSamples,
  prepareCorners,
} from './rgba-rows.ts'
import { differs, trimScanner } from './trim-bounds.ts'

export { type BlendMode, blendMode } from './blend.ts'
export type { CompositeLayer } from './pipeline.ts'
export { type CornerRadii, circleMask, pixelMask, rawOverlay, roundedMask } from './rgba-rows.ts'

const isByte = (value: number) => Number.isInteger(value) && value >= 0 && value <= 255

const checkColor = (color: number) => {
  if (!Number.isInteger(color) || color < 0 || color > 0xffffffff)
    throw invalidInput('Expected an unsigned 32-bit RGBA color')
}

const pack = (r: number, g: number, b: number, a: number) =>
  ((r << 24) | (g << 16) | (b << 8) | a) >>> 0

/** Pack four integer bytes into an unsigned 0xRRGGBBAA color. */
export const rgbaToInt = (r: number, g: number, b: number, a: number): number => {
  if (!isByte(r) || !isByte(g) || !isByte(b) || !isByte(a))
    throw invalidInput('RGBA channels must be integers from 0 to 255')
  return pack(r, g, b, a)
}

/** Unpack an unsigned 0xRRGGBBAA color into four integer bytes. */
export const intToRGBA = (color: number) => {
  checkColor(color)
  return { r: color >>> 24, g: (color >>> 16) & 255, b: (color >>> 8) & 255, a: color & 255 }
}

const rgbaData = (pixels: RawPixels): Uint8Array => {
  if (pixels?.format !== 'rgba8' || pixels.alpha !== 'straight')
    throw invalidInput('Expected straight-alpha rgba8 raw pixels')
  return checkedRows(pixels, 4)
}

const overlaps = (a: Uint8Array, b: Uint8Array) =>
  a.buffer === b.buffer &&
  a.byteOffset < b.byteOffset + b.byteLength &&
  b.byteOffset < a.byteOffset + a.byteLength

const pixelOffset = (pixels: RawPixels, x: number, y: number) => {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw invalidInput('Pixel coordinates must be finite numbers')
  const column = Math.max(0, Math.min(Math.round(x), pixels.width - 1))
  const row = Math.max(0, Math.min(Math.round(y), pixels.height - 1))
  return row * pixels.stride + column * 4
}

/** Read 0xRRGGBBAA at the nearest pixel, clamping coordinates to the image edges. */
export const getPixelColor = (pixels: RawPixels, x: number, y: number): number => {
  const data = rgbaData(pixels)
  const i = pixelOffset(pixels, x, y)
  return pack(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0, data[i + 3] ?? 0)
}

/** Write 0xRRGGBBAA in place, rounding and clamping coordinates like Jimp 1.7. */
export const setPixelColor = <T extends RawPixels>(
  pixels: T,
  color: number,
  x: number,
  y: number,
): T => {
  checkColor(color)
  const data = rgbaData(pixels)
  const i = pixelOffset(pixels, x, y)
  data[i] = color >>> 24
  data[i + 1] = color >>> 16
  data[i + 2] = color >>> 8
  data[i + 3] = color
  return pixels
}

/** True if at least one pixel has alpha below 255. Ignores row padding. */
export const hasAlpha = (pixels: RawPixels): boolean => {
  const data = rgbaData(pixels)
  const { width, height, stride } = pixels
  for (let y = 0; y < height; y++) {
    const end = y * stride + width * 4
    for (let i = y * stride + 3; i < end; i += 4) if (data[i] !== 255) return true
  }
  return false
}

const comparisonTolerance = (options: Readonly<{ tolerance?: number }>) => {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected pixel comparison options')
  const { tolerance = 0 } = options
  if (!isByte(tolerance)) throw invalidInput('Tolerance must be an integer from 0 to 255')
  return tolerance
}

/**
 * Find the smallest crop around pixels that differ from the top-left pixel or an
 * explicit 0xRRGGBBAA border color. Padding is in whole pixels, clipped to the frame.
 * If every pixel matches, return the full frame and empty: true. Leaves the input intact.
 * As in diff(), tolerance applies to alpha and unrounded premultiplied RGB.
 */
export const trimBounds = (
  pixels: RawPixels,
  options: Readonly<{ color?: number; tolerance?: number; padding?: number }> = {},
) => {
  const data = rgbaData(pixels)
  const tolerance = comparisonTolerance(options)
  const { color, padding = 0 } = options
  if (!Number.isSafeInteger(padding) || padding < 0)
    throw invalidInput('Padding must be a nonnegative safe integer')
  let border = data
  if (color !== undefined) {
    checkColor(color)
    border = Uint8Array.of(color >>> 24, color >>> 16, color >>> 8, color)
  }
  const { width, height, stride } = pixels
  const scan = trimScanner(width, height, 4, tolerance, padding, border)
  for (let y = 0; y < height; y++) scan.row(data, y * stride, y)
  return scan.result()
}

/**
 * Count changed pixels in equal-sized straight-alpha rgba8 images. A pixel changes
 * when alpha or any unrounded premultiplied RGB channel differs by more than the
 * integer tolerance (0–255, default 0). Hidden RGB at alpha zero is ignored.
 * The changed region is null for a match. An optional separate rgba8 output receives
 * opaque red for mismatches and transparent black for matches. No image is allocated.
 */
export const diff = (
  before: RawPixels,
  after: RawPixels,
  options: Readonly<{ tolerance?: number; output?: RawPixels }> = {},
) => {
  const a = rgbaData(before)
  const b = rgbaData(after)
  const tolerance = comparisonTolerance(options)
  const { width, height } = before
  if (after.width !== width || after.height !== height)
    throw invalidInput('Compared images must have the same dimensions')
  const { output } = options
  const out = output === undefined ? undefined : rgbaData(output)
  if (output && (output.width !== width || output.height !== height))
    throw invalidInput('Diff output must have the same dimensions as the inputs')
  if (out && (overlaps(out, a) || overlaps(out, b)))
    throw invalidInput('Diff output byte view must not overlap either input')

  let left = width
  let right = 0
  let top = height
  let bottom = 0
  let mismatches = 0
  const stride = output?.stride ?? 0
  for (let y = 0; y < height; y++) {
    let i = y * before.stride
    let j = y * after.stride
    for (let x = 0, k = y * stride; x < width; x++, i += 4, j += 4, k += 4) {
      const changed = differs(a, i, b, j, tolerance)
      if (out) {
        out[k] = changed ? 255 : 0
        out[k + 1] = 0
        out[k + 2] = 0
        out[k + 3] = changed ? 255 : 0
      }
      if (!changed) continue
      mismatches++
      left = Math.min(left, x)
      right = Math.max(right, x + 1)
      top = Math.min(top, y)
      bottom = y + 1
    }
  }
  return {
    mismatches,
    fraction: mismatches / (width * height),
    region: mismatches ? { x: left, y: top, width: right - left, height: bottom - top } : null,
  }
}

/**
 * Cut a circle in place, sampling at integer pixel coordinates. By default the center is
 * (width / 2, height / 2) and the radius is half the shorter side, also used for zero.
 * Like Jimp 1.7, the one-pixel inner rim replaces alpha and can reveal hidden RGB.
 * Pixels farther inside keep their alpha. Pixels on or outside the circle get zero alpha.
 */
export const circle = <T extends RawPixels>(
  pixels: T,
  options: Readonly<{ x?: number; y?: number; radius?: number }> = {},
): T => {
  const data = rgbaData(pixels)
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected circle options')
  const { width, height, stride } = pixels
  const { x = width / 2, y = height / 2, radius = 0 } = options
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius < 0)
    throw invalidInput('Expected finite circle coordinates and a nonnegative finite radius')
  const r = radius || Math.min(width, height) / 2
  for (let row = 0; row < height; row++) circleRow(data, row * stride + 3, width, x, row - y, r)
  return pixels
}

/**
 * Round the corners of a straight rgba8 image in place. One radius in pixels applies
 * to all corners. Omitted corners stay square. If adjacent radii exceed an edge,
 * all radii shrink in proportion. Antialiasing multiplies the existing alpha.
 */
export const roundCorners = <T extends RawPixels>(
  pixels: T,
  options: Readonly<{ radius: number | CornerRadii }>,
): T => {
  const data = rgbaData(pixels)
  const { width, height, stride } = pixels
  const round = prepareCorners(width, height, cornerRadii(options))
  if (round) for (let y = 0; y < height; y++) round(data, y * stride, y)
  return pixels
}

/**
 * Scale alpha in place. 'mean' (default) averages RGB and ignores mask alpha,
 * truncating like Jimp 1.7. 'luminance' uses sRGB luminance times mask alpha
 * like Jimp 2.3. 'alpha' uses only mask alpha. Gray8 supplies the sample directly.
 * Round offsets and clip to the intersection. Byte views must not overlap.
 */
export const mask = <T extends RawPixels>(
  pixels: T,
  source: RawPixels,
  options: Readonly<{ x?: number; y?: number; channel?: MaskChannel }> = {},
): T => {
  const data = rgbaData(pixels)
  const gray = source?.format === 'gray8' && source.alpha === 'none'
  const input = gray ? checkedRows(source, 1) : rgbaData(source)
  if (overlaps(input, data)) throw invalidInput('Mask and destination byte views must not overlap')
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected mask options')
  const { x = 0, y = 0, channel = 'mean' } = options
  checkMaskChannel(channel)
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw invalidInput('Mask offsets must be finite numbers')
  const left = Math.round(x)
  const top = Math.round(y)
  const x0 = Math.max(0, left)
  const y0 = Math.max(0, top)
  const x1 = Math.min(pixels.width, left + source.width)
  const y1 = Math.min(pixels.height, top + source.height)
  if (x0 >= x1 || y0 >= y1) return pixels
  const start = (x0 - left) * (gray ? 1 : 4)
  const samples = maskSamples(channel, gray)
  for (let row = y0; row < y1; row++) {
    const src = (row - top) * source.stride + start
    const dst = row * pixels.stride + x0 * 4 + 3
    maskRow(data, dst, x1 - x0, input, src, samples, 1)
  }
  return pixels
}
export { joinChannel, type Layer, layers, type PorterDuff, replaceChannel } from './layers.ts'

/** Jimp-style squared color difference on packed 0xRRGGBBAA. May exceed one for differing alpha. */
export function colorDiff(first: number, second: number) {
  const a = intToRGBA(first),
    b = intToRGBA(second)
  const channel = (v: number) => Math.max(v * v, (v + a.a - b.a) ** 2)
  return (channel(b.r - a.r) + channel(b.g - a.g) + channel(b.b - a.b)) / (3 * 255 * 255)
}

/** Fill the four-connected component on an existing bitmap. Mark before mutating so
 * a scratch limit failure leaves every input byte intact. */
export function floodFill<T extends RawPixels>(
  pixels: T,
  x: number,
  y: number,
  color: number,
  options: { readonly tolerance?: number; readonly maxWorkingBytes?: number } = {},
): T {
  const data = rgbaData(pixels)
  const { width, height, stride } = pixels
  const { tolerance = 0, maxWorkingBytes = 16 * 1024 * 1024 } = options
  if (
    !Number.isInteger(x) ||
    x < 0 ||
    x >= width ||
    !Number.isInteger(y) ||
    y < 0 ||
    y >= height ||
    !isByte(tolerance) ||
    !Number.isSafeInteger(maxWorkingBytes) ||
    maxWorkingBytes < 0
  )
    throw invalidInput('Invalid flood fill seed, tolerance or memory limit')
  const value = intToRGBA(color)
  const start = y * stride + 4 * x
  const r = Number(data[start]),
    g = Number(data[start + 1]),
    b = Number(data[start + 2]),
    a = Number(data[start + 3])
  if (!tolerance && pack(r, g, b, a) === color) return pixels
  const area = width * height
  const bytes = Math.ceil(area / 8)
  const capacity = Math.min(area, Math.floor((maxWorkingBytes - bytes) / 4))
  if (capacity < 1 || area > 0xffffffff) throw limitExceeded('Flood fill scratch limit exceeded')
  const visited = new Uint8Array(bytes)
  let stack = new Uint32Array(Math.min(capacity, 1024))
  let count = 0
  function matches(i: number) {
    if (Number(visited[i >>> 3]) & (1 << (i & 7))) return false
    const p = Math.floor(i / width) * stride + 4 * (i % width)
    return (
      Math.abs(Number(data[p]) - r) <= tolerance &&
      Math.abs(Number(data[p + 1]) - g) <= tolerance &&
      Math.abs(Number(data[p + 2]) - b) <= tolerance &&
      Math.abs(Number(data[p + 3]) - a) <= tolerance
    )
  }
  function push(i: number) {
    if (count === stack.length) {
      const next = Math.min(stack.length * 2, capacity - stack.length)
      if (next <= count) throw limitExceeded('Flood fill span limit exceeded')
      const larger = new Uint32Array(next)
      larger.set(stack)
      stack = larger
    }
    stack[count++] = i
  }
  push(y * width + x)
  while (count) {
    const i = Number(stack[--count])
    if (!matches(i)) continue
    const first = i - (i % width),
      end = first + width
    let j = i,
      up = false,
      down = false
    while (j > first && matches(j - 1)) j--
    for (; j < end && matches(j); j++) {
      visited[j >>> 3] = Number(visited[j >>> 3]) | (1 << (j & 7))
      const above = j >= width && matches(j - width),
        below = j + width < area && matches(j + width)
      if (above && !up) push(j - width)
      if (below && !down) push(j + width)
      up = above
      down = below
    }
  }
  for (let k = 0; k < bytes; k++) {
    let bits = Number(visited[k])
    while (bits) {
      const i = k * 8 + 31 - Math.clz32(bits & -bits)
      const p = Math.floor(i / width) * stride + 4 * (i % width)
      data[p] = value.r
      data[p + 1] = value.g
      data[p + 2] = value.b
      data[p + 3] = value.a
      bits &= bits - 1
    }
  }
  return pixels
}
