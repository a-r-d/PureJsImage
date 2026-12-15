import { cssColor } from '../css-color.ts'
import { limitExceeded, unsupportedOperation } from '../errors.ts'
import { type Gradient, type GradientStop, gradient, gradientTable } from '../gradient.ts'
import { parseBackground } from '../pipeline.ts'
import { type Matrix, scalar } from './geometry.ts'
import type { SvgElement, Tag } from './markup.ts'
import type { PathPoint } from './path.ts'

function attributes(tag: Tag, allowed: string[]) {
  for (const key of tag.attrs.keys())
    if (!allowed.includes(key)) throw unsupportedOperation('Unsupported SVG definition attribute')
}
const unit = (value: string) =>
  value.endsWith('%') ? scalar(value.slice(0, -1)) / 100 : scalar(value)
export function readGradient(tag: SvgElement) {
  const { name, attrs } = tag
  const radial = name === 'radialGradient'
  if (!radial && name !== 'linearGradient') throw unsupportedOperation('Unsupported SVG definition')
  attributes(tag, [
    'id',
    'gradientUnits',
    ...(radial ? ['cx', 'cy', 'r', 'fx', 'fy'] : ['x1', 'x2', 'y1', 'y2']),
  ])
  const units = attrs.get('gradientUnits') ?? 'objectBoundingBox'
  if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse')
    throw unsupportedOperation('Unsupported SVG gradient units')
  const local = units === 'objectBoundingBox'
  function coord(key: string, fallback: number) {
    const value = attrs.get(key)
    if (local) return value === undefined ? fallback : unit(value)
    if (value === undefined || value.endsWith('%'))
      throw unsupportedOperation('Specify numeric coordinates for userSpaceOnUse')
    return scalar(value)
  }
  const x = radial ? coord('cx', 0.5) : coord('x1', 0),
    y = radial ? coord('cy', 0.5) : coord('y1', 0)
  const dx = radial ? coord('r', 0.5) : coord('x2', 1) - x,
    dy = radial ? 0 : coord('y2', 0) - y
  const fx = radial && attrs.has('fx') ? coord('fx', x) : x
  const fy = radial && attrs.has('fy') ? coord('fy', y) : y
  const stops: GradientStop[] = []
  for (const stop of tag.children) {
    if (stop.name !== 'stop' || stop.children.length)
      throw unsupportedOperation('Expected an SVG stop')
    attributes(stop, ['id', 'offset', 'stop-color', 'stop-opacity'])
    if (stops.length >= 64) throw limitExceeded('Too many SVG gradient stops')
    const offset = Math.max(
      stops.at(-1)?.offset ?? 0,
      Math.min(1, unit(stop.attrs.get('offset') ?? '0')),
    )
    const [r, g, b, a] = parseBackground(cssColor(stop.attrs.get('stop-color') ?? 'black'))
    const alpha = Math.round(
      a * Math.min(1, Math.max(0, unit(stop.attrs.get('stop-opacity') ?? '1'))),
    )
    stops.push({
      offset,
      color: `#${[r, g, b, alpha].map((n) => n.toString(16).padStart(2, '0')).join('')}`,
    })
  }
  if (stops.length === 1) stops.push({ offset: 1, color: stops[0]?.color ?? 'black' })
  const table = gradientTable(stops)
  function brush(left: number, top: number, w: number, h: number) {
    if (x === fx && y === fy)
      return gradient(table, radial, left + x * w, top + y * h, dx, dy, w, h)
    // Solve for the radius at which the circle moving from focus to center
    // first passes through the sample. Work in the gradient's local coordinates.
    const ox = fx - x,
      oy = fy - y
    const divisor = dx * dx - ox * ox - oy * oy
    if (dx <= 0 || !(divisor > 0) || !Number.isFinite(divisor))
      throw unsupportedOperation('SVG radial focus must lie inside the gradient circle')
    return {
      paint(row, start, y) {
        const v = (y + 0.5 - top) / h - fy
        for (let i = 0; i < row.length; i += 4) {
          const u = (start + i / 4 + 0.5 - left) / w - fx
          const dot = u * ox + v * oy
          const t = (dot + Math.sqrt(dot * dot + divisor * (u * u + v * v))) / divisor
          const offset = Math.round(Math.min(1, Math.max(0, t)) * 1024) * 4
          row[i] = Number(table[offset])
          row[i + 1] = Number(table[offset + 1])
          row[i + 2] = Number(table[offset + 2])
          row[i + 3] = Math.round((Number(row[i + 3]) * Number(table[offset + 3])) / 255)
        }
      },
    } satisfies Gradient
  }
  return (paths: PathPoint[][], [a, b, c, d, e, f]: Matrix) => {
    if (b || c || a <= 0 || d <= 0)
      throw unsupportedOperation('SVG gradient requires positive axis-aligned scaling')
    if (!local) return brush(e, f, a, d)
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity
    for (const path of paths)
      for (const p of path) {
        left = Math.min(left, p.x)
        top = Math.min(top, p.y)
        right = Math.max(right, p.x)
        bottom = Math.max(bottom, p.y)
      }
    const w = right - left,
      h = bottom - top
    if (w <= 0 || h <= 0) return undefined
    return brush(left, top, w, h)
  }
}
