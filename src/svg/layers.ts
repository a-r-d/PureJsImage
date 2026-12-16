import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { rec709Luma } from '../luma.ts'
import type { WorkBudget } from '../text/outlines.ts'
import { contours, length, type Matrix, scalar, transform } from './geometry.ts'
import type { SvgElement } from './markup.ts'
import type { PathBudget } from './path.ts'
import { coverage, type SvgClip, unionCoverage } from './raster.ts'

export function evenOdd(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback
  if (value === 'evenodd') return true
  if (value === 'nonzero') return false
  throw unsupportedOperation('Unsupported SVG winding rule')
}

// Each clip shape has its own winding rule. Combine their coverage by union.
export function clipPath(
  node: SvgElement,
  matrix: Matrix,
  width: number,
  height: number,
  budget: WorkBudget,
  vertices: PathBudget,
): SvgClip {
  const parent = transform(matrix, node.attrs.get('transform'))
  const shapes = node.children.map((shape) => {
    vertices.closed?.clear()
    return {
      contours: contours(shape, transform(parent, shape.attrs.get('transform')), vertices),
      evenOdd: evenOdd(shape.attrs.get('clip-rule') ?? node.attrs.get('clip-rule')),
    }
  })
  return (
    unionCoverage(shapes, width, height, budget) ?? {
      left: 0,
      top: 0,
      width: 0,
      height: 0,
      mask: new Uint8Array(0),
    }
  )
}

export function clipLayer(data: Uint8Array, width: number, clip: SvgClip, budget: WorkBudget) {
  budget.spend(data.length / 4)
  // A filter surface can start inside or outside a symbol's viewport.
  const left = Math.max(0, clip.left)
  const top = Math.max(0, clip.top)
  const right = Math.min(width, clip.left + clip.width)
  const bottom = Math.min(data.length / (4 * width), clip.top + clip.height)
  if (left >= right || top >= bottom) {
    data.fill(0)
    return
  }
  data.fill(0, 0, 4 * width * top)
  data.fill(0, 4 * width * bottom)
  for (let y = top; y < bottom; y++) {
    const row = 4 * width * y
    const start = row + 4 * left
    data.fill(0, row, start)
    data.fill(0, row + right * 4, row + width * 4)
    const src = (y - clip.top) * clip.width - clip.left
    for (let x = left, j = start + 3; x < right; x++, j += 4)
      data[j] = Math.round((Number(data[j]) * Number(clip.mask[src + x])) / 255)
  }
}

// Object bounding boxes exclude stroke, filters, and clipping. Accumulate the
// existing contours in the element's user space, even for descendants
// painted into a translated symbol or filter surface.
export class ObjectBounds {
  readonly matrix: Matrix
  readonly masked: boolean
  hasText = false
  left = Infinity
  top = Infinity
  right = -Infinity
  bottom = -Infinity

  constructor([a, b, c, d, e, f]: Matrix, left: number, top: number, masked: boolean) {
    this.matrix = [a, b, c, d, e + left, f + top]
    this.masked = masked
  }

  include(paths: ReturnType<typeof contours>, left: number, top: number, budget: WorkBudget) {
    const [a, b, c, d, e, f] = this.matrix
    const det = a * d - b * c
    if (!det) return
    for (const path of paths) {
      budget.spend(path.length)
      for (const point of path) {
        const x = point.x + (left - e),
          y = point.y + (top - f)
        const u = (d * x - c * y) / det,
          v = (a * y - b * x) / det
        this.left = Math.min(this.left, u)
        this.top = Math.min(this.top, v)
        this.right = Math.max(this.right, u)
        this.bottom = Math.max(this.bottom, v)
      }
    }
  }
}

export function applyMask(
  layer: Uint8Array,
  mask: Uint8Array,
  node: SvgElement,
  width: number,
  height: number,
  {
    matrix,
    viewportWidth,
    viewportHeight,
  }: { matrix: Matrix; viewportWidth: number; viewportHeight: number },
  budget: WorkBudget,
  vertices: PathBudget,
  box: ObjectBounds | undefined,
) {
  const attrs = node.attrs
  if ((attrs.get('maskContentUnits') ?? 'userSpaceOnUse') !== 'userSpaceOnUse')
    throw unsupportedOperation('Use user coordinates for SVG mask content')
  const mode = attrs.get('mask-type') ?? 'luminance'
  if (mode !== 'alpha' && mode !== 'luminance')
    throw unsupportedOperation('Unsupported SVG mask type')
  const units = attrs.get('maskUnits') ?? 'objectBoundingBox'
  if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse')
    throw unsupportedOperation('Unsupported SVG mask units')
  if (units === 'objectBoundingBox' && ['x', 'y', 'width', 'height'].some((key) => attrs.has(key)))
    throw unsupportedOperation('Specify mask regions in user space')
  const region = new Map<string, string>()
  if (box) {
    const w = box.right - box.left,
      h = box.bottom - box.top
    if (w <= 0 || h <= 0) {
      layer.fill(0)
      return
    }
    region.set('x', String(box.left - 0.1 * w))
    region.set('y', String(box.top - 0.1 * h))
    region.set('width', String(1.2 * w))
    region.set('height', String(1.2 * h))
  } else {
    for (const key of ['x', 'y', 'width', 'height']) {
      const value = attrs.get(key)
      const size = key === 'width' || key === 'height'
      const extent = key === 'x' || key === 'width' ? viewportWidth : viewportHeight
      const n = value?.endsWith('%')
        ? (scalar(value.slice(0, -1)) * extent) / 100
        : length(value, extent * (size ? 1.2 : -0.1))
      if (size && n < 0) throw invalidInput('Invalid SVG mask region')
      region.set(key, String(n))
    }
  }
  const paths = contours({ ...node, name: 'rect', attrs: region }, matrix, vertices)
  const clip = coverage(paths, width, height, budget)
  if (!clip) {
    layer.fill(0)
    return
  }
  clipLayer(mask, width, clip, budget)
  budget.spend(width * height)
  if (mode === 'alpha') {
    for (let i = 3; i < layer.length; i += 4)
      layer[i] = Math.round((Number(layer[i]) * Number(mask[i])) / 255)
  } else {
    for (let i = 0; i < layer.length; i += 4) {
      const luma = rec709Luma(Number(mask[i]), Number(mask[i + 1]), Number(mask[i + 2]))
      layer[i + 3] = Math.round((Number(layer[i + 3]) * Number(mask[i + 3]) * luma) / 65025)
    }
  }
}

// Limit the combined temporary RGBA layers independently of the input byte limit.
export function layerBudget(bytes: number, maxDecodedBytes: number, budget: WorkBudget) {
  const maximum = Math.min(64 * 1024 * 1024, maxDecodedBytes - bytes)
  let live = 0
  return {
    reserve(bytes: number) {
      live += bytes
      if (live > maximum) throw limitExceeded('SVG layer allocation limit exceeded')
      budget.spend(bytes / 4)
    },
    release(bytes: number) {
      live -= bytes
    },
  }
}
