import { invalidInput, limitExceeded } from '../errors.ts'
import type { Gradient } from '../gradient.ts'
import type { Outline, WorkBudget } from '../text/outlines.ts'
import { type RasterShape, type Rect, rasterize } from '../text/raster.ts'

type Contour = readonly { readonly x: number; readonly y: number }[]

type Color = readonly [number, number, number, number]

// Keep even nearly horizontal edges at a finite slope. This grid is much
// finer than a coverage byte, and exactly representable at the coordinate cap.
function coordinate(value: number): number {
  if (!Number.isFinite(value)) throw invalidInput('Non-finite SVG coordinate')
  if (Math.abs(value) > 10_000_000) throw limitExceeded('SVG coordinate limit exceeded')
  return Math.round(value * 1_048_576) / 1_048_576
}

export interface SvgClip extends Rect {
  mask: Uint8Array
}

function intersect(mask: Uint8Array, rect: Rect, clip: SvgClip) {
  const left = Math.max(0, clip.left - rect.left)
  const right = Math.min(rect.width, clip.left + clip.width - rect.left)
  for (let y = 0; y < rect.height; y++) {
    const row = y * rect.width
    const cy = rect.top + y - clip.top
    if (cy < 0 || cy >= clip.height || right <= left) {
      mask.fill(0, row, row + rect.width)
      continue
    }
    mask.fill(0, row, row + left)
    mask.fill(0, row + right, row + rect.width)
    const offset = cy * clip.width + rect.left - clip.left
    for (let x = left; x < right; x++)
      mask[row + x] = Math.round((Number(mask[row + x]) * Number(clip.mask[offset + x])) / 255)
  }
}

export function composite(
  target: Uint8Array,
  width: number,
  clip: Rect,
  mask: Uint8Array,
  color: Color,
  paint?: Gradient,
  path?: SvgClip,
): void {
  if (path) intersect(mask, clip, path)
  // Straight-alpha source over. Keep coverage times opacity unrounded until
  // after compositing, including over a translucent destination.
  let [red, green, blue, alpha] = color
  const rgba = paint ? new Uint8Array(clip.width * 4) : undefined
  let source = 0
  for (let row = 0; row < clip.height; row++) {
    if (paint && rgba) {
      rgba.fill(color[3])
      paint.paint(rgba, clip.left, clip.top + row)
    }
    let dst = ((clip.top + row) * width + clip.left) * 4
    const end = source + clip.width
    for (; source < end; source++, dst += 4) {
      if (rgba) {
        const p = (source + clip.width - end) * 4
        red = Number(rgba[p])
        green = Number(rgba[p + 1])
        blue = Number(rgba[p + 2])
        alpha = Number(rgba[p + 3])
      }
      const opacity = (mask[source] ?? 0) * alpha
      if (!opacity) continue
      const behind = (target[dst + 3] ?? 0) * (65025 - opacity)
      if (!behind) {
        const coverage = Math.round(opacity / 255)
        if (!coverage) continue
        target[dst] = red
        target[dst + 1] = green
        target[dst + 2] = blue
        target[dst + 3] = coverage
        continue
      }
      const front = opacity * 255
      const total = front + behind
      target[dst] = Math.round((red * front + (target[dst] ?? 0) * behind) / total)
      target[dst + 1] = Math.round((green * front + (target[dst + 1] ?? 0) * behind) / total)
      target[dst + 2] = Math.round((blue * front + (target[dst + 2] ?? 0) * behind) / total)
      target[dst + 3] = Math.round(total / 65025)
    }
  }
}

/** Share scan conversion and blending work across every shape and label in one SVG. */
export function createSvgWorkBudget(): WorkBudget {
  return {
    remaining: 64 * 1024 * 1024,
    spend(count) {
      this.remaining -= count
      if (this.remaining < 0) throw limitExceeded('SVG raster work limit exceeded')
    },
  }
}

export function createSvgRaster(
  target: Uint8Array,
  width: number,
  height: number,
  budget = createSvgWorkBudget(),
) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    target.length !== width * height * 4
  )
    throw invalidInput('Invalid SVG raster dimensions')
  if (width > 65536 || height > 65536 || width * height > 16 * 1024 * 1024)
    throw limitExceeded('SVG canvas limit exceeded')

  return (
    contours: readonly Contour[],
    color: Color,
    paint?: Gradient,
    path?: SvgClip,
    evenOdd = false,
  ): void => {
    const area = coverage(contours, width, height, budget, color[3] !== 0, evenOdd)
    if (area) composite(target, width, area, area.mask, color, paint, path)
  }
}

export function coverage(
  contours: readonly Contour[],
  width: number,
  height: number,
  budget: WorkBudget,
  visible = true,
  evenOdd = false,
): SvgClip | undefined {
  return unionCoverage([{ contours, evenOdd }], width, height, budget, visible)
}

export function unionCoverage(
  shapes: readonly { contours: readonly Contour[]; evenOdd: boolean }[],
  width: number,
  height: number,
  budget: WorkBudget,
  visible = true,
): SvgClip | undefined {
  const outlines: RasterShape[] = []
  let left = width
  let top = height
  let right = 0
  let bottom = 0
  for (const { contours, evenOdd } of shapes) {
    budget.spend(contours.length + 1)
    let length = 0
    for (const contour of contours) {
      if (visible && contour.length >= 3) length += contour.length
      else {
        // Invisible geometry must meet the same coordinate limits.
        for (const point of contour) {
          coordinate(point.x)
          coordinate(point.y)
        }
      }
    }
    if (length > 65536) throw limitExceeded('SVG shape point limit exceeded')
    if (!length) continue
    budget.spend(length)
    const outline: Outline = {
      x: new Float64Array(length),
      y: new Float64Array(length),
      flags: new Uint8Array(length),
      length,
    }
    let x0 = width,
      x1 = 0,
      y0 = height,
      y1 = 0
    let i = 0
    // The shared outline rasterizer uses upward Y, on-curve bit 0
    // and contour-end bit 1. Open paths are implicitly closed during filling.
    for (const contour of contours) {
      if (contour.length < 3) continue
      for (const point of contour) {
        const x = coordinate(point.x)
        const y = coordinate(point.y)
        x0 = Math.min(x0, x)
        y0 = Math.min(y0, y)
        x1 = Math.max(x1, x)
        y1 = Math.max(y1, y)
        outline.x[i] = x
        outline.y[i] = -y
        outline.flags[i++] = 1
      }
      outline.flags[i - 1] = 3
    }
    // Off-canvas siblings must not expand a small clip to the entire canvas.
    if (x0 >= width || x1 <= 0 || y0 >= height || y1 <= 0) continue
    left = Math.min(left, x0)
    top = Math.min(top, y0)
    right = Math.max(right, x1)
    bottom = Math.max(bottom, y1)
    outlines.push({ outline, evenOdd })
  }
  left = Math.max(0, Math.floor(left))
  top = Math.max(0, Math.floor(top))
  right = Math.min(width, Math.ceil(right))
  bottom = Math.min(height, Math.ceil(bottom))
  if (right <= left || bottom <= top) return
  const clip = { left, top, width: right - left, height: bottom - top }
  // Pay for blending separately. rasterize charges mask, edges, crossings and spans.
  budget.spend(clip.width * clip.height)
  return { ...clip, mask: rasterize(outlines, 1, clip, budget) }
}
