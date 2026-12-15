import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import { finite, type WcsCards } from './wcs-header.ts'

export class WcsConvergenceError extends ImageError {
  constructor(message: string) {
    super('INVALID_INPUT', message)
  }
}

interface Term {
  readonly x: number
  readonly y: number
  readonly r: number
  readonly coefficient: number
}

type Polynomial = readonly Term[]
interface Pair {
  readonly x: Polynomial
  readonly y: Polynomial
}

const sipPolynomial = (cards: WcsCards, prefix: string): Polynomial => {
  const { number, values } = cards
  const inverse = prefix.length === 2
  const order = number(`${prefix}_ORDER`)
  if (!Number.isInteger(order) || order < (inverse ? 1 : 2) || order > 9)
    throw invalidInput(`Invalid SIP ${prefix}_ORDER`)
  const terms: Term[] = []
  for (const key of values.keys()) {
    if (!key.startsWith(`${prefix}_`)) continue
    const match = /^[AB]P?_(\d+)_(\d+)$/u.exec(key)
    if (!match) continue
    const x = Number(match[1])
    const y = Number(match[2])
    const coefficient = number(key)
    if (
      key !== `${prefix}_${x}_${y}` ||
      x + y > order ||
      (!inverse && x + y < 2 && coefficient !== 0)
    )
      throw invalidInput(`Invalid SIP term ${key}`)
    if (coefficient !== 0) terms.push({ x, y, r: 0, coefficient })
  }
  // FITS card order does not affect the polynomial. Use the same order for
  // evaluation and for comparing resolved reprojection grids.
  return terms.sort((a, b) => a.x - b.x || a.y - b.y)
}

export const readSip = (cards: WcsCards) => {
  const main = { x: sipPolynomial(cards, 'A'), y: sipPolynomial(cards, 'B') }
  if (!Array.from(cards.values.keys()).some((key) => /^[AB]P_/u.test(key))) return { main }
  return { main, initial: { x: sipPolynomial(cards, 'AP'), y: sipPolynomial(cards, 'BP') } }
}

// Registered TPV convention. Each row begins with powers of its own coordinate.
// Odd degrees finish with the corresponding radial power. Store corrections to
// identity so both conventions can use the same inverse solver.
const tpvPolynomial = (cards: WcsCards, axis: number): Polynomial => {
  const terms: Term[] = []
  let index = 0
  const add = (x: number, y: number, r: number) => {
    const identity = index === 1 ? 1 : 0
    const coefficient = cards.number(`PV${axis}_${index}`, identity) - identity
    if (coefficient !== 0) terms.push({ x, y, r, coefficient })
    index++
  }
  for (let degree = 0; degree <= 7; degree++) {
    for (let i = 0; i <= degree; i++)
      add(axis === 1 ? degree - i : i, axis === 1 ? i : degree - i, 0)
    if (degree % 2 === 1) add(0, 0, degree)
  }
  return terms
}

export const readTpv = (cards: WcsCards) => {
  for (const key of cards.values.keys()) {
    if (/^PV[12]_/u.test(key) && !/^PV[12]_(?:[0-9]|[1-3]\d)$/u.test(key))
      throw unsupportedOperation(`Invalid TPV term ${key}`)
  }
  return { main: { x: tpvPolynomial(cards, 1), y: tpvPolynomial(cards, 2) } }
}

const evaluate = (terms: Polynomial, x: number, y: number, derive = false) => {
  let value = 0
  let dx = 0
  let dy = 0
  for (const term of terms) {
    const c = term.coefficient
    if (term.r) {
      const radius = Math.hypot(x, y)
      value += c * radius ** term.r
      if (derive && radius !== 0) {
        const factor = c * term.r * radius ** (term.r - 2)
        dx += factor * x
        dy += factor * y
      }
    } else {
      const px = x ** term.x
      const py = y ** term.y
      value += c * px * py
      if (derive) {
        if (term.x) dx += c * term.x * x ** (term.x - 1) * py
        if (term.y) dy += c * term.y * y ** (term.y - 1) * px
      }
    }
  }
  return { value, dx, dy }
}

interface Distortion {
  readonly main: Pair
  readonly initial?: Pair
}

export const distort = ({ main }: Distortion, x: number, y: number) => ({
  x: finite(x + evaluate(main.x, x, y).value, 'distorted x'),
  y: finite(y + evaluate(main.y, x, y).value, 'distorted y'),
})

// Damped Newton iteration with an analytic Jacobian. Optional AP/BP terms
// are only estimates. Always verify against the forward polynomials.
export const undistort = (
  { main, initial }: Distortion,
  u: number,
  v: number,
  tolerance: number,
) => {
  let x = u
  let y = v
  const residual = (a: number, b: number) =>
    Math.max(
      Math.abs(a - u + evaluate(main.x, a, b).value),
      Math.abs(b - v + evaluate(main.y, a, b).value),
    )
  if (initial) {
    const a = u + evaluate(initial.x, u, v).value
    const b = v + evaluate(initial.y, u, v).value
    if (residual(a, b) < residual(u, v)) {
      x = a
      y = b
    }
  }
  for (let iteration = 0; iteration < 30; iteration++) {
    const first = evaluate(main.x, x, y, true)
    const second = evaluate(main.y, x, y, true)
    const fx = x - u + first.value
    const fy = y - v + second.value
    const error = Math.max(Math.abs(fx), Math.abs(fy))
    const a = first.dx + 1
    const b = first.dy
    const c = second.dx
    const d = second.dy + 1
    const det = a * d - b * c
    if (
      !Number.isFinite(det) ||
      Math.abs(det) <=
        Number.EPSILON * Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) ** 2
    )
      break
    const dx = (fx * d - fy * b) / det
    const dy = (fy * a - fx * c) / det
    if (error <= tolerance && Math.max(Math.abs(dx), Math.abs(dy)) <= tolerance) return { x, y }
    let step = 1
    while (step >= 1 / 256 && !(residual(x - step * dx, y - step * dy) < error)) step *= 0.5
    if (step < 1 / 256) break
    x -= step * dx
    y -= step * dy
  }
  throw new WcsConvergenceError('FITS WCS distortion inverse did not converge')
}
