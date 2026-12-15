import { blendRow } from '../composite.ts'
import { cssColor } from '../css-color.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import { parseBackground, type TextFont } from '../pipeline.ts'
import { canInstantiate, instanceId, localId, readSvg } from './document.ts'
import { applySvgFilter } from './filters.ts'
import {
  contours,
  length,
  type Matrix,
  product,
  scalar,
  transform,
  viewBox,
  viewportMatrix,
} from './geometry.ts'
import { paintSvgLabel } from './label.ts'
import { applyMask, clipLayer, clipPath, evenOdd, layerBudget } from './layers.ts'
import type { SvgElement } from './markup.ts'
import { coverage, createSvgRaster, createSvgWorkBudget, type SvgClip } from './raster.ts'
import { readStrokeStyle, type StrokeStyle, strokeContours } from './stroke.ts'

export interface SvgOptions {
  /** Choose one output dimension or multiply both natural dimensions before rasterizing. */
  readonly width?: number
  readonly height?: number
  readonly scale?: number
  /** A caller-supplied font or font stack for simple horizontal text. */
  readonly font?: TextFont
  readonly limits?: ImageLimitOptions
}

type Color = readonly [number, number, number, number]
interface Surface {
  data: Uint8Array
  width: number
  height: number
}

interface Style {
  matrix: Matrix
  viewportWidth: number
  viewportHeight: number
  color: Color
  fill: string
  evenOdd: boolean
  stroke: string
  pen: StrokeStyle
  strokeWidth: number
  strokeOpacity: number
  fillOpacity: number
  fontSize: number
}

function opacity(value: string | undefined, fallback = 1): number {
  if (value === undefined) return fallback
  const n = value.endsWith('%') ? scalar(value.slice(0, -1)) / 100 : scalar(value)
  return Math.min(1, Math.max(0, n))
}

function ink(value: string, color: Color): Color {
  if (value === 'none') return [0, 0, 0, 0]
  return value.toLowerCase() === 'currentcolor' ? color : parseBackground(cssColor(value))
}

function style({ attrs }: SvgElement, parent: Style): Style {
  const strokeWidth = length(attrs.get('stroke-width'), parent.strokeWidth)
  if (strokeWidth < 0) throw invalidInput('Negative stroke width')
  const fontSize = length(attrs.get('font-size'), parent.fontSize)
  if (fontSize < 0) throw invalidInput('Negative SVG font size')
  const color = attrs.get('color')
  return {
    matrix: transform(parent.matrix, attrs.get('transform')),
    viewportWidth: parent.viewportWidth,
    viewportHeight: parent.viewportHeight,
    color: color === undefined ? parent.color : ink(color, parent.color),
    fill: attrs.get('fill') ?? parent.fill,
    stroke: attrs.get('stroke') ?? parent.stroke,
    evenOdd: evenOdd(attrs.get('fill-rule'), parent.evenOdd),
    pen: readStrokeStyle(attrs, parent.pen),
    strokeWidth,
    strokeOpacity: opacity(attrs.get('stroke-opacity'), parent.strokeOpacity),
    fillOpacity: opacity(attrs.get('fill-opacity'), parent.fillOpacity),
    fontSize,
  }
}

const nonPainting = new Set([
  'defs',
  'style',
  'symbol',
  'linearGradient',
  'radialGradient',
  'clipPath',
  'mask',
  'filter',
  'desc',
  'title',
])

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
  const { root, ids, gradients } = readSvg(source)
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
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)))
    throw invalidInput('Invalid SVG size')
  const sizes = [options.width, options.height, options.scale].filter((v) => v !== undefined)
  if (
    sizes.length > 1 ||
    sizes.some((v) => !Number.isFinite(v) || v <= 0) ||
    (options.width !== undefined && options.width < 1) ||
    (options.height !== undefined && options.height < 1)
  )
    throw invalidInput('Specify one positive SVG width, height or scale')
  const natural = { x: 0, y: 0, width, height }
  if (sizes.length) {
    const factor =
      options.width !== undefined
        ? options.width / width
        : options.height !== undefined
          ? options.height / height
          : (options.scale ?? 1)
    width = Math.max(1, Math.round(options.width ?? width * factor))
    height = Math.max(1, Math.round(options.height ?? height * factor))
  }
  validateImageDimensions(width, height, 1, limits)
  if (width > 65536 || height > 65536 || width * height > 16 * 1024 * 1024)
    throw limitExceeded('SVG canvas limit exceeded')
  const matrix = viewportMatrix(bounds ?? natural, width, height, attrs.get('preserveAspectRatio'))
  if (!matrix.every(Number.isFinite)) throw invalidInput('Invalid SVG viewport')
  const base: Style = {
    matrix,
    viewportWidth: bounds?.width ?? natural.width,
    viewportHeight: bounds?.height ?? natural.height,
    color: [0, 0, 0, 255],
    fill: 'black',
    evenOdd: false,
    fillOpacity: 1,
    fontSize: 16,
    stroke: 'none',
    strokeWidth: 1,
    strokeOpacity: 1,
    pen: readStrokeStyle(new Map()),
  }
  const data = new Uint8Array(width * height * 4)
  const budget = createSvgWorkBudget()
  const layers = layerBudget(data.length, limits.maxDecodedBytes, budget)
  const vertices = { remaining: 65536, closed: new Set<number>() }
  const active = new Set<SvgElement>()
  let instances = 0,
    labelCount = 0,
    glyphs = 0,
    labelArea = 0

  function server(value: string | undefined, name: string) {
    if (value === undefined || value === 'none') return undefined
    const node = ids.get(localId(value))
    if (node?.name !== name) throw unsupportedOperation(`Unknown SVG ${name}`)
    return node
  }

  function label(
    node: SvgElement,
    current: Style,
    { data: target, width, height }: Surface,
    alpha: number,
    clip?: SvgClip,
  ) {
    const value = node.text
    const { attrs } = node
    if (current.fill.startsWith('url(') || current.stroke !== 'none')
      throw unsupportedOperation('SVG text requires a solid fill without a stroke')
    const [red, green, blue, a8] = ink(current.fill, current.color)
    const color: Color = [red, green, blue, Math.round(a8 * alpha * current.fillOpacity)]
    if (!options.font) throw unsupportedOperation('SVG text requires a supplied font')
    const [a, b, c, d, e, f] = current.matrix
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
    if (color[3] && size && value)
      paintSvgLabel(
        target,
        width,
        height,
        limits,
        { font: options.font, x, y, size, value, color },
        budget,
        clip,
      )
  }

  function shape(
    node: SvgElement,
    current: Style,
    { data: target, width, height }: Surface,
    alpha: number,
    clip?: SvgClip,
  ) {
    const { matrix, strokeWidth, stroke, fill } = current
    const paint = createSvgRaster(target, width, height, budget)
    vertices.closed.clear()
    const paths = contours(node, matrix, vertices)
    function render(value: string, amount: number, outline: boolean) {
      const isPaint = value.startsWith('url(')
      const gradient = isPaint ? gradients.get(localId(value)) : undefined
      if (isPaint && !gradient) throw unsupportedOperation('Unknown SVG gradient')
      const brush = gradient?.(paths, matrix)
      if (gradient && !brush) return
      const [r, g, b, coverage] = gradient ? base.color : ink(value, current.color)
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
        const open = node.name === 'path' || node.name === 'line' || node.name === 'polyline'
        geometry = strokeContours(
          paths,
          strokeWidth * scale,
          open ? vertices.closed : undefined,
          current.pen,
          scale,
          budget,
        )
      }
      paint(
        geometry,
        [r, g, b, Math.round(coverage * amount * alpha)],
        brush,
        clip,
        !outline && current.evenOdd,
      )
    }
    render(fill, current.fillOpacity, false)
    if (stroke !== 'none' && strokeWidth) render(stroke, current.strokeOpacity, true)
  }

  function drawInstance(node: SvgElement, current: Style, target: Surface) {
    const template = ids.get(instanceId(node))
    if (!template || !canInstantiate(template.name))
      throw unsupportedOperation('Expected a local SVG shape, group or symbol')
    if (template.name !== 'symbol') {
      draw(template, current, target)
      return
    }
    const box = template.attrs.get('viewBox')
    const bounds = box === undefined ? undefined : viewBox(box)
    const w = length(node.attrs.get('width'), current.viewportWidth),
      h = length(node.attrs.get('height'), current.viewportHeight)
    if (w < 0 || h < 0) throw invalidInput('Negative SVG symbol dimensions')
    if (!w || !h) return
    const translated = current.matrix
    const local = bounds
      ? product(translated, viewportMatrix(bounds, w, h, template.attrs.get('preserveAspectRatio')))
      : translated
    const viewport = contours(
      {
        name: 'rect',
        empty: true,
        attrs: new Map([
          ['width', String(w)],
          ['height', String(h)],
        ]),
      },
      translated,
      vertices,
    )
    const clip = coverage(viewport, target.width, target.height, budget)
    if (!clip) return
    // A symbol only needs a layer the size of its visible viewport. Keep nested
    // coordinates in local pixels and translate back once when compositing.
    const matrix = product([1, 0, 0, 1, -clip.left, -clip.top], local)
    draw(
      template,
      {
        ...current,
        matrix,
        viewportWidth: bounds?.width ?? w,
        viewportHeight: bounds?.height ?? h,
      },
      target,
      clip,
    )
  }

  function draw(node: SvgElement, parent: Style, target: Surface, viewport?: SvgClip) {
    if (++instances > 16384 || active.size >= 32) throw limitExceeded('SVG instance limit exceeded')
    if (active.has(node)) throw unsupportedOperation('Circular SVG reference')
    active.add(node)
    const { name, attrs } = node
    // Charge repeated parsing of attributes when local references share a large template.
    for (const value of attrs.values()) budget.spend(value.length)
    const current = style(node, parent)
    if (name === 'use') {
      const x = length(attrs.get('x')),
        y = length(attrs.get('y'))
      current.matrix = product(current.matrix, [1, 0, 0, 1, x, y])
    }
    const group = name === 'svg' || name === 'g' || name === 'symbol' || name === 'mask'
    const alpha = opacity(attrs.get('opacity'))
    const filter = server(attrs.get('filter'), 'filter')
    const mask = server(attrs.get('mask'), 'mask')
    const clipping = server(attrs.get('clip-path'), 'clipPath')
    const multiple =
      group || name === 'use' || (current.stroke !== 'none' && current.fill !== 'none')
    // Render shared effects after the children have been combined.
    const isolate = filter || mask || viewport || (multiple && (alpha !== 1 || clipping))
    const { width, height } = viewport ?? target
    const bytes = width * height * 4
    if (isolate) layers.reserve(bytes)
    const surface = isolate ? { data: new Uint8Array(bytes), width, height } : target
    const pixels = surface.data
    const clip =
      clipping && !isolate
        ? clipPath(clipping, current.matrix, width, height, budget, vertices)
        : undefined
    if (group) {
      for (const child of node.children)
        if (!nonPainting.has(child.name)) draw(child, current, surface)
    } else if (name === 'use') drawInstance(node, current, surface)
    else if (name === 'text') label(node, current, surface, isolate ? 1 : alpha, clip)
    else shape(node, current, surface, isolate ? 1 : alpha, clip)
    if (isolate) {
      if (filter) {
        const scratch = filter.children.some((child) => child.name !== 'feOffset')
        if (scratch) layers.reserve(bytes)
        applySvgFilter(filter, pixels, width, height, current.matrix, budget)
        if (scratch) layers.release(bytes)
      }
      if (viewport) clipLayer(pixels, width, { ...viewport, left: 0, top: 0 }, budget)
      if (clipping)
        clipLayer(
          pixels,
          width,
          clipPath(clipping, current.matrix, width, height, budget, vertices),
          budget,
        )
      if (mask) {
        layers.reserve(bytes)
        const coverage = new Uint8Array(bytes)
        const { matrix, viewportWidth, viewportHeight } = current
        draw(
          mask,
          { ...base, matrix, viewportWidth, viewportHeight },
          { data: coverage, width, height },
        )
        applyMask(pixels, coverage, mask, width, height, current, budget, vertices)
        layers.release(bytes)
      }
      budget.spend(width * height)
      if (viewport) {
        for (let y = 0; y < height; y++) {
          const offset = ((viewport.top + y) * target.width + viewport.left) * 4
          blendRow(
            target.data,
            offset,
            pixels.subarray(y * width * 4, (y + 1) * width * 4),
            alpha,
            4,
            4,
          )
        }
      } else blendRow(target.data, 0, pixels, alpha, 4, 4)
      layers.release(bytes)
    }
    active.delete(node)
  }
  draw(root, base, { data, width, height })
  return {
    width,
    height,
    data,
    format: 'rgba8' as const,
    stride: width * 4,
    alpha: 'straight' as const,
  }
}
