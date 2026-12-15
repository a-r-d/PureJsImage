import { overlayRowFilter } from './composite.ts'
import { cssColor } from './css-color.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import type { Gradient } from './gradient.ts'
import {
  type CompositeLayer,
  compositePlacement,
  parseBackground,
  prepareOverlay,
} from './pipeline.ts'
import { parsePath } from './svg/path.ts'
import { strokeContours } from './svg/stroke.ts'

export { type Gradient, type GradientStop, linearGradient, radialGradient } from './gradient.ts'
export { cssColor }

type Ink = string | Gradient

export interface Point {
  readonly x: number
  readonly y: number
}
export interface Box extends Point {
  readonly width: number
  readonly height: number
}
export interface ShadowOptions {
  readonly color?: string
  readonly dx?: number
  readonly dy?: number
  /** Radius in pixels of the separable box blur. */
  readonly radius?: number
}
const coordinate = (v: number) => {
  if (!Number.isFinite(v) || Math.abs(v) > 1e7) throw invalidInput('Invalid drawing coordinate')
  return v
}
function checkBox({ x, y, width, height }: Box) {
  if (coordinate(width) <= 0 || coordinate(height) <= 0) throw invalidInput('Invalid shape size')
  coordinate(x)
  coordinate(y)
}

type Paint =
  | ((y: number, first: number, width: number, row: Uint8Array, alpha: number) => void)
  | { sample(y: number, first: number, coverage: Float32Array): void }

function preparePaint(
  row: Uint8Array,
  paint: Paint,
  [r, g, b, a]: readonly [number, number, number, number],
) {
  if (typeof paint === 'function') {
    for (let i = 0; i < row.length; i += 4) {
      row[i] = r
      row[i + 1] = g
      row[i + 2] = b
    }
    return (y: number, first: number) => paint(y, first, row.length / 4, row, a)
  }
  // Accumulate four subrows before rounding alpha. Each float reuses its own RGBA pixel.
  const coverage = new Float32Array(row.buffer)
  return (y: number, first: number) => {
    coverage.fill(0)
    paint.sample(y, first, coverage)
    for (let i = 0, p = 0; i < coverage.length; i++, p += 4) {
      const alpha = Math.round((a * Number(coverage[i])) / 4)
      row[p] = r
      row[p + 1] = g
      row[p + 2] = b
      row[p + 3] = alpha
    }
  }
}

// Clip before allocating. The only raster retained by each primitive is one source row.
function shape(bounds: Box, color: Ink, paint: Paint, edges = 0): CompositeLayer {
  if (typeof color !== 'string' && (!color || typeof color.paint !== 'function'))
    throw invalidInput('Expected solid or gradient paint')
  const rgba = parseBackground(typeof color === 'string' ? cssColor(color) : '#000000')
  return {
    [prepareOverlay](options) {
      const { left = 0, top = 0, opacity, blend } = compositePlacement(options)
      if (options.gravity !== undefined) throw invalidInput('Drawing uses absolute coordinates')
      return {
        type: 'composite',
        render(width, height, _limits, format) {
          const x0 = Math.max(0, Math.floor(bounds.x) + left)
          const x1 = Math.min(width, Math.ceil(bounds.x + bounds.width) + left)
          const y0 = Math.max(0, Math.floor(bounds.y) + top)
          const y1 = Math.min(height, Math.ceil(bounds.y + bounds.height) + top)
          if (x1 <= x0 || y1 <= y0 || !rgba[3] || !opacity) return undefined
          if (edges * (y1 - y0) > 16_777_216) throw limitExceeded('Path scan limit exceeded')
          const row = new Uint8Array(4 * (x1 - x0))
          const paintRow = preparePaint(row, paint, rgba)
          return {
            top: y0,
            bottom: y1,
            filter: overlayRowFilter(
              width,
              format,
              x0,
              y0,
              y1,
              opacity,
              4,
              (y) => {
                paintRow(y + y0 - top, x0 - left)
                if (typeof color !== 'string') color.paint(row, x0, y + y0)
                return row
              },
              blend,
            ),
          }
        },
      }
    },
  }
}
const overlap = (start: number, end: number, low: number, high: number) =>
  Math.max(0, Math.min(end, high) - Math.max(start, low))

function addSpan(coverage: Float32Array, left: number, right: number) {
  for (let i = Math.max(0, Math.floor(left)); i < Math.min(coverage.length, right); i++)
    coverage[i] = Number(coverage[i]) + overlap(i, i + 1, left, right)
}

export function rectangle(box: Box, color: Ink, strokeWidth?: number): CompositeLayer {
  checkBox(box)
  const { x, y, width, height } = box
  if (strokeWidth !== undefined)
    return polygon(
      [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ],
      color,
      strokeWidth,
    )
  return shadowBox(box, color, 0, 0, 0)
}
function shadowValues({ dx = 2, dy = 2, radius = 3, color = '#00000080' }: ShadowOptions) {
  if (
    !Number.isSafeInteger(dx) ||
    !Number.isSafeInteger(dy) ||
    !Number.isInteger(radius) ||
    radius < 0 ||
    radius > 128
  )
    throw invalidInput('Shadow offsets must be integers and radius must be 0 to 128')
  return { dx, dy, radius, color }
}
/** Draw the shadow behind a rectangle. Paint the rectangle separately on top. */
export function boxShadow(box: Box, options: ShadowOptions = {}): CompositeLayer {
  checkBox(box)
  const { dx, dy, radius: r, color } = shadowValues(options)
  return shadowBox(box, color, dx, dy, r)
}
function shadowBox(box: Box, color: Ink, dx: number, dy: number, r: number) {
  const x = box.x + dx,
    y = box.y + dy
  const right = x + box.width,
    bottom = y + box.height
  const area = (2 * r + 1) ** 2
  return shape(
    { x: x - r, y: y - r, width: box.width + 2 * r, height: box.height + 2 * r },
    color,
    (py, start, n, row, a) => {
      const vertical = (a * overlap(py - r, py + r + 1, y, bottom)) / area
      for (let i = 0; i < n; i++)
        row[4 * i + 3] = Math.round(vertical * overlap(start + i - r, start + i + r + 1, x, right))
    },
  )
}

/** Filled ellipse inscribed in the box. Sample four horizontal chords per row. */
export function ellipse(box: Box, color: Ink, strokeWidth?: number): CompositeLayer {
  checkBox(box)
  const rx = box.width / 2,
    ry = box.height / 2,
    cx = box.x + rx,
    cy = box.y + ry
  if (strokeWidth !== undefined) {
    const count = Math.max(16, Math.ceil(Math.PI * Math.sqrt(4 * Math.max(rx, ry))))
    if (count > 4096) throw limitExceeded('Ellipse outline vertex limit exceeded')
    return polygon(
      Array.from({ length: count }, (_, i) => ({
        x: cx + rx * Math.cos((i * 2 * Math.PI) / count),
        y: cy + ry * Math.sin((i * 2 * Math.PI) / count),
      })),
      color,
      strokeWidth,
    )
  }
  return shape({ ...box }, color, {
    sample(y, first, coverage) {
      for (let j = 0; j < 4; j++) {
        const half = rx * Math.sqrt(Math.max(0, 1 - ((y + (j + 0.5) / 4 - cy) / ry) ** 2))
        addSpan(coverage, cx - half - first, cx + half - first)
      }
    },
  })
}

/** Stroke with round caps. Integer endpoints refer to pixel centers. */
export function line(from: Point, to: Point, color: Ink, thickness = 1): CompositeLayer {
  const x = coordinate(from.x),
    y = coordinate(from.y),
    dx = coordinate(to.x) - x,
    dy = coordinate(to.y) - y
  if (coordinate(thickness) <= 0) throw invalidInput('Invalid line thickness')
  const r = thickness / 2 + 0.5
  const length = dx * dx + dy * dy
  return shape(
    {
      x: Math.min(x, to.x) - r,
      y: Math.min(y, to.y) - r,
      width: Math.abs(dx) + 2 * r,
      height: Math.abs(dy) + 2 * r,
    },
    color,
    (py, first, n, row, a) => {
      for (let i = 0; i < n; i++) {
        const sx = first + i - x,
          sy = py - y
        const t = length ? Math.max(0, Math.min(1, (sx * dx + sy * dy) / length)) : 0
        const distance = Math.sqrt((sx - dx * t) ** 2 + (sy - dy * t) ** 2)
        row[i * 4 + 3] = Math.round(a * Math.max(0, Math.min(1, r - distance)))
      }
    },
  )
}

/** Even-odd fill at pixel centers, including concave polygons. */
export function polygon(
  points: readonly Point[],
  color: Ink,
  strokeWidth?: number,
): CompositeLayer {
  if (!Array.isArray(points) || points.length < 3 || points.length > 4096)
    throw invalidInput('Expected 3 to 4096 vertices')
  const xs = points.map((p: Point) => coordinate(p.x)),
    ys = points.map((p: Point) => coordinate(p.y))
  if (strokeWidth !== undefined) return pathLayer(strokeContours([[...points]], strokeWidth), color)
  const x = Math.min(...xs),
    y = Math.min(...ys)
  const hits: number[] = []
  return shape(
    { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y },
    color,
    (py, first, n, row, a) => {
      hits.length = 0
      const cy = py + 0.5
      for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
        const y1 = Number(ys[i]),
          y2 = Number(ys[j])
        if (y1 > cy !== y2 > cy)
          hits.push(Number(xs[i]) + ((cy - y1) * (Number(xs[j]) - Number(xs[i]))) / (y2 - y1))
      }
      hits.sort((a, b) => a - b)
      let k = 0
      for (let i = 0; i < n; i++) {
        while (k < hits.length && Number(hits[k]) <= first + i + 0.5) k++
        row[i * 4 + 3] = k % 2 ? a : 0
      }
    },
  )
}

/** Cast the current alpha silhouette behind the image, clipped to its existing canvas. */
export function dropShadow(options: ShadowOptions = {}): CompositeLayer {
  const { dx, dy, radius: r, color } = shadowValues(options)
  const rgba = parseBackground(cssColor(color))
  const radius = r + Math.abs(dy)
  return {
    [prepareOverlay](options) {
      if (Object.keys(options).length) throw invalidInput('Set shadow placement using dx and dy')
      return {
        type: 'composite',
        checkFormat(format) {
          if (format !== 'rgba8') throw unsupportedOperation('Drop shadows require straight rgba8')
        },
        render(width, height, limits) {
          if (Math.abs(dx) >= width + r || Math.abs(dy) >= height + r || !rgba[3]) return undefined
          const storage = 4 * width * (1 + Math.min(2 * radius + 1, height))
          if (radius > 512 || storage > Math.min(16 * 1024 * 1024, limits.maxDecodedBytes))
            throw limitExceeded('Shadow row window exceeds the working memory limit')
          const sums = new Uint32Array(width)
          const factor = rgba[3] / (255 * (2 * r + 1) ** 2)
          return {
            top: 0,
            bottom: height,
            radius,
            filter(rows, center, { data }, offset, y) {
              const update = (sy: number, sign: number) => {
                if (sy < 0 || sy >= height) return
                const input = rows(sy).data
                for (let x = 0; x < width; x++)
                  sums[x] = Number(sums[x]) + sign * Number(input[4 * x + 3])
              }
              const sy = y - dy
              if (radius) {
                if (!y) for (let k = sy - r; k < sy + r; k++) update(k, 1)
                update(sy + r, 1)
              } else {
                // Horizontal shadows can run in place after earlier layers.
                // Snapshot their current alpha before compositing the shadow.
                for (let x = 0; x < width; x++) sums[x] = Number(center.data[4 * x + 3])
              }
              let sum = 0
              for (let k = Math.max(0, -dx - r); k < Math.min(width, -dx + r); k++)
                sum += Number(sums[k])
              data.set(center.data, offset)
              for (let x = 0, i = offset; x < width; x++, i += 4) {
                sum += sums[x - dx + r] ?? 0
                const alpha = Number(data[i + 3])
                const contribution = sum * factor * (1 - alpha / 255)
                if (contribution > 0) {
                  const total = alpha + contribution
                  for (let k = 0; k < 3; k++)
                    data[i + k] = Math.round(
                      (alpha * Number(data[i + k]) + contribution * Number(rgba[k])) / total,
                    )
                  data[i + 3] = Math.round(total)
                }
                sum -= sums[x - dx - r] ?? 0
              }
              if (radius) update(sy - r, -1)
            },
          }
        },
      }
    },
  }
}

/** Nonzero fill, or a centered miter stroke with butt caps. */
export function path(d: string, color: Ink, strokeWidth?: number): CompositeLayer {
  if (typeof d !== 'string' || !d.length || d.length > 1048576)
    throw invalidInput('Expected a path up to 1 MiB')
  const closed = new Set<number>()
  const contours = parsePath(d, { remaining: 65536, closed })
  return pathLayer(
    strokeWidth === undefined ? contours : strokeContours(contours, strokeWidth, closed),
    color,
  )
}

function pathLayer(contours: Point[][], color: Ink): CompositeLayer {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  let count = 0
  for (const contour of contours) count += contour.length
  const edges = new Float64Array(count * 4)
  let size = 0
  for (const contour of contours) {
    let previous = contour.at(-1)
    if (!previous) continue
    for (const point of contour) {
      const x = coordinate(point.x),
        y = coordinate(point.y)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
      if (y !== previous.y) {
        edges[size++] = x
        edges[size++] = y
        edges[size++] = previous.x
        edges[size++] = previous.y
      }
      previous = point
    }
  }
  if (!size) return shape({ x: 0, y: 0, width: 0, height: 0 }, color, () => {})
  // Store a signed winding increment in the low bit of a fixed-point crossing.
  const hits = new Float64Array(size / 4)
  return shape(
    { x: left, y: top, width: right - left, height: bottom - top },
    color,
    {
      sample(py, first, coverage) {
        for (let s = 0; s < 4; s++) {
          const y = py + (s + 0.5) / 4
          let n = 0
          for (let k = 0; k < size; k += 4) {
            const y0 = Number(edges[k + 1]),
              y1 = Number(edges[k + 3])
            if (y0 > y === y1 > y) continue
            const x0 = Number(edges[k])
            const x = x0 + (Number(edges[k + 2]) - x0) * ((y - y0) / (y1 - y0))
            hits[n++] = Math.round((x - first) * 65536) * 2 + Number(y0 < y1)
          }
          hits.subarray(0, n).sort()
          let winding = 0,
            start = 0
          for (let i = 0; i < n; i++) {
            const hit = Number(hits[i]),
              end = Math.floor(hit / 2) / 65536
            if (!winding) start = end
            winding += hit & 1 ? 1 : -1
            if (!winding) addSpan(coverage, start, end)
          }
        }
      },
    },
    size / 4,
  )
}
