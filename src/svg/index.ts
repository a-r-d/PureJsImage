import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import type { TextFont } from '../pipeline.ts'
import { contours, length, type Matrix, scalar, transform, viewBox } from './geometry.ts'
import { paintSvgLabel } from './label.ts'
import { SvgReader, type Tag } from './markup.ts'
import { createSvgRaster, createSvgWorkBudget } from './raster.ts'

export interface SvgOptions {
  /** A single caller-supplied font for simple horizontal text. */
  readonly font?: TextFont
  readonly limits?: ImageLimitOptions
}

const supported = new Map([
  ['svg', ['xmlns', 'width', 'height', 'viewBox']],
  ['g', ['transform']],
  ['rect', ['x', 'y', 'width', 'height']],
  ['circle', ['cx', 'cy', 'r']],
  ['ellipse', ['cx', 'cy', 'rx', 'ry']],
  ['path', ['d']],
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
  fill: number
  fillOpacity: number
  fontSize: number
}

function opacity(value: string): number {
  if (value.endsWith('%')) throw unsupportedOperation('SVG percentage opacity is unsupported')
  return Math.min(1, Math.max(0, scalar(value)))
}

function style({ name, attrs }: Tag, parent: Style): Style {
  const specific = supported.get(name)
  if (!specific) throw unsupportedOperation(`Unsupported SVG element: ${name}`)
  for (const key of attrs.keys()) {
    if (specific.includes(key) || ['id', 'fill', 'fill-opacity', 'font-size'].includes(key))
      continue
    if (name !== 'svg' && name !== 'g' && (key === 'opacity' || key === 'transform')) continue
    throw unsupportedOperation(`Unsupported SVG attribute: ${key}`)
  }
  const color = attrs.get('fill'),
    alpha = attrs.get('fill-opacity')
  const fontSize = length(attrs.get('font-size'), parent.fontSize)
  if (fontSize < 0) throw invalidInput('Negative SVG font size')
  return {
    matrix: transform(parent.matrix, attrs.get('transform')),
    fill: color === undefined ? parent.fill : fillColor(color),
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
  const base = style(root, { matrix, fill: 0, fillOpacity: 1, fontSize: 16 })
  const data = new Uint8Array(width * height * 4)
  const budget = createSvgWorkBudget()
  const paint = createSvgRaster(data, width, height, budget)
  const vertices = { remaining: 65536 }
  let labelCount = 0
  let glyphs = 0
  let labelArea = 0
  function children(container: Tag, parent: Style, depth: number) {
    if (depth > 32) throw limitExceeded('SVG group depth exceeded')
    if (container.empty) return
    while (!reader.close(container.name)) {
      const tag = reader.open()
      const { name, attrs } = tag
      if (name === 'svg') throw unsupportedOperation('Nested SVG is unsupported')
      const current = style(tag, parent)
      if (name === 'g') {
        children(tag, current, depth + 1)
        continue
      }
      const value = name === 'text' && !tag.empty ? reader.text() : ''
      if (!tag.empty && !reader.close(name))
        throw unsupportedOperation('Nested drawing elements are unsupported')
      const { fill, fillOpacity, matrix } = current
      const elementOpacity = opacity(attrs.get('opacity') ?? '1')
      const alpha = fill < 0 ? 0 : Math.round(255 * fillOpacity * elementOpacity)
      const color = [(fill >>> 16) & 255, (fill >>> 8) & 255, fill & 255, alpha] as const
      if (name !== 'text') {
        paint(contours(tag, matrix, vertices), color)
        continue
      }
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
