import { invalidInput, limitExceeded } from '../errors.ts'
import type { PathPoint } from './path.ts'

// Expand into consistently wound segments and join wedges. The nonzero fill rule
// covers overlaps just once, even for translucent strokes and crossings.
export function strokeContours(paths: PathPoint[][], width: number, closed?: ReadonlySet<number>) {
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
  for (let k = 0; k < paths.length; k++) {
    const points = paths[k]
    const first = points?.[0]
    if (!points || !first) continue
    const loop = !closed || closed.has(k)
    let count = points.length
    // Seed the first join with the last nonzero edge, even after an explicit line back to start.
    if (loop) {
      while (count > 1 && points[count - 1]?.x === first.x && points[count - 1]?.y === first.y)
        count--
    }
    let prevX = 0,
      prevY = 0,
      hasPrev = false
    for (let i = loop ? -1 : 0; i < (loop ? count : count - 1); i++) {
      const a = points[i < 0 ? count - 1 : i],
        b = points[(i + 1) % count]
      if (!a || !b) continue
      const dx = b.x - a.x,
        dy = b.y - a.y,
        len = Math.hypot(dx, dy)
      if (!len) continue
      const nx = -dy / len,
        ny = dx / len
      if (i >= 0) {
        push([
          { x: a.x + r * nx, y: a.y + r * ny },
          { x: a.x - r * nx, y: a.y - r * ny },
          { x: b.x - r * nx, y: b.y - r * ny },
          { x: b.x + r * nx, y: b.y + r * ny },
        ])
        const turn = prevX * ny - prevY * nx
        if (hasPrev && Math.abs(turn) > 1e-12) {
          const side = turn > 0 ? -r : r
          const p = { x: a.x + side * prevX, y: a.y + side * prevY },
            q = { x: a.x + side * nx, y: a.y + side * ny }
          const join = turn > 0 ? [a, p] : [a, q]
          const d = 1 + prevX * nx + prevY * ny
          // Default miter limit of four, bevel sharper corners.
          if (d >= 1 / 8)
            join.push({ x: a.x + (side * (prevX + nx)) / d, y: a.y + (side * (prevY + ny)) / d })
          join.push(turn > 0 ? q : p)
          push(join)
        }
      }
      prevX = nx
      prevY = ny
      hasPrev = true
    }
  }
  return result
}
