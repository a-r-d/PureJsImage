import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { GeoAffineTransform } from '../contracts.ts'

const rad = Math.PI / 180
const radius = 6378137
const f = 1 / 298.257223563
const e = Math.sqrt(f * (2 - f))

function isometric(phi: number) {
  return Math.asinh(Math.tan(phi)) - e * Math.atanh(e * Math.sin(phi))
}

// EPSG method 9807. Unit scale, equatorial origin and no false offsets.
// Sixth-order Krüger series, restricted to points near the central meridian.
function transverse(phi: number, delta: number) {
  if (Math.abs(delta) > 6 * rad)
    throw unsupportedOperation('BSB transverse Mercator point outside the supported zone')
  const n = f / (2 - f)
  const b = (radius / (1 + n)) * (1 + (n * n) / 4 + n ** 4 / 64 + n ** 6 / 256)
  const h = [
    n / 2 -
      (2 * n * n) / 3 +
      (5 * n ** 3) / 16 +
      (41 * n ** 4) / 180 -
      (127 * n ** 5) / 288 +
      (7891 * n ** 6) / 37800,
    (13 * n * n) / 48 -
      (3 * n ** 3) / 5 +
      (557 * n ** 4) / 1440 +
      (281 * n ** 5) / 630 -
      (1983433 * n ** 6) / 1935360,
    (61 * n ** 3) / 240 -
      (103 * n ** 4) / 140 +
      (15061 * n ** 5) / 26880 +
      (167603 * n ** 6) / 181440,
    (49561 * n ** 4) / 161280 - (179 * n ** 5) / 168 + (6601661 * n ** 6) / 7257600,
    (34729 * n ** 5) / 80640 - (3418889 * n ** 6) / 1995840,
    (212378941 * n ** 6) / 319334400,
  ]
  const q = isometric(phi)
  const xi = Math.atan2(Math.sinh(q), Math.cos(delta))
  const eta = Math.atanh(Math.sin(delta) / Math.cosh(q))
  let x = eta,
    y = xi
  for (const [i, a] of h.entries()) {
    const k = 2 * (i + 1)
    x += a * Math.cos(k * xi) * Math.sinh(k * eta)
    y += a * Math.sin(k * xi) * Math.cosh(k * eta)
  }
  return { easting: b * x, northing: b * y }
}

// EPSG method 9802, with two distinct standard parallels.
function lambert(p: number, q: number) {
  if (Math.abs(p) >= 90 || Math.abs(q) >= 90 || Math.abs(p - q) < 1e-6 || Math.abs(p + q) < 1e-6)
    throw unsupportedOperation('Unsupported BSB standard parallels')
  const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - (e * Math.sin(phi)) ** 2)
  const a = p * rad,
    b = q * rad
  const n = Math.log(m(a) / m(b)) / (isometric(b) - isometric(a))
  const r0 = (radius * m(a) * Math.exp(n * isometric(a))) / n
  return (phi: number, delta: number) => {
    const r = r0 * Math.exp(-n * isometric(phi))
    return { easting: r * Math.sin(n * delta), northing: r0 - r * Math.cos(n * delta) }
  }
}

export interface ChartPoint {
  readonly id: number
  readonly column: number
  readonly row: number
  readonly latitude: number
  readonly longitude: number
}
type Projected = ChartPoint & { easting: number; northing: number }

// Center both pixel and map coordinates before solving the two least-squares
// systems. The REF positions may lie outside a cropped chart.
function fitAffine(points: readonly Projected[]): GeoAffineTransform {
  const mean = (key: keyof Projected) => points.reduce((sum, p) => sum + p[key], 0) / points.length
  const x = mean('column'),
    y = mean('row')
  let xx = 0,
    yy = 0,
    xy = 0
  for (const p of points) {
    const dx = p.column - x,
      dy = p.row - y
    xx += dx * dx
    yy += dy * dy
    xy += dx * dy
  }
  const determinant = xx * yy - xy * xy
  if (determinant <= 1e-12 * xx * yy) throw invalidInput('Degenerate BSB reference points')
  function coefficients(key: 'easting' | 'northing'): [number, number, number] {
    const center = mean(key)
    let u = 0,
      v = 0
    for (const p of points) {
      u += (p.column - x) * (p[key] - center)
      v += (p.row - y) * (p[key] - center)
    }
    const a = (u * yy - v * xy) / determinant,
      b = (v * xx - u * xy) / determinant
    return [a, b, center - a * x - b * y]
  }
  return [...coefficients('easting'), ...coefficients('northing')]
}

export function chartRegistration(
  points: readonly ChartPoint[],
  meridian: number,
  parallels: readonly [number, number] | undefined,
) {
  if (points.length < 3 || points.length > 4 || Math.abs(meridian) > 180)
    throw unsupportedOperation('Expected three or four BSB reference points and a central meridian')
  const project = parallels ? lambert(...parallels) : transverse
  const controlPoints = points.map((p) => {
    if (
      Math.abs(p.latitude) >= 90 ||
      Math.abs(p.longitude) > 180 ||
      Math.abs(p.longitude - meridian) >= 180
    )
      throw unsupportedOperation('Unsupported BSB control point coordinates')
    return { ...p, ...project(p.latitude * rad, (p.longitude - meridian) * rad) }
  })
  const transform = fitAffine(controlPoints)
  const [a, b, c, d, g, h] = transform
  let maxResidualMetres = 0
  for (const p of controlPoints) {
    const error = Math.hypot(
      a * p.column + b * p.row + c - p.easting,
      d * p.column + g * p.row + h - p.northing,
    )
    maxResidualMetres = Math.max(maxResidualMetres, error)
  }
  if (
    !Number.isFinite(maxResidualMetres) ||
    Math.abs(a * g - b * d) <= 1e-12 * Math.hypot(a, b) * Math.hypot(d, g)
  )
    throw invalidInput('Invalid BSB control point fit')
  return { transform, controlPoints, maxResidualMetres }
}
