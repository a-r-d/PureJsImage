import { cssColor } from './css-color.ts'
import { invalidInput } from './errors.ts'
import { parseBackground } from './pipeline.ts'

export interface GradientStop {
  readonly offset: number
  readonly color: string
}
type Position = { readonly x: number; readonly y: number }
export interface Gradient {
  /** Apply color to a single RGBA row, multiplying its existing coverage. */
  paint(row: Uint8Array, left: number, top: number): void
}

export function gradientTable(stops: readonly GradientStop[]) {
  if (!Array.isArray(stops) || stops.length < 2 || stops.length > 64)
    throw invalidInput('Expected 2 to 64 gradient stops')
  const table = new Uint8Array(1025 * 4)
  let previous = -1
  let last: readonly number[] = []
  let index = 0
  for (const stop of stops) {
    if (
      !stop ||
      !Number.isFinite(stop.offset) ||
      stop.offset < 0 ||
      stop.offset < previous ||
      stop.offset > 1
    )
      throw invalidInput('Expected ordered gradient offsets from 0 to 1')
    const rgba = parseBackground(cssColor(stop.color))
    for (; index < 1024 * stop.offset; index++) {
      const t = (index / 1024 - previous) / (stop.offset - previous)
      for (let c = 0; c < 4; c++)
        table[index * 4 + c] =
          previous < 0
            ? Number(rgba[c])
            : Math.round(Number(last[c]) * (1 - t) + Number(rgba[c]) * t)
    }
    last = rgba
    previous = stop.offset
  }
  for (; index <= 1024; index++) table.set(last, index * 4)
  return table
}

// Work in gradient coordinates. SVG uses a separate scale on each bounding-box axis.
export function gradient(
  table: Uint8Array,
  radial: boolean,
  x: number,
  y: number,
  dx: number,
  dy: number,
  scaleX = 1,
  scaleY = 1,
): Gradient {
  const divisor = radial ? dx : dx * dx + dy * dy
  if (
    ![x, y, dx, dy, scaleX, scaleY, divisor].every(Number.isFinite) ||
    divisor <= 0 ||
    scaleX <= 0 ||
    scaleY <= 0 ||
    !Number.isFinite(1 / divisor)
  )
    throw invalidInput('Invalid gradient geometry')
  return Object.freeze<Gradient>({
    paint(row, left, top) {
      const v = (top + 0.5 - y) / scaleY
      for (let i = 0; i < row.length; i += 4) {
        const u = (left + i / 4 + 0.5 - x) / scaleX
        const t = (radial ? Math.sqrt(u * u + v * v) : u * dx + v * dy) / divisor
        const p = Math.round(Math.min(1, Math.max(0, t)) * 1024) * 4
        row[i] = Number(table[p])
        row[i + 1] = Number(table[p + 1])
        row[i + 2] = Number(table[p + 2])
        row[i + 3] = Math.round((Number(row[i + 3]) * Number(table[p + 3])) / 255)
      }
    },
  })
}
export function linearGradient(
  from: Position,
  to: Position,
  stops: readonly GradientStop[],
): Gradient {
  return gradient(gradientTable(stops), false, from.x, from.y, to.x - from.x, to.y - from.y)
}
export function radialGradient(
  center: Position,
  radius: number,
  stops: readonly GradientStop[],
): Gradient {
  return gradient(gradientTable(stops), true, center.x, center.y, radius, 0)
}
