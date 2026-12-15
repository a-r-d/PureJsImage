import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import type { CelestialWcs } from './wcs.ts'
import { WcsConvergenceError } from './wcs-distortion.ts'
import { finite } from './wcs-header.ts'

// Only parsed grids have known projection parameters. Keep these private to
// reprojection so user-defined WCS objects cannot inherit a stale identity.
export const skyGridKeys = new WeakMap<CelestialWcs, string>()

export interface SkyPosition {
  /** Longitude in degrees, in [0,360). Right ascension on equatorial grids. */
  readonly lon: number
  /** Latitude in degrees. Declination on equatorial grids. */
  readonly lat: number
}
export type CelestialFrame = 'ICRS' | 'Galactic' | 'FK5' | 'FK4'
export type CelestialProjection = 'TAN' | 'SIN' | 'CAR' | 'ZEA' | 'AIT' | 'MOL' | 'SFL'

export class WcsDomainError extends ImageError {
  constructor(projection: CelestialProjection) {
    super('INVALID_INPUT', `Coordinate outside FITS ${projection} projection`)
  }
}

const rad = Math.PI / 180
const halfPi = Math.PI / 2
const epsilon = 32 * Number.EPSILON
const longitude = (angle: number) => {
  const degrees = finite(angle, 'longitude') % 360
  return degrees < 0 ? (degrees + 360) % 360 : degrees || 0
}
const latitude = (angle: number) => {
  if (Math.abs(finite(angle, 'latitude')) > 90)
    throw invalidInput('FITS WCS latitude outside [-90,90]')
  return angle * rad
}

interface Vector {
  readonly x: number
  readonly y: number
  readonly z: number
}

const vector = (lon: number, lat: number): Vector => {
  const r = Math.abs(lat) === halfPi ? 0 : Math.cos(lat)
  return { x: r * Math.cos(lon), y: r * Math.sin(lon), z: Math.sin(lat) }
}
const spherical = ({ x, y, z }: Vector, origin = 0): SkyPosition => ({
  lon: longitude(origin + (Math.abs(x) + Math.abs(y) < epsilon ? 0 : Math.atan2(y, x) / rad)),
  lat: finite(Math.atan2(z, Math.hypot(x, y)) / rad, 'latitude'),
})

// Unit basis vectors transformed by astropy.coordinates 8.0.3. These constants
// include the small ICRS/FK5 frame bias. The inverse is the transpose.
type Row = readonly [number, number, number]
type Rotation = readonly [Row, Row, Row]
const icrsGalactic: Rotation = [
  [-0.05487565771259163, -0.8734370519556159, -0.48383507361671546],
  [0.4941094371927268, -0.4448297212232952, 0.7469821839866676],
  [-0.8676661375596576, -0.19807633727300053, 0.4559838136873016],
]
const fk5Icrs: Rotation = [
  [0.9999999999999921, 1.1102233723050035e-7, 4.411803426976326e-8],
  [-1.1102233297408327e-7, 0.9999999999999889, -9.647792751958126e-8],
  [-4.411804498096771e-8, 9.647792246010129e-8, 0.9999999999999943],
]

const rotate = ({ x, y, z }: Vector, m: Rotation, inverse = false): Vector => {
  const component = (i: 0 | 1 | 2) =>
    inverse ? x * m[0][i] + y * m[1][i] + z * m[2][i] : x * m[i][0] + y * m[i][1] + z * m[i][2]
  return { x: component(0), y: component(1), z: component(2) }
}

/** Rotate a direction, in degrees. FK5 means J2000. FK4 is only usable within its own frame. */
export const convertCelestial = (
  lon: number,
  lat: number,
  from: CelestialFrame,
  to: CelestialFrame,
): SkyPosition => {
  const a = longitude(lon)
  const d = latitude(lat)
  if (from === to && ['FK4', 'FK5', 'ICRS', 'Galactic'].includes(from)) return { lon: a, lat }
  let p = vector(a * rad, d)
  if (from === 'Galactic') p = rotate(p, icrsGalactic, true)
  else if (from === 'FK5') p = rotate(p, fk5Icrs)
  else if (from !== 'ICRS') throw unsupportedOperation('Unsupported celestial source frame')
  if (to === 'Galactic') p = rotate(p, icrsGalactic)
  else if (to === 'FK5') p = rotate(p, fk5Icrs, true)
  else if (to !== 'ICRS') throw unsupportedOperation('Unsupported celestial destination frame')
  return spherical(p)
}

// For MOL, solve t - sin(t) = pi * (1 - abs(sin(latitude))), where
// t = pi - 2*abs(gamma). The series avoids cancellation at either pole.
const mollweideResidual = (t: number) =>
  t < 0.02 ? t ** 3 * (1 / 6 - t * t * (1 / 120 - (t * t) / 5040)) : t - Math.sin(t)

const mollweideAngle = (lat: number) => {
  if (Math.abs(lat) === halfPi || lat === 0) return lat
  const target = 2 * Math.PI * Math.sin((halfPi - Math.abs(lat)) / 2) ** 2
  let t = Math.cbrt(6 * target)
  for (let i = 0; i < 15; i++) {
    const step = (mollweideResidual(t) - target) / (2 * Math.sin(t / 2) ** 2)
    t -= step
    if (Math.abs(step) < 1e-13) return (Math.sign(lat) * (Math.PI - t)) / 2
  }
  throw new WcsConvergenceError('Mollweide latitude did not converge')
}

// Projection plane in radians to the native unit sphere (FITS WCS II,
// sections 5.1, 5.2 and 5.3). Zenithal projections use native vector
// components directly, avoiding an undefined longitude at the reference pole.
const planeToNative = (
  code: CelestialProjection,
  x: number,
  y: number,
  xi: number,
  eta: number,
): Vector => {
  if (code === 'TAN') {
    const scale = 1 / Math.hypot(x, y, 1)
    return { x: -y * scale, y: x * scale, z: scale }
  }
  if (code === 'SFL') {
    const r = Math.cos(y)
    if (Math.abs(y) > halfPi + epsilon || Math.abs(x) > Math.PI * r + epsilon)
      throw new WcsDomainError(code)
    return vector(r < epsilon ? 0 : x / r, y)
  }
  if (code === 'CAR') {
    if (Math.abs(x) > Math.PI + epsilon || Math.abs(y) > halfPi + epsilon)
      throw new WcsDomainError(code)
    return vector(x, y)
  }
  const r2 = x * x + y * y
  if (code === 'SIN') {
    // Solve for 1-sin(theta) using the root on the visible hemisphere.
    const b = 1 + xi * x + eta * y
    const disc = b * b - (1 + xi * xi + eta * eta) * r2
    if (!(disc >= -epsilon) || b < 0) throw new WcsDomainError(code)
    const t = r2 / (b + Math.sqrt(Math.max(0, disc)))
    return { x: eta * t - y, y: x - xi * t, z: 1 - t }
  }
  if (code === 'ZEA') {
    if (r2 > 4 + epsilon) throw new WcsDomainError(code)
    const scale = Math.sqrt(Math.max(0, 1 - r2 / 4))
    return { x: -y * scale, y: x * scale, z: 1 - r2 / 2 }
  }
  const edge = (x * x) / 8 + (y * y) / 2
  if (edge > 1 + epsilon) throw new WcsDomainError(code)
  if (code === 'AIT') {
    const z = Math.sqrt(1 - edge / 2)
    const halfX = 1 - edge
    const halfY = (z * x) / 2
    const radius = Math.hypot(halfX, halfY)
    if (radius < epsilon) return { x: 0, y: 0, z: Math.sign(y) }
    return {
      x: (halfX * halfX - halfY * halfY) / radius,
      y: (2 * halfX * halfY) / radius,
      z: z * y,
    }
  }
  const t = 2 * Math.acos(Math.min(1, Math.abs(y) / Math.SQRT2))
  const lat =
    Math.sign(y) * (halfPi - 2 * Math.asin(Math.sqrt(mollweideResidual(t) / (2 * Math.PI))))
  if (t === 0 && Math.abs(x) > epsilon) throw new WcsDomainError(code)
  const lon = t === 0 ? 0 : (Math.PI * x) / (2 * Math.SQRT2 * Math.sin(t / 2))
  if (Math.abs(lon) > Math.PI + 1e-10) throw new WcsDomainError(code)
  return vector(lon, lat)
}

const nativeToPlane = (code: CelestialProjection, { x, y, z }: Vector, xi: number, eta: number) => {
  if (code === 'TAN') {
    if (z <= epsilon) throw new WcsDomainError(code)
    return { x: y / z, y: -x / z }
  }
  if (code === 'SIN') {
    if (z + xi * y - eta * x < -epsilon) throw new WcsDomainError(code)
    return { x: y + xi * (1 - z), y: -x + eta * (1 - z) }
  }
  const radius = Math.hypot(x, y)
  if (code === 'ZEA') {
    if (z < 0 && radius < epsilon) throw new WcsDomainError(code)
    const scale = z < 0 ? Math.sqrt(2 * (1 - z)) / radius : Math.sqrt(2 / (1 + z))
    return { x: y * scale, y: -x * scale }
  }
  const lon = radius < epsilon ? 0 : Math.atan2(y, x)
  const lat = Math.atan2(z, radius)
  if (code === 'CAR') return { x: lon, y: lat }
  if (code === 'SFL') return { x: lon * radius, y: lat }
  if (code === 'AIT') {
    const scale = Math.sqrt(2 / (1 + radius * Math.cos(lon / 2)))
    return { x: 2 * scale * radius * Math.sin(lon / 2), y: scale * z }
  }
  const gamma = mollweideAngle(lat)
  return { x: (2 * Math.SQRT2 * lon * Math.cos(gamma)) / Math.PI, y: Math.SQRT2 * Math.sin(gamma) }
}

// Calabretta & Greisen (2002), eqs. 2, 5 and 8. For the cylindrical and
// all-sky projections, (phi0,theta0) = (0,0), so cos(delta_p) = sin(delta0)/cos(phi_p).
export const createSphere = (
  code: CelestialProjection,
  lon0: number,
  lat0: number,
  lonPole: number,
  latPole: number,
  xi: number,
  eta: number,
) => {
  const a0 = longitude(lon0)
  const d0 = latitude(lat0)
  const phi = longitude(lonPole) * rad
  const cp = Math.cos(phi)
  const sp = Math.sin(phi)
  let ap = a0
  let dp = d0
  if (code === 'CAR' || code === 'AIT' || code === 'MOL' || code === 'SFL') {
    if (Math.abs(cp) < epsilon) {
      if (Math.abs(d0) > epsilon) throw invalidInput('Inconsistent FITS LONPOLE')
      // WCS II section 2.4 case 6 and WCSLIB 8.6 differ for nonpolar
      // LATPOLE here. Avoid choosing a rotation behind the caller's back.
      if (Math.abs(latPole) !== 90) throw unsupportedOperation('Ambiguous FITS pole rotation')
      dp = latitude(latPole)
    } else {
      const ratio = Math.sin(d0) / cp
      if (ratio < -epsilon || ratio > 1 + epsilon) throw invalidInput('Inconsistent FITS LONPOLE')
      dp = Math.acos(Math.min(1, Math.max(0, ratio))) * (latPole < 0 ? -1 : 1)
    }
    if (Math.abs(lat0) !== 90) ap -= Math.atan2(sp, -Math.sin(dp) * cp) / rad
  }
  const sd = Math.sin(dp)
  const cd = Math.abs(dp) === halfPi ? 0 : Math.cos(dp)
  return {
    toSky(x: number, y: number): SkyPosition {
      const p = planeToNative(code, x * rad, y * rad, xi, eta)
      const along = p.x * cp + p.y * sp
      return spherical(
        { x: p.z * cd - along * sd, y: p.x * sp - p.y * cp, z: p.z * sd + along * cd },
        ap,
      )
    },
    toPlane(lon: number, lat: number) {
      const p = vector((longitude(lon) - ap) * rad, latitude(lat))
      const along = p.z * cd - p.x * sd
      const result = nativeToPlane(
        code,
        { x: along * cp + p.y * sp, y: along * sp - p.y * cp, z: p.z * sd + p.x * cd },
        xi,
        eta,
      )
      return { x: result.x / rad, y: result.y / rad }
    },
  }
}
