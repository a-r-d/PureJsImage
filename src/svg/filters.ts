import { cssColor } from '../css-color.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { parseBackground } from '../pipeline.ts'
import { decodeSrgbSample, encodeSrgbSample } from '../resize.ts'
import type { WorkBudget } from '../text/outlines.ts'
import { type Matrix, scalar } from './geometry.ts'
import { clipLayer, type ObjectBounds } from './layers.ts'
import type { SvgElement } from './markup.ts'
import { coverage, type SvgClip } from './raster.ts'

function attributes(element: SvgElement, names: string[]) {
  for (const [key, value] of element.attrs) {
    if (key !== 'id' && key !== 'color-interpolation-filters' && !names.includes(key))
      throw unsupportedOperation(`Unsupported SVG filter attribute: ${key}`)
    if (value.length > 256) throw limitExceeded('SVG filter attribute too long')
  }
  if (element.text.trim()) throw invalidInput('Unexpected SVG filter content')
}

function fraction(value: string) {
  return value.endsWith('%') ? scalar(value.slice(0, -1)) / 100 : scalar(value)
}

// Scaling can put an integral edge or displacement a few ulps past a pixel.
function snapPixel(value: number) {
  const rounded = Math.round(value)
  const tolerance = Math.min(1e-8, 8 * Number.EPSILON * Math.max(1, Math.abs(value)))
  return Math.abs(value - rounded) <= tolerance ? rounded : value
}

// The output viewport clips only the last result. Intermediate pixels can move
// outside it and back, so use the explicit region as the isolated surface.
export function filterFrame(filter: SvgElement, [a, b, c, d, e, f]: Matrix) {
  const { attrs } = filter
  const units = attrs.get('filterUnits') ?? 'objectBoundingBox'
  if (units === 'objectBoundingBox') return
  if (units !== 'userSpaceOnUse') throw unsupportedOperation('Unsupported SVG filter units')
  if (b || c || a <= 0 || d <= 0)
    throw unsupportedOperation(
      'SVG user-space filter regions require positive axis-aligned scaling',
    )
  function number(key: string) {
    const value = attrs.get(key)
    if (!value || value.endsWith('%'))
      throw unsupportedOperation('Specify a numeric SVG filter region')
    if (value.length > 256) throw limitExceeded('SVG filter attribute too long')
    return scalar(value)
  }
  const x = a * number('x') + e
  const y = d * number('y') + f
  const w = a * number('width')
  const h = d * number('height')
  if (w < 0 || h < 0 || !Number.isFinite(x + w) || !Number.isFinite(y + h))
    throw invalidInput('Invalid SVG filter region')
  const left = Math.floor(snapPixel(x)),
    top = Math.floor(snapPixel(y))
  const width = w ? Math.ceil(snapPixel(x + w)) - left : 0
  const height = h ? Math.ceil(snapPixel(y + h)) - top : 0
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(top) || width > 65536 || height > 65536)
    throw limitExceeded('SVG filter region exceeds layer dimensions')
  return { left, top, width, height }
}

// Text is painted directly into the isolated layer, without shape contours.
function paintedBounds(data: Uint8Array, width: number, height: number) {
  let x0 = width,
    y0 = height,
    x1 = 0,
    y1 = 0
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!data[i]) continue
      x0 = Math.min(x, x0)
      x1 = Math.max(x + 1, x1)
      y0 = Math.min(y, y0)
      y1 = Math.max(y + 1, y1)
    }
  }
  return { left: x0, top: y0, right: x1, bottom: y1 }
}

interface FilterRegion {
  x0: number
  y0: number
  x1: number
  y1: number
  clip?: SvgClip
}

function region(
  filter: SvgElement,
  data: Uint8Array,
  width: number,
  height: number,
  matrix: Matrix,
  box: ObjectBounds | undefined,
  budget: WorkBudget,
): FilterRegion {
  const { attrs } = filter
  if (attrs.get('filterUnits') === 'userSpaceOnUse') return { x0: 0, y0: 0, x1: width, y1: height }
  const geometry = box && !box.hasText ? box : undefined
  const bounds = geometry ?? paintedBounds(data, width, height)
  const dx = Math.max(0, bounds.right - bounds.left),
    dy = Math.max(0, bounds.bottom - bounds.top)
  const left = (dx ? bounds.left : 0) + dx * fraction(attrs.get('x') ?? '-10%')
  const top = (dy ? bounds.top : 0) + dy * fraction(attrs.get('y') ?? '-10%')
  const w = dx * fraction(attrs.get('width') ?? '120%')
  const h = dy * fraction(attrs.get('height') ?? '120%')
  if (w < 0 || h < 0 || !Number.isFinite(left + w) || !Number.isFinite(top + h))
    throw invalidInput('Invalid SVG filter region')
  if (!w || !h) return { x0: 0, y0: 0, x1: 0, y1: 0 }
  // Resolve fractions in user space first, then map the rectangle to the
  // filter surface. Either axis may be reversed or rotated into the other.
  const [a, b, c, d, e, f]: Matrix = geometry ? matrix : [1, 0, 0, 1, 0, 0]
  const x = a * left + c * top + e,
    y = b * left + d * top + f
  if ((a && c) || (b && d)) {
    const corners = [
      { x, y },
      { x: x + a * w, y: y + b * w },
      { x: x + a * w + c * h, y: y + b * w + d * h },
      { x: x + c * h, y: y + d * h },
    ]
    const clip = coverage([corners], width, height, budget)
    if (!clip) return { x0: 0, y0: 0, x1: 0, y1: 0 }
    // Use a hard pixel clip for every primitive. Reapplying partial alpha
    // would fade the same edge repeatedly, even for identity offsets.
    budget.spend(clip.mask.length)
    for (let i = 0; i < clip.mask.length; i++) clip.mask[i] = Number(clip.mask[i]) >= 128 ? 255 : 0
    return { x0: 0, y0: 0, x1: width, y1: height, clip }
  }
  const x0 = x + Math.min(0, a * w) + Math.min(0, c * h)
  const y0 = y + Math.min(0, b * w) + Math.min(0, d * h)
  const x1 = x + Math.max(0, a * w) + Math.max(0, c * h)
  const y1 = y + Math.max(0, b * w) + Math.max(0, d * h)
  if (![x0, y0, x1, y1].every(Number.isFinite)) throw invalidInput('Invalid SVG filter region')
  return {
    x0: Math.max(0, Math.floor(snapPixel(x0))),
    y0: Math.max(0, Math.floor(snapPixel(y0))),
    x1: Math.min(width, Math.ceil(snapPixel(x1))),
    y1: Math.min(height, Math.ceil(snapPixel(y1))),
  }
}

function clip(data: Uint8Array, width: number, { x0, y0, x1, y1 }: FilterRegion) {
  if (x0 >= x1 || y0 >= y1) {
    data.fill(0)
    return
  }
  data.fill(0, 0, (y0 * width + x0) * 4)
  for (let y = y0; y < y1; y++) data.fill(0, (y * width + x1) * 4, ((y + 1) * width + x0) * 4)
  data.fill(0, y1 * width * 4)
}

const spaces = new Map<string, { decode: Float64Array; encode: Uint8Array }>()

function colorSpace(space: string) {
  if (space !== 'linearRGB' && space !== 'sRGB')
    throw unsupportedOperation('Unsupported SVG filter color space')
  const cached = spaces.get(space)
  if (cached) return cached
  const decode = new Float64Array(256)
  const encode = new Uint8Array(4097)
  for (let i = 0; i < 256; i++)
    decode[i] = 4096 * (space === 'sRGB' ? i / 255 : decodeSrgbSample(i / 255))
  for (let i = 0; i < encode.length; i++)
    encode[i] = Math.round(255 * (space === 'sRGB' ? i / 4096 : encodeSrgbSample(i / 4096)))
  const tables = { decode, encode }
  spaces.set(space, tables)
  return tables
}

function kernel(sigma: number) {
  if (sigma < 0) throw invalidInput('Negative SVG standard deviation')
  if (!Number.isFinite(sigma) || sigma > 32)
    throw limitExceeded('SVG filter exceeds 32-pixel standard deviation')
  if (sigma === 0) return Float64Array.of(1)
  const radius = Math.ceil(sigma * 3)
  const weights = new Float64Array(2 * radius + 1)
  let total = 0
  for (let i = -radius; i <= radius; i++) {
    const value = Math.exp(-0.5 * (i / sigma) ** 2)
    weights[i + radius] = value
    total += value
  }
  for (let i = 0; i < weights.length; i++) weights[i] = Number(weights[i]) / total
  return weights
}

// Each pass weights straight color by coverage. Out-of-bounds taps are transparent.
function blur(
  source: Uint8Array,
  output: Uint8Array,
  size: number,
  lines: number,
  step: number,
  lineStep: number,
  weights: Float64Array,
  { decode, encode }: ReturnType<typeof colorSpace>,
) {
  const radius = weights.length >> 1
  for (let line = 0; line < lines; line++) {
    for (let i = 0, p = line * lineStep; i < size; i++, p += step) {
      const end = Math.min(radius, size - 1 - i)
      let r = 0,
        g = 0,
        b = 0,
        alpha = 0
      for (let j = Math.max(-i, -radius); j <= end; j++) {
        const from = p + j * step
        const weight = Number(weights[j + radius]) * Number(source[from + 3])
        alpha += weight
        r += Number(decode[Number(source[from])]) * weight
        g += Number(decode[Number(source[from + 1])]) * weight
        b += Number(decode[Number(source[from + 2])]) * weight
      }
      output[p + 3] = Math.round(alpha)
      if (alpha < 0.5) {
        output[p] = output[p + 1] = output[p + 2] = 0
        continue
      }
      output[p] = Number(encode[Math.round(r / alpha)])
      output[p + 1] = Number(encode[Math.round(g / alpha)])
      output[p + 2] = Number(encode[Math.round(b / alpha)])
    }
  }
}

function shadow(
  data: Uint8Array,
  scratch: Uint8Array,
  width: number,
  height: number,
  dx: number,
  dy: number,
  horizontal: Float64Array,
  vertical: Float64Array,
  attrs: ReadonlyMap<string, string>,
  { decode, encode }: ReturnType<typeof colorSpace>,
) {
  const color = parseBackground(cssColor(attrs.get('flood-color') ?? 'black'))
  const opacity =
    (color[3] / 255) * Math.max(0, Math.min(1, fraction(attrs.get('flood-opacity') ?? '1')))
  const rx = horizontal.length >> 1,
    ry = vertical.length >> 1
  // Only the alpha plane casts a shadow. Sample it at the displaced position
  // during the vertical pass so the original layer can be updated in place.
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      let sum = 0
      const end = Math.min(rx, width - 1 - x)
      for (let k = Math.max(-x, -rx); k <= end; k++)
        sum += Number(horizontal[k + rx]) * Number(data[(i + k) * 4 + 3])
      scratch[i] = Math.round(sum)
    }
  }
  for (let y = Math.max(0, dy); y < Math.min(height, height + dy); y++) {
    const end = Math.min(ry, height - 1 - y + dy)
    for (let x = Math.max(0, dx); x < Math.min(width, width + dx); x++) {
      const p = (y * width + x) * 4
      const front = Number(data[p + 3])
      if (front === 255) continue
      let sum = 0
      for (let k = Math.max(dy - y, -ry); k <= end; k++)
        sum += Number(vertical[k + ry]) * Number(scratch[(y - dy + k) * width + x - dx])
      const back = sum * opacity * (1 - front / 255)
      const total = front + back
      if (total < 0.5) continue
      for (let c = 0; c < 3; c++) {
        const value =
          Number(decode[Number(data[p + c])]) * front + Number(decode[Number(color[c])]) * back
        data[p + c] = Number(encode[Math.round(value / total)])
      }
      data[p + 3] = Math.round(total)
    }
  }
}

/** Apply a bounded chain of filter primitives to one isolated, straight RGBA8 viewport. */
export function applySvgFilter(
  filter: SvgElement,
  data: Uint8Array,
  width: number,
  height: number,
  matrix: Matrix,
  budget: WorkBudget,
  box: ObjectBounds | undefined,
) {
  attributes(filter, ['filterUnits', 'primitiveUnits', 'x', 'y', 'width', 'height'])
  if ((filter.attrs.get('primitiveUnits') ?? 'userSpaceOnUse') !== 'userSpaceOnUse')
    throw unsupportedOperation('Expected user-space SVG filter primitives')
  if (!filter.children.length) throw unsupportedOperation('Expected SVG filter primitives')
  if (filter.children.length > 16) throw limitExceeded('Too many SVG filter primitives')
  const pixels = width * height
  budget.spend(pixels)
  const bounds = region(filter, data, width, height, matrix, box, budget)
  // Isolate the source too, or a shift or blur can bring pixels from outside
  // the requested filter region back into the result.
  if (bounds.clip) clipLayer(data, width, bounds.clip, budget)
  else if (bounds.x0 || bounds.y0 || bounds.x1 !== width || bounds.y1 !== height)
    clip(data, width, bounds)
  const [a, b, c, d] = matrix
  let scratch: Uint8Array | undefined
  let previous = 'SourceGraphic'
  for (const child of filter.children) {
    const { name, attrs } = child
    const drop = name === 'feDropShadow',
      shift = name === 'feOffset'
    if (child.children.length || (!drop && !shift && name !== 'feGaussianBlur'))
      throw unsupportedOperation('Unsupported SVG filter primitive')
    attributes(child, [
      'in',
      'result',
      ...(shift || drop ? ['dx', 'dy'] : []),
      ...(!shift ? ['stdDeviation'] : []),
      ...(drop ? ['flood-color', 'flood-opacity'] : []),
    ])
    const input = attrs.get('in')
    const alphaOnly = previous === 'SourceGraphic' && input === 'SourceAlpha'
    if (input !== undefined && !alphaOnly && (!previous || input !== previous))
      throw unsupportedOperation('SVG filters only accept the preceding result')
    previous = attrs.get('result') ?? ''
    if (
      attrs.has('result') &&
      (!/^[\w.-]+$/.test(previous) || previous === 'SourceGraphic' || previous === 'SourceAlpha')
    )
      throw invalidInput('Invalid SVG filter result name')
    const space = colorSpace(
      attrs.get('color-interpolation-filters') ??
        filter.attrs.get('color-interpolation-filters') ??
        'linearRGB',
    )
    const x = scalar(attrs.get('dx') ?? (drop ? '2' : '0')),
      y = scalar(attrs.get('dy') ?? (drop ? '2' : '0'))
    const dx = snapPixel(a * x + c * y),
      dy = snapPixel(b * x + d * y)
    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy))
      throw unsupportedOperation('SVG filter offsets require whole device pixels')
    budget.spend(pixels * 2)
    if (alphaOnly) {
      budget.spend(pixels)
      for (let i = 0; i < data.length; i += 4) data[i] = data[i + 1] = data[i + 2] = 0
    }
    if (shift) {
      if (Math.abs(dx) >= width || Math.abs(dy) >= height) data.fill(0)
      else {
        // One overlapping byte move. Clip away both the uncovered edges
        // and pixels carried across row boundaries by the horizontal shift.
        const delta = 4 * (dy * width + dx)
        data.copyWithin(Math.max(0, delta), Math.max(0, -delta))
        clip(data, width, {
          x0: Math.max(dx, bounds.x0),
          x1: Math.min(width + dx, bounds.x1),
          y0: Math.max(dy, bounds.y0),
          y1: Math.min(height + dy, bounds.y1),
        })
        if (bounds.clip) clipLayer(data, width, bounds.clip, budget)
      }
      continue
    }
    const parts = (attrs.get('stdDeviation') ?? (drop ? '2' : '0')).trim().split(/\s*,\s*|\s+/, 3)
    if (parts.length > 2) throw invalidInput('Expected one or two standard deviations')
    const sx = scalar(parts[0] ?? ''),
      sy = parts[1] === undefined ? sx : scalar(parts[1])
    if (b || c) throw unsupportedOperation('SVG blur requires axis-aligned scaling')
    const horizontal = kernel(sx * Math.abs(a)),
      vertical = kernel(sy * Math.abs(d))
    budget.spend(pixels * (horizontal.length + vertical.length))
    scratch ??= new Uint8Array(data.length)
    if (drop) shadow(data, scratch, width, height, dx, dy, horizontal, vertical, attrs, space)
    else {
      blur(data, scratch, width, height, 4, width * 4, horizontal, space)
      blur(scratch, data, height, width, width * 4, 4, vertical, space)
    }
    clip(data, width, bounds)
  }
}
