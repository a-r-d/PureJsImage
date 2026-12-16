import type { PixelColorSemantics } from './color.ts'
import type { Background } from './pipeline.ts'
import { canvasColorSpace } from './pipeline-color.ts'

export const decodeSrgbSample = (encoded: number): number =>
  encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4

export const encodeSrgbSample = (linear: number): number =>
  linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055

export const srgb8ToLinear = /* @__PURE__ */ Float64Array.from({ length: 256 }, (_value, index) =>
  decodeSrgbSample(index / 255),
)

function unpackBackground(background?: Background): [number, number, number, number] {
  if (!background || background === 'transparent') return [0, 0, 0, 0]
  const value = Number.parseInt(background.slice(1), 16)
  const alpha = background.length === 9
  const rgb = alpha ? value >>> 8 : value
  return [rgb >>> 16, (rgb >>> 8) & 255, rgb & 255, alpha ? value & 255 : 255]
}

export const parseBackground: (
  background?: Background,
) => readonly [number, number, number, number] = unpackBackground

type Space = ReturnType<typeof canvasColorSpace>

// Only color samples pass through a transfer curve. Alpha is always coverage.
function mapColors(channels: number, table: Uint8Array) {
  const colors = Math.min(channels, 3)
  return (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i += channels)
      for (let j = i; j < i + colors; j++) bytes[j] = table[Number(bytes[j])] ?? 0
  }
}

export function toSrgb(channels: number, exponent: number) {
  return mapColors(
    channels,
    Uint8Array.from({ length: 256 }, (_, i) =>
      Math.round(255 * encodeSrgbSample((i / 255) ** exponent)),
    ),
  )
}

// Linear sRGB to Display P3 (D65). Both use the sRGB encoding curve.
function toP3(bytes: Uint8Array | number[], channels: number, deep = false) {
  const encode = (v: number) =>
    deep ? 255 * encodeSrgbSample(v) : Math.round(255 * encodeSrgbSample(v))
  for (let i = 0; i < bytes.length; i += channels) {
    const r = srgb8ToLinear[Number(bytes[i])] ?? 0
    const g = srgb8ToLinear[Number(bytes[i + 1])] ?? 0
    const b = srgb8ToLinear[Number(bytes[i + 2])] ?? 0
    bytes[i] = encode(0.822462 * r + 0.177538 * g)
    bytes[i + 1] = encode(0.033194 * r + 0.966806 * g)
    bytes[i + 2] = encode(0.017083 * r + 0.072397 * g + 0.91052 * b)
  }
}

export function fromSrgb(channels: number, target: Space) {
  if (typeof target === 'number')
    return mapColors(
      channels,
      Uint8Array.from(srgb8ToLinear, (v) => Math.round(255 * v ** (1 / target))),
    )
  if (target === 'display-p3' && channels !== 1) return (bytes: Uint8Array) => toP3(bytes, channels)
}

// Hex colors are sRGB. Keep fractional values until native samples are written.
export function canvasBackground(
  background?: Background,
  color?: PixelColorSemantics,
  deep = false,
) {
  const rgba = unpackBackground(background)
  const target = canvasColorSpace(color)
  if (typeof target === 'number') {
    for (let i = 0; i < 3; i++) {
      const v = 255 * (srgb8ToLinear[Number(rgba[i])] ?? 0) ** (1 / target)
      rgba[i] = deep ? v : Math.round(v)
    }
  } else if (target === 'display-p3') toP3(rgba, 4, deep)
  return rgba
}
