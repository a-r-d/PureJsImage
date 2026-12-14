import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import type { TextFont } from '../pipeline.ts'
import { contours, length, type Matrix, scalar, transform, viewBox } from './geometry.ts'
import { type Definitions, readDefinitions } from './gradients.ts'
import { paintSvgLabel } from './label.ts'
import { SvgReader, type Tag } from './markup.ts'
import { type SvgClip, coverage, createSvgRaster, createSvgWorkBudget } from './raster.ts'
import { strokeContours } from './stroke.ts'
export interface SvgOptions {
  /** A single caller-supplied font for simple horizontal text. */
  readonly font?: TextFont
  readonly limits?: ImageLimitOptions
}

const supported = new Map([
  ['svg', ['xmlns', 'xmlns:xlink', 'width', 'height', 'viewBox']],
  ['g', ['transform']],
  ['rect', ['x', 'y', 'width', 'height']],
  ['circle', ['cx', 'cy', 'r']],
  ['ellipse', ['cx', 'cy', 'rx', 'ry']],
  ['path', ['d']],
  ['line', ['x1', 'y1', 'x2', 'y2']],
  ['polygon', ['points']],
  ['text', ['x', 'y']],
])
const colors = new Map([
  ['black', 0],
  ['white', 0xffffff],
  ['red', 0xff0000],
  ['green', 0x008000],
  ['blue', 0x0000ff],
  ['yellow', 0xffff00],
  ['gray', 0x808080],
  ['grey', 0x808080],
  ['none', -1],
  ['transparent', -1],
])

function fillColor(value: string): number {
  const named = colors.get(value.toLowerCase())
  if (named !== undefined) return named
  if (/^#[\da-f]{6}$/i.test(value)) return Number.parseInt(value.slice(1), 16)
  if (/^#[\da-f]{3}$/i.test(value)) return Number.parseInt(value.slice(1).replace(/./g, '$&$&'), 16)
  throw unsupportedOperation('SVG requires a supported solid fill')
}

interface Style {
  matrix: Matrix
  fill: number | string
  stroke: number | string
  strokeWidth: number
  strokeOpacity: number
  fillOpacity: number
  fontSize: number
}

function opacity(value: string): number {
  if (value.endsWith('%')) throw unsupportedOperation('SVG percentage opacity is unsupported')
  return Math.min(1, Math.max(0, scalar(value)))
}

function ink(value: string) {
  const id = /^url\(#([\w.-]+)\)$/.exec(value)?.[1]
  return id ?? fillColor(value)
}

function style({ name, attrs }: Tag, parent: Style): Style {
  const specific = supported.get(name)
  if (!specific) throw unsupportedOperation(`Unsupported SVG element: ${name}`)
  for (const key of attrs.keys()) {
    if (
      specific.includes(key) ||
      [
        'id',
        'fill',
        'fill-opacity',
        'font-size',
        'stroke',
        'stroke-width',
        'stroke-opacity',
      ].includes(key)
    )
      continue
    if (name !== 'svg' && key === 'clip-path') continue
    if (name !== 'svg' && name !== 'g' && (key === 'opacity' || key === 'transform')) continue
    throw unsupportedOperation(`Unsupported SVG attribute: ${key}`)
  }
  const stroke = attrs.get('stroke'),
    strokeAlpha = attrs.get('stroke-opacity')
  const strokeWidth = length(attrs.get('stroke-width'), parent.strokeWidth)
  if (strokeWidth < 0) throw invalidInput('Negative stroke width')
  const color = attrs.get('fill'),
    alpha = attrs.get('fill-opacity')
  const fontSize = length(attrs.get('font-size'), parent.fontSize)
  if (fontSize < 0) throw invalidInput('Negative SVG font size')
  return {
    matrix: transform(parent.matrix, attrs.get('transform')),
    fill: color === undefined ? parent.fill : ink(color),
    stroke: stroke === undefined ? parent.stroke : ink(stroke),
    strokeOpacity: strokeAlpha === undefined ? parent.strokeOpacity : opacity(strokeAlpha),
    strokeWidth,
    fillOpacity: alpha === undefined ? parent.fillOpacity : opacity(alpha),
    fontSize,
  }
}

/** Rasterize a bounded static SVG subset to a straight RGBA8 canvas. */
export function rasterizeSvg(source: string, options: SvgOptions = {}) {
  if (
    typeof source !== 'string' ||
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    (options.limits !== undefined &&
      (!options.limits || typeof options.limits !== 'object' || Array.isArray(options.limits)))
  )
    throw invalidInput('Expected SVG text and options')
  const limits = resolveLimits(options.limits)
  const maxBytes = Math.min(limits.maxInputBytes, 1_048_576)
  if (source.length > maxBytes) throw limitExceeded('SVG input exceeds byte limit')
  validateInputSize(new TextEncoder().encode(source).length, { ...limits, maxInputBytes: maxBytes })
  const reader = new SvgReader(source)
  const root = reader.open()
  if (root.name !== 'svg') throw invalidInput('Expected an SVG root')
  const attrs = root.attrs
  const xmlns = attrs.get('xmlns')
  if (xmlns !== undefined && xmlns !== 'http://www.w3.org/2000/svg')
    throw unsupportedOperation('Unsupported SVG namespace')
  if (attrs.has('xmlns:xlink') && attrs.get('xmlns:xlink') !== 'http://www.w3.org/1999/xlink')
    throw unsupportedOperation('Unsupported XLink namespace')
  const box = attrs.get('viewBox')
  const bounds = box === undefined ? undefined : viewBox(box)
  let width = length(attrs.get('width'), bounds?.width)
  let height = length(attrs.get('height'), bounds?.height)
  if (bounds && !attrs.has('height') && attrs.has('width'))
    height = Math.round(width * (bounds.height / bounds.width))
  if (bounds && !attrs.has('width') && attrs.has('height'))
    width = Math.round(height * (bounds.width / bounds.height))
  validateImageDimensions(width, height, 1, limits)
  if (width > 65536 || height > 65536 || width * height > 16 * 1024 * 1024)
    throw limitExceeded('SVG canvas limit exceeded')
  let matrix: Matrix = [1, 0, 0, 1, 0, 0]
  if (bounds) {
    const scale = Math.min(width / bounds.width, height / bounds.height)
    matrix = [
      scale,
      0,
      0,
      scale,
      (width - bounds.width * scale) / 2 - bounds.x * scale,
      (height - bounds.height * scale) / 2 - bounds.y * scale,
    ]
    if (!matrix.every(Number.isFinite) || !scale) throw invalidInput('Invalid SVG viewport scale')
  }
  const base = style(root, {
    matrix,
    fill: 0,
    fillOpacity: 1,
    fontSize: 16,
    stroke: -1,
    strokeWidth: 1,
    strokeOpacity: 1,
  })
  const data = new Uint8Array(width * height * 4)
  const budget = createSvgWorkBudget()
  const paint = createSvgRaster(data, width, height, budget)
  const definitions: Definitions = new Map()
  const clips = new Map<string, Tag>()
  const vertices = { remaining: 65536, closed: new Set<number>() }
  let labelCount = 0
  let glyphs = 0
  let labelArea = 0
  function clipPath(reference: string, matrix: Matrix): SvgClip {
    const id = /^url\(#([\w.-]+)\)$/.exec(reference)?.[1]
    const shape = id && clips.get(id)
    if (!shape) throw unsupportedOperation('Expected a local SVG clip path defined before use')
    const allowed = supported.get(shape.name)
    if (!allowed || !['rect', 'circle', 'ellipse', 'polygon', 'path'].includes(shape.name))
      throw unsupportedOperation('Unsupported SVG clip shape')
    for (const key of shape.attrs.keys())
      if (!allowed.includes(key) && key !== 'transform' && key !== 'id')
        throw unsupportedOperation('Unsupported SVG clip attribute')
    vertices.closed.clear()
    const paths = contours(shape, transform(matrix, shape.attrs.get('transform')), vertices)
    return (
      coverage(paths, width, height, budget) ?? {
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        mask: new Uint8Array(0),
      }
    )
  }
  function children(container: Tag, parent: Style, depth: number, inherited?: SvgClip) {
    if (depth > 32) throw limitExceeded('SVG group depth exceeded')
    if (container.empty) return
    while (!reader.close(container.name)) {
      const tag = reader.open()
      const { name, attrs } = tag
      if (name === 'svg') throw unsupportedOperation('Nested SVG is unsupported')
      if (name === 'defs') {
        readDefinitions(reader, tag, definitions, clips)
        continue
      }
      const current = style(tag, parent)
      const reference = attrs.get('clip-path')
      if (reference !== undefined && inherited)
        throw unsupportedOperation('Nested SVG clips are unsupported')
      const clip = reference === undefined ? inherited : clipPath(reference, current.matrix)
      if (name === 'g') {
        children(tag, current, depth + 1, clip)
        continue
      }
      const value = name === 'text' && !tag.empty ? reader.text() : ''
      if (!tag.empty && !reader.close(name))
        throw unsupportedOperation('Nested drawing elements are unsupported')
      const { fill, fillOpacity, matrix } = current
      const elementOpacity = opacity(attrs.get('opacity') ?? '1')
      const { stroke, strokeWidth, strokeOpacity } = current
      if (name !== 'text') {
        vertices.closed.clear()
        const paths = contours(tag, matrix, vertices)
        function render(value: number | string, alpha: number, outline: boolean) {
          const gradient = typeof value === 'string' ? definitions.get(value) : undefined
          if (typeof value === 'string' && !gradient)
            throw unsupportedOperation('Unknown SVG gradient')
          const color = typeof value === 'number' ? value : 0
          const brush = gradient?.(paths, matrix)
          if (gradient && !brush) return
          let geometry = paths
          if (outline) {
            const [a, b, c, d] = matrix
            const scale = Math.hypot(a, b)
            if (!scale) return
            if (
              Math.abs(Math.hypot(c, d) - scale) > scale * 1e-8 ||
              Math.abs(a * c + b * d) > scale * scale * 1e-8
            )
              throw unsupportedOperation('Stroke needs uniform scale')
            geometry = strokeContours(
              paths,
              strokeWidth * scale,
              name === 'path' || name === 'line' ? vertices.closed : undefined,
            )
          }
          paint(
            geometry,
            [
              (color >>> 16) & 255,
              (color >>> 8) & 255,
              color & 255,
              color < 0 ? 0 : Math.round(255 * alpha * elementOpacity),
            ],
            brush,
            clip,
          )
        }
        if (elementOpacity < 1 && stroke !== -1 && strokeWidth && fill !== -1 && name !== 'line')
          throw unsupportedOperation('Use separate fill and stroke opacity')
        render(fill, fillOpacity, false)
        if (stroke !== -1 && strokeWidth) render(stroke, strokeOpacity, true)
        continue
      }
      if (typeof fill !== 'number' || stroke !== -1)
        throw unsupportedOperation('SVG text requires a solid fill without a stroke')
      const alpha = fill < 0 ? 0 : Math.round(255 * fillOpacity * elementOpacity)
      const color = [(fill >>> 16) & 255, (fill >>> 8) & 255, fill & 255, alpha] as const
      if (!options.font) throw unsupportedOperation('SVG text requires a supplied font')
      const [a, b, c, d, e, f] = matrix
      if (a <= 0 || a !== d || b !== 0 || c !== 0)
        throw unsupportedOperation('SVG text requires uniform scaling and translation')
      const size = current.fontSize * a
      const x = length(attrs.get('x')) * a + e,
        y = length(attrs.get('y')) * a + f
      glyphs += value.length
      labelArea += value.length * size * size
      if (
        ++labelCount > 128 ||
        glyphs > 4096 ||
        size > 1024 ||
        labelArea > 16_777_216 ||
        Math.abs(x) > 1e7 ||
        Math.abs(y) > 1e7
      )
        throw limitExceeded('SVG text limit exceeded')
      if (alpha && size && value)
        paintSvgLabel(
          data,
          width,
          height,
          limits,
          { font: options.font, x, y, size, value, color },
          budget,
          clip,
        )
    }
  }
  children(root, base, 1)
  reader.finish()
  return {
    width,
    height,
    data,
    format: 'rgba8' as const,
    stride: width * 4,
    alpha: 'straight' as const,
  }
}
