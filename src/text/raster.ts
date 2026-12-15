import { limitExceeded } from '../errors.ts'
import type { Outline, WorkBudget } from './outlines.ts'

export interface RasterShape {
  readonly outline: Outline
  readonly evenOdd: boolean
}

interface Edge {
  readonly top: number
  readonly bottom: number
  readonly x: number
  readonly slope: number
  readonly winding: number
  readonly shape: { evenOdd: boolean; winding: number }
}

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

function appendEdges(
  edges: Edge[],
  { outline, evenOdd }: RasterShape,
  scale: number,
  clip: Rect,
  budget: WorkBudget,
): void {
  const shape = { evenOdd, winding: 0 }
  const line = (ax: number, ay: number, bx: number, by: number) => {
    budget.spend(1)
    // Coordinates are relative to the clipped mask, with y increasing down the image.
    if (ay === by || Math.max(ay, by) <= 0 || Math.min(ay, by) >= clip.height) return
    if (edges.length >= 65536) throw limitExceeded('Too many flattened glyph edges')
    edges.push({
      top: Math.min(ay, by),
      bottom: Math.max(ay, by),
      x: ay < by ? ax : bx,
      slope: (bx - ax) / (by - ay),
      winding: ay < by ? 1 : -1,
      shape,
    })
  }
  const curve = (
    x: number,
    y: number,
    cx: number,
    cy: number,
    ex: number,
    ey: number,
    depth: number,
  ) => {
    // At t=1/2 the quadratic deviates farthest from its linear interpolation.
    const dx = (2 * cx - x - ex) / 4,
      dy = (2 * cy - y - ey) / 4
    if (dx * dx + dy * dy <= 1 / 256) {
      line(x, y, ex, ey)
      return
    }
    if (depth >= 20) throw limitExceeded('Glyph curve subdivision limit exceeded')
    const lx = (x + cx) / 2,
      ly = (y + cy) / 2
    const rx = (cx + ex) / 2,
      ry = (cy + ey) / 2
    const mx = (lx + rx) / 2,
      my = (ly + ry) / 2
    curve(x, y, lx, ly, mx, my, depth + 1)
    curve(mx, my, rx, ry, ex, ey, depth + 1)
  }
  const cubic = (
    x: number,
    y: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    ex: number,
    ey: number,
    depth: number,
  ) => {
    // Subtract the chord represented as a cubic. The difference stays in
    // the convex hull of these two control deviations and the zero endpoints.
    const dx1 = ax - (2 * x + ex) / 3,
      dy1 = ay - (2 * y + ey) / 3
    const dx2 = bx - (x + 2 * ex) / 3,
      dy2 = by - (y + 2 * ey) / 3
    if (Math.max(dx1 * dx1 + dy1 * dy1, dx2 * dx2 + dy2 * dy2) <= 1 / 256) {
      line(x, y, ex, ey)
      return
    }
    if (depth >= 20) throw limitExceeded('Glyph curve subdivision limit exceeded')
    const lx = (x + ax) / 2,
      ly = (y + ay) / 2,
      cx = (ax + bx) / 2,
      cy = (ay + by) / 2
    const rx = (bx + ex) / 2,
      ry = (by + ey) / 2
    const lcx = (lx + cx) / 2,
      lcy = (ly + cy) / 2,
      rcx = (cx + rx) / 2,
      rcy = (cy + ry) / 2
    const mx = (lcx + rcx) / 2,
      my = (lcy + rcy) / 2
    cubic(x, y, lx, ly, lcx, lcy, mx, my, depth + 1)
    cubic(mx, my, rcx, rcy, rx, ry, ex, ey, depth + 1)
  }
  const xAt = (i: number) => (outline.x[i] ?? 0) * scale - clip.left
  const yAt = (i: number) => -(outline.y[i] ?? 0) * scale - clip.top
  const on = (i: number) => ((outline.flags[i] ?? 0) & 1) !== 0
  for (let first = 0; first < outline.length; ) {
    let last = first
    while (last + 1 < outline.length && !((outline.flags[last] ?? 0) & 2)) last++
    let startX = xAt(first),
      startY = yAt(first)
    let i = first
    let end = last
    if (on(first)) i++
    else if (on(last)) {
      startX = xAt(last)
      startY = yAt(last)
      end--
    } else {
      startX = (startX + xAt(last)) / 2
      startY = (startY + yAt(last)) / 2
    }
    let x = startX,
      y = startY
    while (i <= end) {
      const px = xAt(i),
        py = yAt(i)
      if (on(i++)) {
        line(x, y, px, py)
        x = px
        y = py
      } else if ((outline.flags[i - 1] ?? 0) & 4) {
        const ex = xAt(i + 1),
          ey = yAt(i + 1)
        cubic(x, y, px, py, xAt(i), yAt(i), ex, ey, 0)
        i += 2
        x = ex
        y = ey
      } else {
        let ex = i <= end ? xAt(i) : startX
        let ey = i <= end ? yAt(i) : startY
        if (i <= end && !on(i)) {
          ex = (ex + px) / 2
          ey = (ey + py) / 2
        } else i++
        curve(x, y, px, py, ex, ey, 0)
        x = ex
        y = ey
      }
    }
    line(x, y, startX, startY)
    first = last + 1
  }
}

const xAt = (e: Edge, y: number) => e.x + (y - e.top) * e.slope

// Average of clamp(x,0,1) as x varies linearly between a and b.
// Its integral is quadratic on [0,1] and linear beyond 1.
function covered(a: number, b: number): number {
  const lo = Math.min(a, b),
    hi = Math.max(a, b)
  if (lo >= 1) return 1
  if (hi <= 0) return 0
  if (lo >= 0 && hi <= 1) return (lo + hi) / 2
  const p = Math.max(0, lo),
    q = Math.min(1, hi)
  return ((q * q - p * p) / 2 + Math.max(0, hi - 1)) / (hi - lo)
}

function addSpan(
  row: Float64Array,
  l: Edge,
  r: Edge,
  top: number,
  bottom: number,
  budget: WorkBudget,
): void {
  const la = xAt(l, top),
    lb = xAt(l, bottom),
    ra = xAt(r, top),
    rb = xAt(r, bottom)
  const first = Math.max(0, Math.floor(Math.min(la, lb)))
  const end = Math.min(row.length, Math.ceil(Math.max(ra, rb)))
  if (end <= first) return
  budget.spend(end - first)
  for (let x = first; x < end; x++) {
    row[x] = (row[x] ?? 0) + (bottom - top) * (covered(ra - x, rb - x) - covered(la - x, lb - x))
  }
}

/** Union of filled outlines. Split at vertices and crossings so each filled
 * span is a trapezoid throughout the vertical interval. */
export function rasterize(
  shapes: readonly RasterShape[],
  scale: number,
  clip: Rect,
  budget: WorkBudget,
): Uint8Array {
  const area = clip.width * clip.height
  budget.spend(area)
  const pixels = new Uint8Array(area)
  const edges: Edge[] = []
  for (const shape of shapes) appendEdges(edges, shape, scale, clip, budget)
  edges.sort((a, b) => a.top - b.top)
  const row = new Float64Array(clip.width)
  const active: Edge[] = []
  const ends: number[] = []
  const band: Edge[] = []
  let next = 0
  for (let y = 0; y < clip.height; y++) {
    row.fill(0)
    let n = 0
    for (const edge of active) if (edge.bottom > y) active[n++] = edge
    active.length = n
    while (next < edges.length) {
      const edge = edges[next]
      if (!edge || edge.top >= y + 1) break
      active.push(edge)
      next++
    }
    ends.length = 0
    ends.push(y, y + 1)
    // Keep preparation bounded before entering a quadratic intersection search.
    budget.spend(active.length * active.length)
    for (let i = 0; i < active.length; i++) {
      const a = active[i]
      if (!a) continue
      if (a.top > y) ends.push(a.top)
      if (a.bottom < y + 1) ends.push(a.bottom)
      for (let j = 0; j < i; j++) {
        const b = active[j]
        if (!b || a.slope === b.slope) continue
        const top = Math.max(y, a.top, b.top),
          bottom = Math.min(y + 1, a.bottom, b.bottom)
        if (top >= bottom) continue
        const cross = top + (xAt(b, top) - xAt(a, top)) / (a.slope - b.slope)
        if (cross > top && cross < bottom) {
          if (ends.length >= 65536) throw limitExceeded('Too many glyph intersections')
          ends.push(cross)
        }
      }
    }
    ends.sort((a, b) => a - b)
    budget.spend(ends.length * (1 + active.length))
    for (let i = 1; i < ends.length; i++) {
      const top = ends[i - 1] ?? 0,
        bottom = ends[i] ?? 0
      if (bottom <= top) continue
      const mid = (top + bottom) / 2
      band.length = 0
      for (const edge of active) if (edge.top <= mid && edge.bottom > mid) band.push(edge)
      band.sort((a, b) => xAt(a, mid) - xAt(b, mid))
      // Each closed outline returns to zero winding at the end of the band.
      // Integrate only the spans inside at least one shape, before rounding.
      let inside = 0
      let left: Edge | undefined
      for (const edge of band) {
        const shape = edge.shape
        if (!inside) left = edge
        if (!shape.winding) inside++
        shape.winding = shape.evenOdd ? shape.winding ^ 1 : shape.winding + edge.winding
        if (!shape.winding) inside--
        if (!inside && left) addSpan(row, left, edge, top, bottom, budget)
      }
    }
    for (let x = 0; x < clip.width; x++) {
      pixels[y * clip.width + x] = Math.round(255 * Math.max(0, Math.min(1, row[x] ?? 0)))
    }
  }
  return pixels
}
