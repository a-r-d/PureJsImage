import { invalidInput } from './errors.ts'
import type { RawPixels } from './raw-output.ts'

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

const checkedRows = (pixels: RawPixels, channels: 1 | 4): Uint8Array => {
  const { width, height, stride, data } = pixels
  if (
    !(data instanceof Uint8Array) ||
    !Number.isSafeInteger(width) ||
    width < 1 ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    !Number.isSafeInteger(stride) ||
    stride < width * channels ||
    (height - 1) * stride + width * channels > data.byteLength
  )
    throw invalidInput('Invalid raw pixel dimensions, stride or byte data')
  return data
}

const rgbaData = (pixels: RawPixels): Uint8Array => {
  if (pixels?.format !== 'rgba8' || pixels.alpha !== 'straight')
    throw invalidInput('Expected straight-alpha rgba8 raw pixels')
  return checkedRows(pixels, 4)
}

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
  for (let row = 0; row < height; row++) {
    const dy = row - y
    const dySquared = dy * dy
    for (let col = 0, i = row * stride + 3; col < width; col++, i += 4) {
      const dx = col - x
      const coverage = r - Math.sqrt(dx * dx + dySquared)
      if (coverage < 1) data[i] = Math.max(0, coverage * 255)
    }
  }
  return pixels
}

/**
 * Scale alpha in place by a gray8 sample or mean RGB divided by 255, truncating to a byte.
 * For straight rgba8 sources, ignore alpha. Round offsets and clip to the intersection.
 * Source and destination byte views must not overlap.
 */
export const mask = <T extends RawPixels>(
  pixels: T,
  source: RawPixels,
  options: Readonly<{ x?: number; y?: number }> = {},
): T => {
  const data = rgbaData(pixels)
  const gray = source?.format === 'gray8' && source.alpha === 'none'
  const input = gray ? checkedRows(source, 1) : rgbaData(source)
  if (
    input.buffer === data.buffer &&
    input.byteOffset < data.byteOffset + data.byteLength &&
    data.byteOffset < input.byteOffset + input.byteLength
  )
    throw invalidInput('Mask and destination byte views must not overlap')
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected mask options')
  const { x = 0, y = 0 } = options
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
  for (let row = y0; row < y1; row++) {
    let src = (row - top) * source.stride + start
    let dst = row * pixels.stride + x0 * 4 + 3
    if (gray) {
      for (let col = x0; col < x1; col++, dst += 4, src++)
        data[dst] = (data[dst] ?? 0) * ((input[src] ?? 0) / 255)
    } else {
      for (let col = x0; col < x1; col++, dst += 4, src += 4) {
        const mean = ((input[src] ?? 0) + (input[src + 1] ?? 0) + (input[src + 2] ?? 0)) / 3
        data[dst] = (data[dst] ?? 0) * (mean / 255)
      }
    }
  }
  return pixels
}
