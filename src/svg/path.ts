import { invalidInput, limitExceeded } from '../errors.ts'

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

// The norm of the second derivative of an ellipse is at most the larger
// radius. This bounds each chord's error to 1/8 pixel after transformation.
export function arcSegments(rx: number, ry: number, span: number, scale: number) {
  const count = Math.ceil(Math.abs(span) * Math.sqrt(Math.max(rx, ry) * scale))
  if (!Number.isFinite(count)) throw invalidInput('SVG arc coordinate overflow')
  return Math.max(1, count)
}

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

  const arc = (
    rx: number,
    ry: number,
    rotation: number,
    large: boolean,
    sweep: boolean,
    end: PathPoint,
  ) => {
    const start = current
    if (start.x === end.x && start.y === end.y) return
    if (!rx || !ry) return emit(end)
    // Rotate the half chord into the ellipse's frame and normalize to a unit
    // circle. If the endpoints are too far apart, SVG expands both radii.
    const angle = ((rotation % 360) * Math.PI) / 180
    const c = Math.cos(angle),
      s = Math.sin(angle)
    const dx = (start.x - end.x) / 2,
      dy = (start.y - end.y) / 2
    const x = (c * dx + s * dy) / rx,
      y = (c * dy - s * dx) / ry
    const length = Math.hypot(x, y)
    if (!length || !Number.isFinite(length)) throw invalidInput('Invalid SVG arc geometry')
    if (length > 1) {
      rx *= length
      ry *= length
    }
    const half = Math.asin(Math.min(1, length))
    const span = (sweep ? 2 : -2) * (large ? Math.PI - half : half)
    const segments = arcSegments(rx, ry, span, scale)
    if (segments > budget.remaining) throw limitExceeded('SVG path vertex limit exceeded')
    // The tangent at the midpoint is parallel to the chord. Use it to
    // compute the start angle without constructing a distant ellipse center.
    const first = Math.atan2(y, x) + (sweep ? Math.PI / 2 : -Math.PI / 2) - span / 2
    for (let i = 1; i < segments; i++) {
      const mid = (span * i) / (2 * segments)
      const distance = 2 * Math.sin(mid)
      const u = -rx * distance * Math.sin(first + mid)
      const v = ry * distance * Math.cos(first + mid)
      emit({ x: start.x + c * u - s * v, y: start.y + s * u + c * v })
    }
    emit(end)
  }

  let cursor = 0
  const space = () => {
    while (whitespace.test(d.charAt(cursor))) cursor++
  }
  const separator = (first = false) => {
    space()
    if (!first && d[cursor] === ',') {
      cursor++
      space()
    }
  }
  // The two single-digit arc flags can be packed against each other and x.
  const flag = (): boolean => {
    separator()
    const value = d[cursor++]
    if (value !== '0' && value !== '1') throw invalidInput('Expected a 0 or 1 SVG arc flag')
    return value === '1'
  }
  // A sign or second decimal point can start the next number without a separator.
  const numeric = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y
  const read = (origin: number, first = false): number => {
    separator(first)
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
  let cubic: PathPoint | undefined
  let quadratic: PathPoint | undefined
  while (true) {
    space()
    if (cursor === d.length) return contours
    const explicit = letter.test(d.charAt(cursor))
    if (explicit) command = d.charAt(cursor++)
    const kind = command.toUpperCase()
    if (!contours.length && kind !== 'M') throw invalidInput('SVG path must start with a moveto')
    const previous: PathPoint | undefined =
      kind === 'S' ? cubic : kind === 'T' ? quadratic : undefined
    cubic = undefined
    quadratic = undefined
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
    if (!kind || !'MLHVQCSTA'.includes(kind)) throw invalidInput('Invalid SVG path command')
    const relative = command !== kind
    if (kind === 'M') {
      contour = []
      command = relative ? 'l' : 'L'
    } else if (!contour.length) emit(current)
    const x = relative ? current.x : 0
    const y = relative ? current.y : 0
    if (kind === 'H') emit({ x: read(x, explicit), y: current.y })
    else if (kind === 'V') emit({ x: current.x, y: read(y, explicit) })
    else if (kind === 'A') {
      const rx = Math.abs(read(0, explicit)),
        ry = Math.abs(read(0))
      arc(rx, ry, read(0), flag(), flag(), { x: read(x), y: read(y) })
    } else {
      const point = { x: read(x, explicit), y: read(y) }
      if (kind === 'S' || kind === 'T') {
        const reflected: PathPoint = previous
          ? { x: 2 * current.x - previous.x, y: 2 * current.y - previous.y }
          : current
        if (kind === 'S') {
          cubic = point
          curve(reflected, point, { x: read(x), y: read(y) })
        } else {
          quadratic = reflected
          curve(reflected, undefined, point)
        }
      } else if (kind === 'C' || kind === 'Q') {
        if (kind === 'C') cubic = { x: read(x), y: read(y) }
        else quadratic = point
        curve(point, cubic, { x: read(x), y: read(y) })
      } else emit(point)
    }
  }
}
