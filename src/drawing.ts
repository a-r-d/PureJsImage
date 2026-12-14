import { overlayRowFilter } from './composite.ts'
import { cssColor } from './css-color.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import {
  type CompositeLayer,
  compositePlacement,
  parseBackground,
  prepareOverlay,
} from './pipeline.ts'

export { cssColor }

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

type Paint = (y: number, first: number, width: number, row: Uint8Array, alpha: number) => void

// Clip before allocating. The only raster retained by each primitive is one source row.
function shape(bounds: Box, color: string, paint: Paint): CompositeLayer {
  const [r, g, b, a] = parseBackground(cssColor(color))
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
          if (x1 <= x0 || y1 <= y0 || !a || !opacity) return undefined
          const row = new Uint8Array(4 * (x1 - x0))
          for (let i = 0; i < row.length; i += 4) {
            row[i] = r
            row[i + 1] = g
            row[i + 2] = b
          }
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
                paint(y + y0 - top, x0 - left, x1 - x0, row, a)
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

export function rectangle(box: Box, color: string): CompositeLayer {
  return boxShadow(box, { color, dx: 0, dy: 0, radius: 0 })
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
export function ellipse(box: Box, color: string): CompositeLayer {
  checkBox(box)
  const rx = box.width / 2,
    ry = box.height / 2,
    cx = box.x + rx,
    cy = box.y + ry
  return shape({ ...box }, color, (y, first, n, row, a) => {
    for (let i = 0; i < n; i++) row[i * 4 + 3] = 0
    for (let j = 0; j < 4; j++) {
      const half = rx * Math.sqrt(Math.max(0, 1 - ((y + (j + 0.5) / 4 - cy) / ry) ** 2))
      const left = cx - half - first,
        right = cx + half - first
      for (let i = Math.max(0, Math.floor(left)); i < Math.min(n, right); i++) {
        const dest = 4 * i + 3
        row[dest] = Math.min(
          a,
          Number(row[dest]) + Math.round((a * overlap(i, i + 1, left, right)) / 4),
        )
      }
    }
  })
}

/** Stroke with round caps. Integer endpoints refer to pixel centers. */
export function line(from: Point, to: Point, color: string, thickness = 1): CompositeLayer {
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
export function polygon(points: readonly Point[], color: string): CompositeLayer {
  if (!Array.isArray(points) || points.length < 3 || points.length > 4096)
    throw invalidInput('Expected 3 to 4096 vertices')
  const xs = points.map((p: Point) => coordinate(p.x)),
    ys = points.map((p: Point) => coordinate(p.y))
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
              if (!y) for (let k = sy - r; k < sy + r; k++) update(k, 1)
              update(sy + r, 1)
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
              update(sy - r, -1)
            },
          }
        },
      }
    },
  }
}
