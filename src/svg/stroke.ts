import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { WorkBudget } from '../text/outlines.ts'
import { length, scalar } from './geometry.ts'
import type { PathPoint } from './path.ts'

export interface StrokeStyle {
  readonly cap: 'butt' | 'round' | 'square'
  readonly join: 'miter' | 'round' | 'bevel'
  readonly miterLimit: number
  readonly dash: Float64Array
  readonly offset: number
}

const solid = new Float64Array(0)
const defaults: StrokeStyle = { cap: 'butt', join: 'miter', miterLimit: 4, dash: solid, offset: 0 }

export function readStrokeStyle(
  attrs: ReadonlyMap<string, string>,
  parent = defaults,
): StrokeStyle {
  const cap = attrs.get('stroke-linecap') ?? parent.cap
  const join = attrs.get('stroke-linejoin') ?? parent.join
  if (cap !== 'round' && cap !== 'square' && cap !== 'butt')
    throw unsupportedOperation('Unsupported SVG stroke line cap')
  if (join !== 'round' && join !== 'bevel' && join !== 'miter')
    throw unsupportedOperation('Unsupported SVG stroke line join')
  const limit = attrs.get('stroke-miterlimit')
  const miterLimit = limit === undefined ? parent.miterLimit : scalar(limit)
  if (miterLimit < 1) throw invalidInput('SVG stroke miter limit must be at least one')
  const offset = length(attrs.get('stroke-dashoffset'), parent.offset)
  const pattern = attrs.get('stroke-dasharray')
  let dash = parent.dash
  if (pattern === 'none') dash = solid
  else if (pattern !== undefined) {
    const parts = pattern.trim().split(/\s*,\s*|\s+/, 65)
    if (parts.length > 64) throw limitExceeded('Too many SVG dash lengths')
    dash = new Float64Array(parts.length % 2 ? parts.length * 2 : parts.length)
    let nonzero = false
    for (let i = 0; i < parts.length; i++) {
      const value = length(parts[i])
      if (value < 0) throw invalidInput('Negative SVG dash length')
      if (value) nonzero = true
      dash[i] = value
    }
    if (!nonzero) dash = solid
    else if (parts.length % 2) dash.copyWithin(parts.length, 0, parts.length)
  }
  return { cap, join, miterLimit, dash, offset }
}

// Each subpath begins at the same offset in the scaled dash cycle.
function dashStart(style: StrokeStyle, scale: number) {
  const dash = style.dash
  if (!dash.length) return { startIndex: 0, initial: 0 }
  let period = 0
  for (const step of dash) period += step
  let phase = style.offset % period
  if (!Number.isFinite(period * scale) || period * scale <= 0)
    throw invalidInput('Invalid scaled SVG dash pattern')
  if (phase < 0) phase += period
  for (let i = 0; i < dash.length; i++) {
    const value = Number(dash[i])
    if (!phase || phase < value) return { startIndex: i, initial: (value - phase) * scale }
    phase -= value
  }
  // Adding a tiny negative offset to a large period can round to a full cycle.
  return { startIndex: 0, initial: Number(dash[0]) * scale }
}

// Expand into consistently wound segments, join wedges and caps. The nonzero fill
// rule covers overlaps just once, even for translucent strokes and crossings.
export function strokeContours(
  paths: PathPoint[][],
  width: number,
  closed?: ReadonlySet<number>,
  style = defaults,
  scale = 1,
  budget?: WorkBudget,
) {
  if (!Number.isFinite(width) || width <= 0 || width > 1e7)
    throw invalidInput('Invalid stroke width')
  const r = width / 2
  const result: PathPoint[][] = []
  let vertices = 0
  function push(points: PathPoint[]) {
    vertices += points.length
    if (vertices > 65536) throw limitExceeded('Stroke vertex limit exceeded')
    result.push(points)
  }

  // Sweep the outer wedge in positive winding order. A full disk would protrude
  // beyond the butt caps of short adjacent segments.
  function arc(center: PathPoint, from: PathPoint, to: PathPoint, angle: number) {
    const count = Math.max(2, Math.ceil(angle * Math.sqrt(4 * r)))
    if (vertices + count + 2 > 65536) throw limitExceeded('Stroke vertex limit exceeded')
    const start = Math.atan2(from.y - center.y, from.x - center.x)
    const points = [center, from]
    for (let i = 1; i < count; i++) {
      const a = start + (angle * i) / count
      points.push({ x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) })
    }
    points.push(to)
    push(points)
  }

  function cap(a: PathPoint, nx: number, ny: number) {
    if (style.cap === 'butt') return
    const p = { x: a.x + nx * r, y: a.y + ny * r }
    const q = { x: a.x - nx * r, y: a.y - ny * r }
    if (style.cap === 'round') arc(a, p, q, Math.PI)
    else push([p, { x: p.x - ny * r, y: p.y + nx * r }, { x: q.x - ny * r, y: q.y + nx * r }, q])
  }

  function join(a: PathPoint, prevX: number, prevY: number, nx: number, ny: number) {
    const turn = prevX * ny - prevY * nx
    const dot = prevX * nx + prevY * ny
    if (Math.abs(turn) < 1e-12) {
      if (dot < 0 && style.join === 'round')
        arc(
          a,
          { x: a.x - prevX * r, y: a.y - prevY * r },
          { x: a.x + prevX * r, y: a.y + prevY * r },
          Math.PI,
        )
      return
    }
    const side = turn > 0 ? -r : r
    const p = { x: a.x + side * prevX, y: a.y + side * prevY }
    const q = { x: a.x + side * nx, y: a.y + side * ny }
    const from = turn > 0 ? p : q
    const to = turn > 0 ? q : p
    if (style.join === 'round') {
      arc(a, from, to, Math.atan2(Math.abs(turn), dot))
      return
    }
    const d = 1 + dot
    // The squared miter length in units of the stroke radius is 2 / d.
    if (style.join === 'miter' && d > 0 && 2 / d <= style.miterLimit * style.miterLimit)
      push([
        a,
        from,
        { x: a.x + (side * (prevX + nx)) / d, y: a.y + (side * (prevY + ny)) / d },
        to,
      ])
    else push([a, from, to])
  }

  const { dash } = style
  const { startIndex, initial } = dashStart(style, scale)

  // Dash progress and stroke geometry are bounded separately. Tiny dashes
  // and repeated zero-length gaps must also stop on invisible strokes.
  let steps = 0
  for (let k = 0; k < paths.length; k++) {
    const points = paths[k]
    const origin = points?.[0]
    // A moveto alone has no stroke, but a following close creates a zero-length segment.
    if (!points || !origin || (points.length === 1 && !closed?.has(k))) continue
    const loop = !closed || closed.has(k)
    let index = startIndex,
      remaining = initial
    let firstX = 0,
      firstY = 0,
      prevX = 0,
      prevY = 0
    let first = true,
      deferred = false,
      connected = false
    for (let i = 0; i < (loop ? points.length : points.length - 1); i++) {
      const a = points[i],
        b = points[(i + 1) % points.length]
      if (!a || !b) continue
      const dx = b.x - a.x,
        dy = b.y - a.y
      const len = Math.hypot(dx, dy)
      if (!Number.isFinite(len)) throw invalidInput('Invalid SVG stroke coordinates')
      if (!len) continue
      const nx = -dy / len,
        ny = dx / len
      let distance = 0,
        p = a
      while (distance < len) {
        if (++steps > 65536) throw limitExceeded('SVG stroke segment limit exceeded')
        budget?.spend(1)
        const step = dash.length ? Math.min(remaining, len - distance) : len
        const end = step === len - distance ? len : distance + step
        const q = end === len ? b : { x: a.x + dx * (end / len), y: a.y + dy * (end / len) }
        if (index % 2 === 0) {
          if (!step) {
            cap(p, nx, ny)
            cap(p, -nx, -ny)
          } else {
            if (connected) join(p, prevX, prevY, nx, ny)
            else if (first && loop) {
              // Wait for the final segment before choosing a join or a start cap.
              deferred = true
              firstX = nx
              firstY = ny
            } else cap(p, nx, ny)
            push([
              { x: p.x + r * nx, y: p.y + r * ny },
              { x: p.x - r * nx, y: p.y - r * ny },
              { x: q.x - r * nx, y: q.y - r * ny },
              { x: q.x + r * nx, y: q.y + r * ny },
            ])
            connected = true
          }
        } else if (step && connected) {
          cap(p, -prevX, -prevY)
          connected = false
        }
        if (step) {
          first = false
          prevX = nx
          prevY = ny
        }
        p = q
        distance = end
        if (dash.length) {
          remaining -= step
          if (!remaining) {
            index = (index + 1) % dash.length
            remaining = Number(dash[index]) * scale
          }
        }
      }
    }
    const last = loop ? origin : points.at(-1)
    if (!last) continue
    if (deferred && connected) join(origin, prevX, prevY, firstX, firstY)
    else {
      if (deferred) cap(origin, firstX, firstY)
      if (connected) cap(last, -prevX, -prevY)
      else if (index % 2 === 0) {
        // Zero-length paths and dots at the exact end of a dash period.
        cap(last, prevX, first ? 1 : prevY)
        cap(last, -prevX, first ? -1 : -prevY)
      }
    }
  }
  return result
}
