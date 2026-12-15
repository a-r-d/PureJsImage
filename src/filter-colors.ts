import { cssColor } from './css-color.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import { byte, channelCurves, requireAlpha, rows } from './filter-rows.ts'
import { defaultImageLimits, validateImageDimensions, validateInputSize } from './limits.ts'
import { type ImageFilter, parseBackground } from './pipeline.ts'
import type { PixelRowFilter } from './pixel.ts'
import type { RawPixels } from './raw-output.ts'
import { intToRGBA } from './rgba.ts'
import { snapshot } from './rgba-rows.ts'

function colorBytes(value: string | number) {
  if (typeof value === 'number') return intToRGBA(value)
  const [r, g, b] = parseBackground(cssColor(value))
  return { r, g, b }
}

function invertGray(width: number): PixelRowFilter {
  return (_get, { data: s }, { data: d }, out) => {
    for (let i = 0; i < width; i++) d[out + i] = 255 - Number(s[i])
  }
}

/** Invert HSL lightness while preserving hue, saturation and alpha. */
export function invertLightness(): ImageFilter {
  return rows('adjust', 0, (width, channels) => {
    if (channels === 1) return invertGray(width)
    return (_get, { data: s }, { data: d }, out) => {
      for (let i = 0; i < width * channels; i += channels) {
        const r = Number(s[i]),
          g = Number(s[i + 1]),
          b = Number(s[i + 2])
        // Mirroring lightness leaves chroma unchanged. Shift all three channels equally.
        const offset = 255 - Math.max(r, g, b) - Math.min(r, g, b)
        d[out + i] = r + offset
        d[out + i + 1] = g + offset
        d[out + i + 2] = b + offset
        if (channels === 4) d[out + i + 3] = Number(s[i + 3])
      }
    }
  })
}

/** Invert HSV value while preserving hue, saturation and alpha. Black becomes white. */
export function invertValue(): ImageFilter {
  const factors = new Float64Array(256)
  for (let v = 1; v < 256; v++) factors[v] = (255 - v) / v
  return rows('adjust', 0, (width, channels) => {
    if (channels === 1) return invertGray(width)
    let output: Uint8ClampedArray | undefined
    return (_get, { data: s }, { data }, start) => {
      // ImageScript rounds these values to nearest with ties to even.
      if (!output || output.buffer !== data.buffer) output = new Uint8ClampedArray(data.buffer)
      const out = data.byteOffset + start
      for (let i = 0; i < width * channels; i += channels) {
        const r = Number(s[i]),
          g = Number(s[i + 1]),
          b = Number(s[i + 2])
        const v = Math.max(r, g, b)
        const factor = Number(factors[v])
        output[out + i] = v ? r * factor : 255
        output[out + i + 1] = v ? g * factor : 255
        output[out + i + 2] = v ? b * factor : 255
        if (channels === 4) output[out + i + 3] = Number(s[i + 3])
      }
    }
  })
}

/** Replace RGB and preserve the input alpha. A raw color image is copied once,
 * without row padding, and must have the same dimensions as the input. */
export function recolor(color: string | number | RawPixels): ImageFilter {
  if (typeof color !== 'object') {
    const { r, g, b } = colorBytes(color)
    return channelCurves(
      'adjust',
      new Uint8Array(256).fill(r),
      new Uint8Array(256).fill(g),
      new Uint8Array(256).fill(b),
    )
  }
  const { bytes, w, h, pitch, channels } = snapshot(color, defaultImageLimits)
  const step = channels === 1 ? 0 : 1
  return {
    type: 'adjust',
    checkFormat(format) {
      if (format === 'gray8') throw unsupportedOperation('Recolor requires rgb8 or rgba8 pixels')
    },
    render(width, height, limits, format) {
      if (width !== w || height !== h) throw invalidInput('Recolor image dimensions must match')
      validateImageDimensions(w, h, 1, limits, channels)
      validateInputSize(bytes.length, limits)
      const n = format === 'rgba8' ? 4 : 3
      return {
        top: 0,
        bottom: height,
        filter(_get, { data: s }, { data: d }, out, y) {
          for (let i = 0, p = y * pitch; i < w * n; i += n, p += channels) {
            d[out + i] = Number(bytes[p])
            d[out + i + 1] = Number(bytes[p + step])
            d[out + i + 2] = Number(bytes[p + 2 * step])
            if (n === 4) d[out + i + 3] = Number(s[i + 3])
          }
        },
      }
    },
  }
}

export interface ColorToAlphaOptions {
  /** CSS color or packed 0xRRGGBBAA. Defaults to the top-left pixel. Alpha is ignored. */
  readonly color?: string | number
  /** Relative channel distances at or below this value become transparent. Default 0. */
  readonly transparencyThreshold?: number
  /** Relative channel distances at or above this value keep their original alpha. Default 1. */
  readonly opacityThreshold?: number
}

/** Remove a background color throughout a straight RGBA8 image, including its
 * contribution to partially covered edges. Both thresholds are in [0, 1]. */
export function colorToAlpha(options: ColorToAlphaOptions = {}): ImageFilter {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected color-to-alpha options')
  const { color, transparencyThreshold: low = 0, opacityThreshold: high = 1 } = options
  if (!Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high > 1 || low >= high)
    throw invalidInput('Expected 0 <= transparencyThreshold < opacityThreshold <= 1')
  const key = color === undefined ? undefined : colorBytes(color)
  // Find the minimum foreground coverage that can reproduce each individual
  // channel over this background, then remap coverage through the thresholds.
  function fillCoverage(table: Float64Array, background: number) {
    for (let i = 0; i < 256; i++) {
      if (i === background) continue
      const distance = (i - background) / (i > background ? 255 - background : -background)
      table[i] = Math.min(1, Math.max(0, (distance - low) / (high - low)))
    }
  }
  return rows(
    'adjust',
    0,
    (width) => {
      let bgR = 0,
        bgG = 0,
        bgB = 0
      const red = new Float64Array(256),
        green = new Float64Array(256),
        blue = new Float64Array(256)
      return (_get, { data: s }, { data: d }, out, y) => {
        if (y === 0) {
          bgR = key?.r ?? Number(s[0])
          bgG = key?.g ?? Number(s[1])
          bgB = key?.b ?? Number(s[2])
          fillCoverage(red, bgR)
          fillCoverage(green, bgG)
          fillCoverage(blue, bgB)
        }
        for (let i = 0; i < width * 4; i += 4) {
          const r = Number(s[i]),
            g = Number(s[i + 1]),
            b = Number(s[i + 2])
          const alpha = Math.max(Number(red[r]), Number(green[g]), Number(blue[b]))
          if (alpha === 0 || alpha === 1) {
            d[out + i] = r
            d[out + i + 1] = g
            d[out + i + 2] = b
          } else {
            d[out + i] = byte(bgR + (r - bgR) / alpha)
            d[out + i + 1] = byte(bgG + (g - bgG) / alpha)
            d[out + i + 2] = byte(bgB + (b - bgB) / alpha)
          }
          d[out + i + 3] = Math.round(Number(s[i + 3]) * alpha)
        }
      }
    },
    requireAlpha,
  )
}
