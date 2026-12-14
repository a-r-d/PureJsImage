import { invalidInput } from './errors.ts'

// Separable W3C blend functions in encoded byte space. Round only after compositing.
type Channel = (base: number, source: number) => number
const multiply: Channel = (b, s) => (b * s) / 255
const screen: Channel = (b, s) => b + s - multiply(b, s)
const overlay: Channel = (b, s) => (b <= 127.5 ? multiply(2 * b, s) : screen(2 * b - 255, s))
const softLight: Channel = (b, s) => {
  const x = b / 255
  if (s <= 127.5) return b - (255 - 2 * s) * x * (1 - x)
  const d = x <= 0.25 ? ((16 * x - 12) * x + 4) * x : Math.sqrt(x)
  return b + (2 * s - 255) * (d - x)
}

const blendChannels = {
  add: (b, s) => Math.min(255, b + s),
  multiply,
  screen,
  overlay,
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  'color-dodge': (b, s) => (b === 0 ? 0 : s === 255 ? 255 : Math.min(255, (b * 255) / (255 - s))),
  'color-burn': (b, s) =>
    b === 255 ? 255 : s === 0 ? 0 : Math.max(0, 255 - ((255 - b) * 255) / s),
  'hard-light': (b, s) => overlay(s, b),
  'soft-light': softLight,
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * multiply(b, s),
} satisfies Record<string, Channel>

export type BlendMode = keyof typeof blendChannels
export type CompositeBlend = (
  row: Uint8Array,
  target: number,
  source: Uint8Array,
  opacity: number,
  channels: 1 | 3 | 4,
  sourceChannels: 1 | 3 | 4,
) => void

/** Select a separable color blend once for the whole overlay or text run. */
export function blendMode(mode: BlendMode): CompositeBlend {
  if (typeof mode !== 'string' || !Object.hasOwn(blendChannels, mode))
    throw invalidInput('Invalid blend mode')
  const blend = blendChannels[mode]
  return (row, target, source, opacity, channels, sourceChannels) =>
    blendColorRow(row, target, source, opacity, channels, sourceChannels, blend)
}

// Only the intersection of source and backdrop receives the blended color.
// Source-only and backdrop-only coverage retain their respective straight colors.
function blendColorRow(
  row: Uint8Array,
  target: number,
  source: Uint8Array,
  opacity: number,
  channels: 1 | 3 | 4,
  sourceChannels: 1 | 3 | 4,
  blend: Channel,
): void {
  const step = sourceChannels === 1 ? 0 : 1
  const count = channels === 1 ? 1 : 3
  for (let i = 0; i < source.length; i += sourceChannels, target += channels) {
    const sa = (sourceChannels === 4 ? (source[i + 3] ?? 0) : 255) * opacity
    if (sa === 0) continue
    const ba = channels === 4 ? (row[target + 3] ?? 0) : 255
    const overlap = sa * ba
    const baseOnly = ba * (255 - sa)
    const sourceOnly = sa * (255 - ba)
    const total = sa * 255 + baseOnly
    if (channels === 4) row[target + 3] = Math.round(total / 255)
    for (let c = 0; c < count; c++) {
      const b = row[target + c] ?? 0
      const s =
        channels === 1 && step
          ? 0.2126 * (source[i] ?? 0) +
            0.7152 * (source[i + 1] ?? 0) +
            0.0722 * (source[i + 2] ?? 0)
          : (source[i + c * step] ?? 0)
      row[target + c] = Math.round((b * baseOnly + s * sourceOnly + blend(b, s) * overlap) / total)
    }
  }
}
