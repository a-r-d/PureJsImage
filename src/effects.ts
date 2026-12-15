import { cssColor } from './css-color.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import { byte, requireAlpha, rows } from './filter-rows.ts'
import type { Image } from './image-core.ts'
import { defaultImageLimits, validateImageDimensions, validateInputSize } from './limits.ts'
import { type ImageFilter, parseBackground } from './pipeline.ts'
import type { RawPixels } from './raw-output.ts'
import { decodeSrgbSample, encodeSrgbSample } from './resize.ts'
import { snapshot } from './rgba-rows.ts'

const rgb: NonNullable<ImageFilter['checkFormat']> = (format) => {
  if (format === 'gray8') throw unsupportedOperation('Expected RGB or RGBA pixels')
}

// Preserve perceptual lightness, replacing a* and b* with the requested D65 tint.
// Project Y once per pixel. All inverse Lab and transfer math is in a 12 KiB table.
export function tint(color: string): ImageFilter {
  const [r, g, b, a] = parseBackground(cssColor(color))
  if (a !== 255) throw invalidInput('Tint requires an opaque color')
  const lut = Float64Array.from({ length: 256 }, (_, n) => decodeSrgbSample(n / 255))
  const red = Number(lut[r]),
    green = Number(lut[g]),
    blue = Number(lut[b])
  const f = (x: number) => (x > 216 / 24389 ? Math.cbrt(x) : (841 / 108) * x + 4 / 29)
  const back = (x: number) => (x > 6 / 29 ? x * x * x : ((x - 4 / 29) * 108) / 841)
  const y0 = f(0.2126729 * red + 0.7151522 * green + 0.072175 * blue)
  const dx = f((0.4124564 * red + 0.3575761 * green + 0.1804375 * blue) / 0.95047) - y0
  const dz = f((0.0193339 * red + 0.119192 * green + 0.9503041 * blue) / 1.08883) - y0
  const table = new Uint8Array(4096 * 3)
  const encoded = (n: number) => byte(255 * encodeSrgbSample(Math.max(0, n)))
  for (let i = 0; i < 4096; i++) {
    const y = i / 4095,
      fy = f(y)
    // Taper chroma at both ends of the lightness range to keep black and white neutral.
    const lightness = (116 * fy - 16) / 100
    const weight = 4 * lightness * (1 - lightness)
    const x = back(fy + weight * dx) * 0.95047,
      z = back(fy + weight * dz) * 1.08883
    table[3 * i] = encoded(3.2404542 * x - 1.5371385 * y - 0.4985314 * z)
    table[3 * i + 1] = encoded(-0.969266 * x + 1.8760108 * y + 0.041556 * z)
    table[3 * i + 2] = encoded(0.0556434 * x - 0.2040259 * y + 1.0572252 * z)
  }
  return rows(
    'adjust',
    0,
    (w, n) =>
      (_get, { data: s }, { data: d }, out) => {
        for (let i = 0; i < w * n; i += n) {
          const index =
            3 *
            Math.round(
              4095 *
                (0.2126729 * Number(lut[Number(s[i])]) +
                  0.7151522 * Number(lut[Number(s[i + 1])]) +
                  0.072175 * Number(lut[Number(s[i + 2])])),
            )
          d[out + i] = Number(table[index])
          d[out + i + 1] = Number(table[index + 1])
          d[out + i + 2] = Number(table[index + 2])
          if (n === 4) d[out + i + 3] = Number(s[i + 3])
        }
      },
    rgb,
  )
}

/** Selectively adjust muted colors. Fully saturated colors and neutrals stay unchanged. */
export function vibrance(amount: number): ImageFilter {
  if (!Number.isFinite(amount) || Math.abs(amount) > 1)
    throw invalidInput('Vibrance must be between -1 and 1')
  return rows(
    'adjust',
    0,
    (w, n) =>
      (_get, { data: s }, { data: d }, out) => {
        for (let i = 0; i < w * n; i += n) {
          const r = Number(s[i]),
            g = Number(s[i + 1]),
            b = Number(s[i + 2])
          const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
          const scale = amount * (1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 255)
          d[out + i] = byte(r + (r - y) * scale)
          d[out + i + 1] = byte(g + (g - y) * scale)
          d[out + i + 2] = byte(b + (b - y) * scale)
          if (n === 4) d[out + i + 3] = Number(s[i + 3])
        }
      },
    rgb,
  )
}

/** Clear white pixels and preserve the existing alpha on all other pixels. */
export function unflatten<I, O extends Uint8Array>(image: Image<I, O>) {
  return image.ensureAlpha().filter(
    rows(
      'adjust',
      0,
      (w) =>
        (_get, { data: s }, { data: d }, out) => {
          d.set(s.subarray(0, w * 4), out)
          for (let i = 0; i < w * 4; i += 4)
            if (s[i] === 255 && s[i + 1] === 255 && s[i + 2] === 255) d[out + i + 3] = 0
        },
      requireAlpha,
    ),
  )
}

export type BooleanOperator = 'and' | 'or' | 'xor' | 'eor'
function checkOperator(op: BooleanOperator) {
  if (op !== 'and' && op !== 'or' && op !== 'xor' && op !== 'eor')
    throw invalidInput('Expected a bitwise operator (and, or, xor)')
}
/** Bitwise operation with an equally sized raw image, including alpha when present. */
export function boolean(operand: RawPixels, op: BooleanOperator): ImageFilter {
  checkOperator(op)
  const { bytes, w, h, pitch, channels } = snapshot(operand, defaultImageLimits)
  return {
    type: 'adjust',
    // AND and XOR can clear alpha bits on an opaque RGBA canvas.
    requiresAlpha: channels === 4 && op !== 'or',
    render(width, height, limits, format) {
      if (
        w !== width ||
        h !== height ||
        format !== (channels === 1 ? 'gray8' : channels === 3 ? 'rgb8' : 'rgba8')
      )
        throw invalidInput('Boolean operand must match size and format')
      validateImageDimensions(w, h, 1, limits, channels)
      validateInputSize(bytes.length, limits)
      return {
        top: 0,
        bottom: h,
        filter(_get, { data: s }, { data: d }, out, y) {
          const p = y * pitch
          if (op === 'and')
            for (let i = 0; i < pitch; i++) d[out + i] = Number(s[i]) & Number(bytes[p + i])
          else if (op === 'or')
            for (let i = 0; i < pitch; i++) d[out + i] = Number(s[i]) | Number(bytes[p + i])
          else for (let i = 0; i < pitch; i++) d[out + i] = Number(s[i]) ^ Number(bytes[p + i])
        },
      }
    },
  }
}

/** Reduce all channels, including alpha, to one gray byte. */
export function bandbool<I, O extends Uint8Array>(image: Image<I, O>, op: BooleanOperator) {
  checkOperator(op)
  return image
    .filter(
      rows('adjust', 0, (w, n) => (_get, { data: s }, { data: d }, out) => {
        for (let i = 0; i < w * n; i += n) {
          let v = Number(s[i])
          for (let c = 1; c < n; c++) {
            const value = Number(s[i + c])
            v = op === 'and' ? v & value : op === 'or' ? v | value : v ^ value
          }
          for (let c = 0; c < n; c++) d[out + i + c] = v
        }
      }),
    )
    .extractChannel('red')
}

const bayer = Uint8Array.of(0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5)
/** A 4x4 ordered quantizer with the requested number of levels per channel. */
export function orderedDither(levels = 2): ImageFilter {
  if (!Number.isInteger(levels) || levels < 2 || levels > 256)
    throw invalidInput('Dither levels must be 2 to 256')
  const table = new Uint8Array(4096)
  const step = 255 / (levels - 1)
  for (let i = 0; i < 16; i++)
    for (let c = 0; c < 256; c++)
      table[i * 256 + c] = byte(step * Math.floor(c / step + (Number(bayer[i]) + 0.5) / 16))
  return rows('adjust', 0, (w, n) => (_get, { data: s }, { data: d }, out, y) => {
    for (let x = 0, i = 0; x < w; x++, i += n) {
      const p = (((y & 3) << 2) + (x & 3)) << 8
      for (let k = 0; k < Math.min(n, 3); k++) d[out + i + k] = Number(table[p + Number(s[i + k])])
      if (n === 4) d[out + i + 3] = Number(s[i + 3])
    }
  })
}

export interface NoiseOptions {
  readonly amount?: number
  readonly seed?: number
}
/** Uniform additive noise with a repeatable sequence per render, shared across RGB for grain. */
function noiseFilter({ amount = 16, seed = 1 }: NoiseOptions, mono: boolean): ImageFilter {
  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    amount > 255 ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff
  )
    throw invalidInput('Expected amplitude 0–255 and unsigned 32-bit seed')
  return rows('adjust', 0, (w, n) => {
    let state = seed
    const scale = amount / 2147483648
    return (_get, { data: s }, { data: d }, out) => {
      for (let i = 0; i < w * n; i += n) {
        for (let k = 0; k < Math.min(n, 3); k++) {
          if (!mono || !k) state = (Math.imul(1664525, state) + 1013904223) >>> 0
          d[out + i + k] = byte(Number(s[i + k]) + state * scale - amount)
        }
        if (n === 4) d[out + i + 3] = Number(s[i + 3])
      }
    }
  })
}
export const noise = (options: NoiseOptions = {}) => noiseFilter(options, false)
export const grain = (options: NoiseOptions = {}) => noiseFilter(options, true)
