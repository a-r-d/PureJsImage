import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { Tag } from './markup.ts'
import { type PathBudget, type PathPoint, parsePath } from './path.ts'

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

function product([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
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
    else if (match[1] === 'rotate' && (parts.length === 1 || parts.length === 3)) {
      const angle = ((x % 360) * Math.PI) / 180,
        c = Math.cos(angle),
        s = Math.sin(angle)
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
    budget.remaining -= 4
    const x = length(attrs.get('x')),
      y = length(attrs.get('y'))
    const w = length(attrs.get('width')),
      h = length(attrs.get('height'))
    if (w < 0 || h < 0) throw invalidInput('Negative SVG rectangle size')
    if (!w || !h) return []
    return [
      [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ],
    ]
  }
  if (tag.name === 'polygon') {
    const list = numbers(attrs.get('points') ?? '', budget.remaining * 2)
    if (list.length < 6 || list.length % 2) throw invalidInput('Invalid SVG polygon')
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
  // The sagitta of each chord is at most 1/8 of an output pixel.
  const count = Math.max(12, 4 * Math.ceil((Math.PI * Math.sqrt(Math.max(rx, ry) * scale)) / 2))
  if (count > budget.remaining) throw limitExceeded('SVG vertex limit exceeded')
  budget.remaining -= count
  const contour: PathPoint[] = []
  for (let i = 0; i < count; i++) {
    const angle = (2 * Math.PI * i) / count
    contour.push({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) })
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
