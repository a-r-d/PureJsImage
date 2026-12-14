import { cssColor } from '../css-color.ts'
import { limitExceeded, unsupportedOperation } from '../errors.ts'
import { type GradientStop, gradient, gradientTable } from '../gradient.ts'
import { parseBackground } from '../pipeline.ts'
import { type Matrix, scalar } from './geometry.ts'
import type { SvgReader, Tag } from './markup.ts'
import type { PathPoint } from './path.ts'

function attributes(tag: Tag, allowed: string[]) {
  for (const key of tag.attrs.keys())
    if (!allowed.includes(key)) throw unsupportedOperation('Unsupported SVG gradient attribute')
}
const unit = (value: string) =>
  value.endsWith('%') ? scalar(value.slice(0, -1)) / 100 : scalar(value)
function definition(reader: SvgReader, tag: Tag) {
  const { name, attrs } = tag
  const radial = name === 'radialGradient'
  if (!radial && name !== 'linearGradient')
    throw unsupportedOperation('Only gradients are supported in SVG defs')
  attributes(tag, [
    'id',
    'gradientUnits',
    ...(radial ? ['cx', 'cy', 'r'] : ['x1', 'x2', 'y1', 'y2']),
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
  const stops: GradientStop[] = []
  while (!tag.empty && !reader.close(name)) {
    const stop = reader.open()
    if (stop.name !== 'stop' || (!stop.empty && !reader.close('stop')))
      throw unsupportedOperation('Expected an SVG stop')
    attributes(stop, ['offset', 'stop-color', 'stop-opacity'])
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
  return (paths: PathPoint[][], [a, b, c, d, e, f]: Matrix) => {
    if (b || c || a <= 0 || d <= 0)
      throw unsupportedOperation('SVG gradient requires positive axis-aligned scaling')
    if (!local) return gradient(table, radial, a * x + e, d * y + f, dx, dy, a, d)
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
    return gradient(table, radial, left + x * w, top + y * h, dx, dy, w, h)
  }
}
export type Definitions = Map<string, ReturnType<typeof definition>>
export function readDefinitions(reader: SvgReader, container: Tag, definitions: Definitions) {
  attributes(container, ['id'])
  while (!container.empty && !reader.close(container.name)) {
    const tag = reader.open()
    const id = tag.attrs.get('id')
    if (!id || !/^[\w.-]+$/.test(id) || definitions.has(id))
      throw unsupportedOperation('Expected a unique local gradient id')
    if (definitions.size >= 128) throw limitExceeded('Too many SVG gradients')
    definitions.set(id, definition(reader, tag))
  }
}
