import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { WorkBudget } from '../text/outlines.ts'
import { contours, length, type Matrix, scalar, transform } from './geometry.ts'
import type { SvgElement } from './markup.ts'
import type { PathBudget } from './path.ts'
import { coverage, type SvgClip } from './raster.ts'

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
  const empty = { left: 0, top: 0, width: 0, height: 0, mask: new Uint8Array(0) }
  let union: SvgClip | undefined
  for (const shape of node.children) {
    vertices.closed?.clear()
    const paths = contours(shape, transform(parent, shape.attrs.get('transform')), vertices)
    const area = coverage(
      paths,
      width,
      height,
      budget,
      true,
      evenOdd(shape.attrs.get('clip-rule') ?? node.attrs.get('clip-rule')),
    )
    if (!area) continue
    if (node.children.length === 1) return area
    if (!union) {
      budget.spend(width * height)
      union = { left: 0, top: 0, width, height, mask: new Uint8Array(width * height) }
    }
    for (let y = 0; y < area.height; y++) {
      let dst = (area.top + y) * width + area.left
      let src = y * area.width
      for (let x = 0; x < area.width; x++, dst++, src++) {
        const a = Number(area.mask[src])
        union.mask[dst] = a + Math.round(((255 - a) * Number(union.mask[dst])) / 255)
      }
    }
  }
  return union ?? empty
}

export function clipLayer(data: Uint8Array, width: number, clip: SvgClip, budget: WorkBudget) {
  budget.spend(data.length / 4)
  data.fill(0, 0, 4 * width * clip.top)
  data.fill(0, 4 * width * (clip.top + clip.height))
  for (let y = 0; y < clip.height; y++) {
    const row = 4 * width * (clip.top + y)
    const start = row + 4 * clip.left
    data.fill(0, row, start)
    data.fill(0, start + clip.width * 4, row + width * 4)
    for (let x = 0, j = start + 3; x < clip.width; x++, j += 4)
      data[j] = Math.round((Number(data[j]) * Number(clip.mask[y * clip.width + x])) / 255)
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
  if (units === 'userSpaceOnUse') {
    const region = new Map<string, string>()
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
    const paths = contours({ ...node, name: 'rect', attrs: region }, matrix, vertices)
    const clip = coverage(paths, width, height, budget)
    if (!clip) {
      layer.fill(0)
      return
    }
    clipLayer(mask, width, clip, budget)
  }
  budget.spend(width * height)
  if (mode === 'alpha') {
    for (let i = 3; i < layer.length; i += 4)
      layer[i] = Math.round((Number(layer[i]) * Number(mask[i])) / 255)
  } else {
    for (let i = 0; i < layer.length; i += 4) {
      const luma =
        0.2126 * Number(mask[i]) + 0.7152 * Number(mask[i + 1]) + 0.0722 * Number(mask[i + 2])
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
