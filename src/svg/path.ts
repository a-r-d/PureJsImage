import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'

export interface PathPoint {
  readonly x: number
  readonly y: number
}

/** Shared across all elements. Each vertex pays for one edge, including the implicit closure. */
export interface PathBudget {
  remaining: number
  readonly closed?: Set<number>
}

const curvature = (a: PathPoint, b: PathPoint, c: PathPoint) =>
  Math.hypot(c.x - b.x - (b.x - a.x), c.y - b.y - (b.y - a.y))

const whitespace = /[ \t\r\n]/
const letter = /[a-z]/i

/** Parse fill contours in user coordinates. The rasterizer closes each contour. */
export function parsePath(d: string, budget: PathBudget, scale = 1): PathPoint[][] {
  if (typeof d !== 'string' || !Number.isFinite(scale) || scale <= 0)
    throw invalidInput('Invalid SVG path or scale')
  if (!Number.isSafeInteger(budget.remaining) || budget.remaining < 0)
    throw invalidInput('Invalid SVG path budget')
  const contours: PathPoint[][] = []
  let contour: PathPoint[] = []
  let current: PathPoint = { x: 0, y: 0 }
  const emit = (point: PathPoint) => {
    if (!budget.remaining) throw limitExceeded('SVG path vertex limit exceeded')
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
      throw invalidInput('SVG path coordinate overflow')
    budget.remaining--
    if (!contour.length) contours.push(contour)
    contour.push(point)
    current = point
  }

  const curve = (a: PathPoint, b: PathPoint | undefined, end: PathPoint) => {
    const start = current
    // A chord over an interval of length h has error <= max |B''| h² / 8.
    // For a quadratic B'' is constant. For a cubic its norm peaks at an end.
    const acceleration = b
      ? 6 * Math.max(curvature(start, a, b), curvature(a, b, end))
      : 2 * curvature(start, a, end)
    const segments = Math.max(1, Math.ceil(Math.sqrt(acceleration * scale)))
    if (!Number.isFinite(segments)) throw invalidInput('SVG curve coordinate overflow')
    if (segments > budget.remaining) throw limitExceeded('SVG path vertex limit exceeded')
    for (let i = 1; i < segments; i++) {
      const t = i / segments
      const s = 1 - t
      if (b) {
        const w0 = s * s * s
        const w1 = 3 * s * s * t
        const w2 = 3 * s * t * t
        const w3 = t * t * t
        emit({
          x: w0 * start.x + w1 * a.x + w2 * b.x + w3 * end.x,
          y: w0 * start.y + w1 * a.y + w2 * b.y + w3 * end.y,
        })
      } else {
        emit({
          x: s * s * start.x + 2 * s * t * a.x + t * t * end.x,
          y: s * s * start.y + 2 * s * t * a.y + t * t * end.y,
        })
      }
    }
    emit(end)
  }

  let cursor = 0
  const space = () => {
    while (whitespace.test(d.charAt(cursor))) cursor++
  }
  // A sign or second decimal point can start the next number without a separator.
  const numeric = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y
  const read = (origin: number, first = false): number => {
    space()
    if (!first && d[cursor] === ',') {
      cursor++
      space()
    }
    numeric.lastIndex = cursor
    const token = numeric.exec(d)
    if (!token) throw invalidInput('Expected an SVG path coordinate')
    cursor = numeric.lastIndex
    const coordinate = origin + Number(token[0])
    if (!Number.isFinite(coordinate) || !Number.isFinite(coordinate * scale))
      throw invalidInput('SVG path coordinate overflow')
    return coordinate
  }

  let command = ''
  while (true) {
    space()
    if (cursor === d.length) return contours
    const explicit = letter.test(d.charAt(cursor))
    if (explicit) command = d.charAt(cursor++)
    const kind = command.toUpperCase()
    if (!contours.length && kind !== 'M') throw invalidInput('SVG path must start with a moveto')
    if (kind === 'Z') {
      // After a close, a drawing command begins a fresh contour at the start.
      if (contour[0]) {
        budget.closed?.add(contours.length - 1)
        current = contour[0]
        contour = []
      }
      command = ''
      continue
    }
    if (kind === 'A' || kind === 'S' || kind === 'T')
      throw unsupportedOperation(`Unsupported SVG path command ${command}`)
    if (!kind || !'MLHVQC'.includes(kind)) throw invalidInput('Invalid SVG path command')
    const relative = command !== kind
    if (kind === 'M') {
      contour = []
      command = relative ? 'l' : 'L'
    } else if (!contour.length) emit(current)
    const x = relative ? current.x : 0
    const y = relative ? current.y : 0
    if (kind === 'H') emit({ x: read(x, explicit), y: current.y })
    else if (kind === 'V') emit({ x: current.x, y: read(y, explicit) })
    else {
      const point = { x: read(x, explicit), y: read(y) }
      if (kind === 'C' || kind === 'Q') {
        const second = kind === 'C' ? { x: read(x), y: read(y) } : undefined
        curve(point, second, { x: read(x), y: read(y) })
      } else emit(point)
    }
  }
}
