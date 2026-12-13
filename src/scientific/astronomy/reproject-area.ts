import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { AstroFrame, AstroRegion } from './frame.ts'
import type { CelestialWcs } from './wcs.ts'

type TangentPlane = NonNullable<CelestialWcs['tangentPlane']>

/** A reusable scratch area per reprojected layer. The intersection of two
 * convex quadrilaterals has at most eight vertices. */
export class SkyOverlap {
  readonly #plane: TangentPlane
  readonly #jacobian: number
  readonly #corners = new Float64Array(8)
  readonly #square = new Float64Array(8)
  readonly #a = new Float64Array(16)
  readonly #b = new Float64Array(16)
  readonly #vectors = new Float64Array(24)
  readonly #flux: boolean
  value = 0
  footprint = 0

  constructor(source: CelestialWcs, target: CelestialWcs, flux: boolean) {
    if (
      source.projection !== 'TAN' ||
      target.projection !== 'TAN' ||
      source.distortion !== 'none' ||
      target.distortion !== 'none' ||
      !source.tangentPlane ||
      !target.tangentPlane
    ) {
      throw unsupportedOperation('Area reprojection requires two undistorted TAN grids')
    }
    this.#flux = flux
    this.#plane = source.tangentPlane
    const { xx, xy, yx, yy } = this.#plane
    this.#jacobian = Math.abs(xx * yy - xy * yx) * (Math.PI / 180) ** 2
  }

  // A TAN pixel edge is a great-circle arc. In the source tangent plane it
  // is a straight segment. Clip there, then measure the solid angle on the
  // sphere, never an area in the distorted plane. See Jacob et al. §3.
  sample(
    frame: AstroFrame,
    window: AstroRegion,
    coords: Float64Array,
    first: number,
    stride: number,
    signal?: AbortSignal,
  ): void {
    this.footprint = 0
    const polygon = this.#corners
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < 4; i++) {
      const offset = first + (i >= 2 ? stride : 0) + (i === 1 || i === 2 ? 2 : 0)
      const x = coords[offset] ?? NaN
      const y = coords[offset + 1] ?? NaN
      polygon[i * 2] = x
      polygon[i * 2 + 1] = y
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
    const left = Math.max(window.x, Math.floor(minX + 0.5))
    const top = Math.max(window.y, Math.floor(minY + 0.5))
    const right = Math.min(window.x + window.width, Math.ceil(maxX + 0.5))
    const bottom = Math.min(window.y + window.height, Math.ceil(maxY + 0.5))
    if (left >= right || top >= bottom) return

    const total = this.#solidAngle(polygon, 4)
    if (!(total > 0) || !Number.isFinite(total)) throw invalidInput('Degenerate TAN output pixel')
    let coverage = 0
    let sum = 0
    for (let y = top; y < bottom; y++) {
      throwIfAborted(signal)
      for (let x = left; x < right; x++) {
        const index = (y - window.y) * frame.width + x - window.x
        const value = frame.data[index] ?? NaN
        if (frame.mask?.[index] === 0 || !Number.isFinite(value)) continue
        let count = clip(polygon, 4, this.#a, 0, x - 0.5, 1)
        count = clip(this.#a, count, this.#b, 0, x + 0.5, -1)
        count = clip(this.#b, count, this.#a, 1, y - 0.5, 1)
        count = clip(this.#a, count, this.#b, 1, y + 0.5, -1)
        if (count < 3) continue
        const area = this.#solidAngle(this.#b, count)
        if (area === 0) continue
        coverage += area
        sum += value * (this.#flux ? area / this.#inputArea(x, y) : area / total)
      }
    }
    if (coverage > 0) {
      const fraction = coverage / total
      this.footprint = Math.min(1, fraction)
      this.value = this.#flux ? sum : sum / fraction
    }
  }

  #inputArea(x: number, y: number): number {
    const square = this.#square
    square[0] = square[6] = x - 0.5
    square[2] = square[4] = x + 0.5
    square[1] = square[3] = y - 0.5
    square[5] = square[7] = y + 0.5
    return this.#solidAngle(square, 4)
  }

  // Triangulate around vertex A. Use unnormalised rays (u,v,1) for the
  // van Oosterom-Strackee solid angle. Factor out the constant determinant
  // of the TAN matrix before differencing to preserve small pixel areas.
  #solidAngle(vertices: Float64Array, count: number): number {
    const { xx, xy, yx, yy, crpixX, crpixY } = this.#plane
    const vectors = this.#vectors
    for (let i = 0; i < count; i++) {
      const x = (vertices[i * 2] ?? NaN) - crpixX
      const y = (vertices[i * 2 + 1] ?? NaN) - crpixY
      const u = (xx * x + xy * y) * (Math.PI / 180)
      const v = (yx * x + yy * y) * (Math.PI / 180)
      vectors[i * 3] = u
      vectors[i * 3 + 1] = v
      vectors[i * 3 + 2] = Math.sqrt(1 + u * u + v * v)
    }
    const ax = vertices[0] ?? NaN
    const ay = vertices[1] ?? NaN
    const au = vectors[0] ?? NaN
    const av = vectors[1] ?? NaN
    const an = vectors[2] ?? NaN
    let sum = 0
    for (let i = 1; i < count - 1; i++) {
      const bx = (vertices[2 * i] ?? NaN) - ax
      const by = (vertices[2 * i + 1] ?? NaN) - ay
      const cx = (vertices[2 * i + 2] ?? NaN) - ax
      const cy = (vertices[2 * i + 3] ?? NaN) - ay
      const det = Math.abs(bx * cy - by * cx) * this.#jacobian
      const bu = vectors[i * 3] ?? NaN
      const bv = vectors[i * 3 + 1] ?? NaN
      const bn = vectors[i * 3 + 2] ?? NaN
      const cu = vectors[i * 3 + 3] ?? NaN
      const cv = vectors[i * 3 + 4] ?? NaN
      const cn = vectors[i * 3 + 5] ?? NaN
      const denom =
        an * bn * cn +
        (1 + au * bu + av * bv) * cn +
        (1 + bu * cu + bv * cv) * an +
        (1 + cu * au + cv * av) * bn
      sum += 2 * Math.atan2(det, denom)
    }
    return sum
  }
}

// Sutherland-Hodgman half-plane clipping. Strict crossings avoid duplicating
// endpoints on a pixel boundary.
const clip = (
  input: Float64Array,
  count: number,
  output: Float64Array,
  axis: 0 | 1,
  edge: number,
  sign: 1 | -1,
): number => {
  if (count < 3) return 0
  const other = 1 - axis
  let previous = ((input[2 * (count - 1) + axis] ?? NaN) - edge) * sign
  let last = input[2 * (count - 1) + other] ?? NaN
  let n = 0
  for (let i = 0; i < count; i++) {
    const coordinate = input[2 * i + axis] ?? NaN
    const current = (coordinate - edge) * sign
    const next = input[2 * i + other] ?? NaN
    if ((previous < 0 && current > 0) || (previous > 0 && current < 0)) {
      output[n * 2 + axis] = edge
      output[n * 2 + other] = last + (next - last) * (previous / (previous - current))
      n++
    }
    if (current >= 0) {
      output[n * 2 + axis] = coordinate
      output[n * 2 + other] = next
      n++
    }
    previous = current
    last = next
  }
  return n
}
