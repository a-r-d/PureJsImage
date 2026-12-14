import { blendRow } from '../composite.ts'
import { limitExceeded } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import { parseBackground, type RowFilterPlan, type TextOptions } from '../pipeline.ts'
import { type PixelFormat, pixelStorage } from '../pixel.ts'
import type { WorkBudget } from './outlines.ts'

/** Combine shadow, outline and fill from the same glyph mask using one temporary color row. */
export function textEffects(
  mask: Uint8Array,
  left: number,
  top: number,
  stride: number,
  width: number,
  height: number,
  format: PixelFormat,
  style: Pick<TextOptions, 'stroke' | 'shadow' | 'blend' | 'gradient'> & {
    opacity: number
    color: number
  },
  budget: WorkBudget,
  limits: ImageLimits,
): RowFilterPlan | undefined {
  const { stroke, shadow, opacity, blend = blendRow } = style
  const rows = mask.length / stride
  const radius = stroke?.width ?? 0,
    dx = shadow?.dx ?? 0,
    dy = shadow?.dy ?? 0
  const x0 = Math.max(0, left + Math.min(-radius, dx)),
    x1 = Math.min(width, left + stride + Math.max(radius, dx))
  const y0 = Math.max(0, top + Math.min(-radius, dy)),
    y1 = Math.min(height, top + rows + Math.max(radius, dy))
  if (x1 <= x0 || y1 <= y0) return undefined
  const n = x1 - x0
  if (n * 4 > limits.maxDecodedBytes)
    throw limitExceeded('Text effect row exceeds allocation limit')
  const offsets: [number, number][] = []
  if (stroke)
    for (let j = -radius; j <= radius; j++)
      for (let i = -radius; i <= radius; i++) if (i * i + j * j <= radius ** 2) offsets.push([i, j])
  budget.spend(n * (y1 - y0) * (2 + offsets.length))
  const channels = pixelStorage(format).channels
  const rgba = new Uint8Array(4 * n)
  const ink = [
    style.color >>> 24,
    (style.color >>> 16) & 255,
    (style.color >>> 8) & 255,
    style.color & 255,
  ] as const
  const shade = shadow && parseBackground(shadow.color),
    outline = stroke && parseBackground(stroke.color)
  const sample = (x: number, y: number) =>
    x < 0 || x >= stride || y < 0 || y >= rows ? 0 : Number(mask[y * stride + x])
  return {
    top: y0,
    bottom: y1,
    filter(_rows, center, { data }, offset, y) {
      data.set(center.data, offset)
      if (y < y0 || y >= y1) return
      const paint = (color: typeof shade, kind: 'fill' | 'stroke' | 'shadow') => {
        if (!color?.[3]) return
        for (let i = 0; i < n; i++) {
          const u = x0 + i - left,
            v = y - top
          let alpha = 0
          if (kind === 'stroke') {
            for (const [sx, sy] of offsets) alpha = Math.max(alpha, sample(u + sx, v + sy))
          } else alpha = kind === 'shadow' ? sample(u - dx, v - dy) : sample(u, v)
          rgba[i * 4] = color[0]
          rgba[i * 4 + 1] = color[1]
          rgba[i * 4 + 2] = color[2]
          rgba[i * 4 + 3] = alpha
        }
        if (kind === 'fill') style.gradient?.paint(rgba, x0, y)
        blend(data, offset + x0 * channels, rgba, (opacity * color[3]) / 255, channels, 4)
      }
      paint(shade, 'shadow')
      paint(outline, 'stroke')
      paint(ink, 'fill')
    },
  }
}
