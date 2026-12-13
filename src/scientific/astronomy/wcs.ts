import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import { createFitsTanProjection } from '../formats/fits-tan.ts'
import { distort, readSip, readTpv, undistort } from './wcs-distortion.ts'
import { finite, readWcsHeader, type WcsCards, type WcsHeader } from './wcs-header.ts'
import {
  type CelestialFrame,
  type CelestialProjection,
  createSphere,
  type SkyPosition,
  WcsDomainError,
} from './wcs-sphere.ts'

export { WcsConvergenceError } from './wcs-distortion.ts'
export type { WcsHeader } from './wcs-header.ts'
export * from './wcs-spectral.ts'
export {
  type CelestialFrame,
  type CelestialProjection,
  convertCelestial,
  type SkyPosition,
  WcsDomainError,
} from './wcs-sphere.ts'

/** Native projection plane in degrees relative to the zero-based reference pixel. */
export interface TangentPlane {
  readonly lon: number
  readonly lat: number
  readonly lonPole: number
  readonly crpixX: number
  readonly crpixY: number
  readonly xx: number
  readonly xy: number
  readonly yx: number
  readonly yy: number
}

export interface CelestialWcs {
  readonly frame: CelestialFrame
  readonly projection: CelestialProjection
  readonly distortion: 'none' | 'SIP' | 'TPV'
  /** Only present for a linear pixel-to-tangent-plane map. */
  readonly tangentPlane?: TangentPlane
  pixelToSky(x: number, y: number): SkyPosition
  skyToPixel(lon: number, lat: number): { readonly x: number; readonly y: number }
}

const angleScale = (unit: string) => {
  switch (unit) {
    case 'deg':
      return 1
    case 'rad':
      return 180 / Math.PI
    case 'arcmin':
      return 1 / 60
    case 'arcsec':
      return 1 / 3600
    case 'mas':
      return 1 / 3_600_000
    default:
      throw unsupportedOperation(`Unsupported FITS WCS angular unit ${unit}`)
  }
}

const equatorialFrame = ({ string, number, values }: WcsCards): CelestialFrame => {
  if (values.has('EPOCH'))
    throw unsupportedOperation('Legacy FITS EPOCH requires an explicit modern WCS')
  const equinox = values.has('EQUINOX') ? number('EQUINOX') : undefined
  const fallback = equinox === undefined ? 'ICRS' : equinox < 1984 ? 'FK4' : 'FK5'
  const frame = string('RADESYS', string('RADECSYS', fallback))
  if (values.has('RADECSYS') && string('RADECSYS') !== frame)
    throw invalidInput('Conflicting FITS reference frames')
  if (
    frame === 'ICRS' ||
    (frame === 'FK5' && (equinox ?? 2000) === 2000) ||
    (frame === 'FK4' && (equinox ?? 1950) === 1950)
  )
    return frame
  throw unsupportedOperation(`Unsupported FITS frame or equinox ${frame}`)
}

export interface CelestialWcsOptions {
  /** TAN with SIP cards but no -SIP suffix is ambiguous. Reject unless explicitly resolved. */
  readonly unmarkedSip?: 'apply' | 'ignore'
}

const celestialAxes = (cards: WcsCards, options: CelestialWcsOptions) => {
  const { string } = cards
  const first = string('CTYPE1')
  const second = string('CTYPE2')
  const flipped = first.startsWith('DEC--') || first.startsWith('GLAT-')
  const lon = flipped ? second : first
  const lat = flipped ? first : second
  let frame: CelestialFrame
  if (lon.startsWith('RA---') && lat.startsWith('DEC--')) frame = equatorialFrame(cards)
  else if (lon.startsWith('GLON-') && lat.startsWith('GLAT-')) frame = 'Galactic'
  else
    throw unsupportedOperation('Expected FITS equatorial or Galactic coordinates on axes 1 and 2')
  let suffix = lon.slice(5)
  if (lat.slice(5) !== suffix) throw invalidInput('FITS celestial projections do not match')
  if (suffix === 'TAN' && options.unmarkedSip !== undefined) {
    const keys = Array.from(cards.values.keys()).filter((key) => /^[AB]P?_/u.test(key))
    if (options.unmarkedSip === 'ignore') {
      for (const key of keys) cards.values.delete(key)
    } else if (options.unmarkedSip !== 'apply') throw invalidInput('Unknown unmarked SIP policy')
    else if (keys.length) suffix = 'TAN-SIP'
  }
  const distortion = suffix === 'TPV' ? 'TPV' : suffix === 'TAN-SIP' ? 'SIP' : 'none'
  const projection = distortion === 'none' ? suffix : 'TAN'
  if (
    projection !== 'TAN' &&
    projection !== 'CAR' &&
    projection !== 'SIN' &&
    projection !== 'ZEA' &&
    projection !== 'MOL' &&
    projection !== 'SFL' &&
    projection !== 'AIT'
  )
    throw unsupportedOperation(`Unsupported FITS celestial projection ${projection}`)
  return { frame, projection, distortion, i: flipped ? 2 : 1, j: flipped ? 1 : 2 } as const
}

const checkDistortion = (cards: WcsCards, axes: ReturnType<typeof celestialAxes>) => {
  for (const key of cards.values.keys()) {
    // Some drizzled HST mosaics repeat the same projection in legacy IRAF cards.
    if (
      axes.projection === 'TAN' &&
      axes.i === 1 &&
      axes.frame !== 'Galactic' &&
      ((key === 'WAT0_001' && cards.string(key) === 'system=image') ||
        (key === 'WAT1_001' && cards.string(key) === 'wtype=tan axtype=ra') ||
        (key === 'WAT2_001' && cards.string(key) === 'wtype=tan axtype=dec'))
    )
      continue
    if (
      /^(?:C[PQ]DIS[12]|D[PQ][12]|D2IM(?:DIS)?[12]|DET2IM[12]|WAT[012]_\d+|PS[12]_\d+)$/u.test(
        key,
      ) ||
      (!cards.cd && /^CROTA[12]$/u.test(key)) ||
      (axes.distortion !== 'SIP' && /^[AB]P?_/u.test(key)) ||
      (/^PV[12]_/u.test(key) &&
        axes.distortion !== 'TPV' &&
        !(axes.projection === 'SIN' && (key === `PV${axes.j}_1` || key === `PV${axes.j}_2`)))
    ) {
      throw unsupportedOperation(`Unsupported FITS WCS parameter ${key}`)
    }
  }
}

// Reuse the existing direct TAN equations on standard grids. Other orientations
// require the more general spherical rotation in WCS II, section 2.3.
const directTan = (plane: TangentPlane) => {
  const header = {
    CTYPE1: 'RA---TAN',
    CTYPE2: 'DEC--TAN',
    CRVAL1: plane.lon,
    CRVAL2: plane.lat,
    CRPIX1: plane.crpixX + 1,
    CRPIX2: plane.crpixY + 1,
    CD1_1: plane.xx,
    CD1_2: plane.xy,
    CD2_1: plane.yx,
    CD2_2: plane.yy,
  }
  const tan = createFitsTanProjection({
    cards: Object.entries(header).map(([keyword, value]) => ({ keyword, value })),
  })
  return {
    pixelToSky(x: number, y: number) {
      const p = tan.pixelToSky(x, y)
      return { lon: p.ra, lat: p.dec }
    },
    skyToPixel(lon: number, lat: number) {
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90)
        throw invalidInput('Invalid celestial coordinate')
      try {
        return tan.skyToPixel(lon, lat)
      } catch (error) {
        if (error instanceof ImageError && error.code === 'INVALID_INPUT')
          throw new WcsDomainError('TAN')
        throw error
      }
    },
  }
}

/**
 * Interpret the primary celestial WCS for separable FITS image axes 1 and 2.
 * Pixel centers are zero-based. Longitude and latitude are always degrees in
 * the indicated frame, regardless of FITS axis order and CUNIT. No clipping.
 */
export const createCelestialWcs = (
  header: WcsHeader,
  options: CelestialWcsOptions = {},
): CelestialWcs => {
  const cards = readWcsHeader(header, (axis) => axis <= 2)
  const { number, string, matrix } = cards
  if (cards.axes < 2) throw invalidInput('FITS celestial WCS requires two axes')
  const axes = celestialAxes(cards, options)
  checkDistortion(cards, axes)
  const { i, j, frame, projection, distortion } = axes
  const sx = angleScale(string(`CUNIT${i}`, 'deg'))
  const sy = angleScale(string(`CUNIT${j}`, 'deg'))
  const lon = finite(sx * number(`CRVAL${i}`), 'reference longitude')
  const lat = finite(sy * number(`CRVAL${j}`), 'reference latitude')
  const crpixX = number('CRPIX1') - 1
  const crpixY = number('CRPIX2') - 1
  const xx = matrix(i, 1) * sx
  const xy = matrix(i, 2) * sx
  const yx = matrix(j, 1) * sy
  const yy = matrix(j, 2) * sy
  const det = finite(xx * yy - xy * yx, 'matrix determinant')
  const norm = Math.max(Math.abs(xx), Math.abs(xy), Math.abs(yx), Math.abs(yy))
  if (Math.abs(det) <= Number.EPSILON * norm * norm) throw invalidInput('Singular FITS WCS matrix')
  const zenithal = projection === 'TAN' || projection === 'SIN' || projection === 'ZEA'
  const lonPole = number('LONPOLE', lat >= (zenithal ? 90 : 0) ? 0 : 180)
  const latPole = number('LATPOLE', 90)
  const tangent =
    projection === 'TAN' && distortion === 'none'
      ? Object.freeze({ lon, lat, lonPole, crpixX, crpixY, xx, xy, yx, yy })
      : undefined
  if (tangent && lonPole === 180 && Math.abs(lat) < 90)
    return Object.freeze({
      frame,
      projection,
      distortion,
      tangentPlane: tangent,
      ...directTan(tangent),
    })

  const xi = projection === 'SIN' ? number(`PV${j}_1`, 0) : 0
  const eta = projection === 'SIN' ? number(`PV${j}_2`, 0) : 0
  const sphere = createSphere(projection, lon, lat, lonPole, latPole, xi, eta)
  const sip = distortion === 'SIP' ? readSip(cards) : undefined
  if (distortion === 'TPV' && (!cards.cd || sx !== 1 || sy !== 1 || i !== 1))
    throw unsupportedOperation('TPV requires CD, longitude first and degrees')
  const tpv = distortion === 'TPV' ? readTpv(cards) : undefined
  // Bound the TPV residual after inverse CD transformation to 1e-8 pixels.
  const tpvTolerance =
    (1e-8 * Math.abs(det)) / Math.max(Math.abs(xx) + Math.abs(yx), Math.abs(xy) + Math.abs(yy))
  return Object.freeze({
    frame,
    projection,
    distortion,
    ...(tangent ? { tangentPlane: tangent } : {}),
    pixelToSky(x: number, y: number) {
      const dx = finite(x, 'x') - crpixX
      const dy = finite(y, 'y') - crpixY
      const p = sip ? distort(sip, dx, dy) : { x: dx, y: dy }
      const east = finite(xx * p.x + xy * p.y, 'plane x')
      const north = finite(yx * p.x + yy * p.y, 'plane y')
      const plane = tpv ? distort(tpv, east, north) : { x: east, y: north }
      return sphere.toSky(plane.x, plane.y)
    },
    skyToPixel(lon: number, lat: number) {
      const plane = sphere.toPlane(lon, lat)
      const p = tpv ? undistort(tpv, plane.x, plane.y, tpvTolerance) : plane
      const dx = (yy * p.x - xy * p.y) / det
      const dy = (xx * p.y - yx * p.x) / det
      const pixel = sip ? undistort(sip, dx, dy, 1e-8) : { x: dx, y: dy }
      return {
        x: finite(pixel.x + crpixX, 'projected x'),
        y: finite(pixel.y + crpixY, 'projected y'),
      }
    },
  })
}

/** Primary sky coordinates for a 2D product on this grid. The optional origin
 * is the zero-based lower-index corner of an unscaled crop. Excludes other
 * axes, alternate solutions, detector calibration and observation metadata. */
export function celestialFitsHeader(
  header: WcsHeader,
  origin = { x: 0, y: 0 },
): Record<string, string | number> {
  createCelestialWcs(header)
  if (!Number.isSafeInteger(origin.x) || !Number.isSafeInteger(origin.y))
    throw invalidInput('Expected an integer sky grid origin')
  const result: Record<string, string | number> = { WCSAXES: 2 }
  for (const { keyword, value } of header.cards) {
    if (
      !/^(?:C(?:TYPE|UNIT|RVAL|RPIX|DELT)[12]|LONPOLE|LATPOLE|RADESYS|RADECSYS|EQUINOX|(?:PC|CD)[12]_[12]|PV[12]_\d+|(?:A|B|AP|BP)_(?:ORDER|DMAX|\d+_\d+))$/u.test(
        keyword,
      )
    )
      continue
    if (typeof value !== 'number' && typeof value !== 'string')
      throw invalidInput('Invalid celestial FITS card')
    result[keyword] = value
  }
  result.CRPIX1 = finite(result.CRPIX1, 'CRPIX1') - origin.x
  result.CRPIX2 = finite(result.CRPIX2, 'CRPIX2') - origin.y
  return result
}
