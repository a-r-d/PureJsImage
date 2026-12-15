import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { Tag } from './markup.ts'
import { arcSegments, type PathBudget, type PathPoint, parsePath } from './path.ts'

export type Matrix = readonly [number, number, number, number, number, number]

export const scalar = (input: string): number => {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(input))
    throw invalidInput('Invalid SVG number')
  const value = Number(input)
  if (!Number.isFinite(value)) throw invalidInput('Non-finite SVG number')
  return value
}

export function length(value: string | undefined, fallback = 0): number {
  if (value === undefined) return fallback
  if (value.endsWith('%')) throw unsupportedOperation('SVG percentage lengths are unsupported')
  return scalar(value.endsWith('px') ? value.slice(0, -2) : value)
}

function numbers(value: string, max: number): number[] {
  const values = value.trim().split(/\s*,\s*|\s+/, max + 1)
  if (values.length > max) throw limitExceeded('Too many SVG numbers')
  return values.map(scalar)
}

export function viewBox(value: string) {
  const [x, y, w, h] = numbers(value, 4)
  if (x === undefined || y === undefined || !w || !h || w < 0 || h < 0)
    throw invalidInput('Invalid SVG viewBox')
  return { width: w, height: h, x, y }
}

/** Map viewBox coordinates into a viewport. The caller clips overflowing content. */
export function viewportMatrix(
  box: ReturnType<typeof viewBox>,
  width: number,
  height: number,
  aspect = 'xMidYMid meet',
): Matrix {
  const x = width / box.width,
    y = height / box.height
  if (!Number.isFinite(x) || !Number.isFinite(y) || !x || !y)
    throw invalidInput('Invalid SVG viewport scale')
  if (aspect === 'none') return [x, 0, 0, y, -box.x * x, -box.y * y]
  const align = /^x(Min|Mid|Max)Y(Min|Mid|Max)(?:\s+(meet|slice))?$/.exec(aspect)
  if (!align) throw unsupportedOperation('Unsupported SVG preserveAspectRatio')
  const scale = align[3] === 'slice' ? Math.max(x, y) : Math.min(x, y)
  const dx = width - box.width * scale
  const dy = height - box.height * scale
  return [
    scale,
    0,
    0,
    scale,
    (align[1] === 'Min' ? 0 : align[1] === 'Mid' ? dx / 2 : dx) - box.x * scale,
    (align[2] === 'Min' ? 0 : align[2] === 'Mid' ? dy / 2 : dy) - box.y * scale,
  ]
}

export function product([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  const m: Matrix = [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ]
  if (!m.every(Number.isFinite)) throw invalidInput('Invalid SVG matrix')
  return m
}

export function transform(parent: Matrix, value?: string): Matrix {
  if (value === undefined) return parent
  let result = parent
  const item = /([A-Za-z]+)\s*\(([^()]*)\)/y
  let offset = 0
  for (let count = 0; ; count++) {
    if (count >= 32) throw limitExceeded('Too many SVG transforms')
    item.lastIndex = offset
    const match = item.exec(value)
    if (!match?.[2]) throw invalidInput('Invalid SVG transform')
    const parts = numbers(match[2], 6)
    const [x = 0, y = 0, z = 0, u = 0, v = 0, w = 0] = parts
    let next: Matrix
    if (match[1] === 'translate' && parts.length <= 2) next = [1, 0, 0, 1, x, y]
    else if (match[1] === 'scale' && parts.length <= 2) next = [x, 0, 0, parts[1] ?? x, 0, 0]
    else if (match[1] === 'matrix' && parts.length === 6) next = [x, y, z, u, v, w]
    else if (match[1] === 'skewX' || match[1] === 'skewY') {
      const angle = x % 180
      if (parts.length !== 1 || Math.abs(angle) === 90) throw invalidInput('Invalid SVG skew')
      const slope = Math.tan((angle * Math.PI) / 180)
      next = match[1] === 'skewX' ? [1, 0, slope, 1, 0, 0] : [1, slope, 0, 1, 0, 0]
    } else if (match[1] === 'rotate' && (parts.length === 1 || parts.length === 3)) {
      const degrees = x % 360
      const angle = (degrees * Math.PI) / 180
      // Keep whole-pixel displacements exact through quarter-turn transforms.
      const c = degrees % 90 === 0 ? Math.round(Math.cos(angle)) : Math.cos(angle)
      const s = degrees % 90 === 0 ? Math.round(Math.sin(angle)) : Math.sin(angle)
      next = [c, s, -s, c, y - c * y + s * z, z - s * y - c * z]
    } else throw unsupportedOperation('Unsupported SVG transform')
    result = product(result, next)
    if (item.lastIndex === value.length) return result
    const sep = /(?:\s+,?\s*|,\s*)/y
    sep.lastIndex = item.lastIndex
    if (!sep.exec(value)) throw invalidInput('Invalid SVG transform separator')
    offset = sep.lastIndex
  }
}

function points(tag: Tag, scale: number, budget: PathBudget): PathPoint[][] {
  const attrs = tag.attrs
  if (tag.name === 'line') {
    budget.remaining -= 2
    return [
      [
        { x: length(attrs.get('x1')), y: length(attrs.get('y1')) },
        { x: length(attrs.get('x2')), y: length(attrs.get('y2')) },
      ],
    ]
  }
  if (tag.name === 'path') return parsePath(attrs.get('d') ?? '', budget, scale)
  if (tag.name === 'rect') {
    const x = length(attrs.get('x')),
      y = length(attrs.get('y'))
    const w = length(attrs.get('width')),
      h = length(attrs.get('height'))
    const radius = length(attrs.get('rx') ?? attrs.get('ry'))
    const rx = Math.min(radius, w / 2),
      ry = Math.min(length(attrs.get('ry'), radius), h / 2)
    if (w < 0 || h < 0) throw invalidInput('Negative SVG rectangle size')
    if (rx < 0 || ry < 0) throw invalidInput('Negative SVG corner radius')
    if (!w || !h) return []
    if (rx && ry)
      return corners('top', x + rx, y + ry, x + (w - rx), y + (h - ry), rx, ry, scale, budget)
    budget.remaining -= 4
    return [
      [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ],
    ]
  }
  if (tag.name === 'polygon' || tag.name === 'polyline') {
    const list = numbers(attrs.get('points') ?? '', budget.remaining * 2)
    if (list.length < (tag.name === 'polygon' ? 6 : 4) || list.length % 2)
      throw invalidInput('Invalid SVG point list')
    const contour: PathPoint[] = []
    for (let i = 0; i < list.length; i += 2) contour.push({ x: list[i] ?? 0, y: list[i + 1] ?? 0 })
    budget.remaining -= contour.length
    return [contour]
  }
  const cx = length(attrs.get('cx')),
    cy = length(attrs.get('cy'))
  const rx = length(tag.name === 'circle' ? attrs.get('r') : (attrs.get('rx') ?? attrs.get('ry')))
  const ry = length(attrs.get('ry'), rx)
  if (rx < 0 || ry < 0) throw invalidInput('Negative SVG radius')
  if (!rx || !ry) return []
  return corners('right', cx, cy, cx, cy, rx, ry, scale, budget)
}

// Four quarter ellipses with straight edges between their tangent points.
// Coincident centers give a complete ellipse, with no repeated vertices.
function corners(
  start: 'top' | 'right',
  left: number,
  top: number,
  right: number,
  bottom: number,
  rx: number,
  ry: number,
  scale: number,
  budget: PathBudget,
): PathPoint[][] {
  const steps = Math.max(3, arcSegments(rx, ry, Math.PI / 2, scale))
  const count = steps * 4 + (left === right ? 0 : 2) + (top === bottom ? 0 : 2)
  if (count > budget.remaining) throw limitExceeded('SVG vertex limit exceeded')
  budget.remaining -= count
  // Dashes start at the top-left tangent of a rect, even when both radii
  // are maximal. Circles and ellipses start at their rightmost point.
  const contour = [start === 'top' ? { x: left, y: top - ry } : { x: right + rx, y: bottom }]
  for (let corner = 0; corner < 4; corner++) {
    const quarter = start === 'top' ? (corner + 3) % 4 : corner
    const cx = quarter === 0 || quarter === 3 ? right : left
    const cy = quarter < 2 ? bottom : top
    const straight = quarter % 2 === 0 ? top !== bottom : left !== right
    const end = corner === 3 ? steps - 1 : steps
    for (let i = straight ? 0 : 1; i <= end; i++) {
      const angle = ((quarter * steps + i) * Math.PI) / (2 * steps)
      contour.push({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) })
    }
  }
  return [contour]
}

export function contours(tag: Tag, [a, b, c, d, e, f]: Matrix, budget: PathBudget): PathPoint[][] {
  const scale = Math.hypot(a, b, c, d)
  if (!Number.isFinite(scale)) throw invalidInput('Invalid SVG scale')
  const paths = points(tag, scale || 1, budget)
  if (budget.remaining < 0) throw limitExceeded('SVG vertex limit exceeded')
  if (a * d === b * c) return []
  for (const path of paths) {
    for (const [i, { x, y }] of path.entries())
      path[i] = { x: a * x + c * y + e, y: b * x + d * y + f }
  }
  return paths
}
