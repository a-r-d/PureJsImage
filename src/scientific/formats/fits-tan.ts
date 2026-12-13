import { invalidInput, unsupportedOperation } from '../../errors.ts'

/** Pixel centers are zero-based. Angles are degrees in the header's celestial reference frame. */
export interface FitsTanProjection {
  pixelToSky(x: number, y: number): { readonly ra: number; readonly dec: number }
  skyToPixel(ra: number, dec: number): { readonly x: number; readonly y: number }
}

const isUnknownArray = (value: unknown): value is readonly unknown[] => Array.isArray(value)
const radians = Math.PI / 180
const longitude = (degrees: number): number => {
  const angle = degrees % 360
  if (angle === 0) return 0
  return angle < 0 ? (angle + 360) % 360 : angle
}

const finite = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidInput(`FITS TAN requires a finite ${label}`)
  }
  return value
}

const declination = (value: number): number => {
  if (Math.abs(finite(value, 'declination')) > 90)
    throw invalidInput('FITS declination is outside [-90, 90]')
  return value * radians
}

// Read only the primary WCS. A higher-dimensional image is safe when the
// celestial axes are independent of the other pixel axes.
const coordinateCard = /^(?:(?:CTYPE|CUNIT|CRVAL|CRPIX|CDELT)[12]|LONPOLE|LATPOLE|WCSAXES)$/u
const distortion =
  /^(?:(?:A|B|AP|BP)_(?:ORDER|DMAX|\d+_\d+)|P[VS][12]_\d+|C[PQ]DIS[12]|D[PQ][12]|D2IM(?:DIS)?[12]|DET2IM[12]?|WAT[012]_\d+)$/u
const legacyMatrix = /^(?:CROTA[12]|(?:PC|CD)\d{6})$/u

/**
 * Build the undistorted RA---TAN / DEC--TAN projection for a FitsHdu or its
 * scientific descriptor's ordered header cards. Requires explicit CRPIX, CRVAL
 * and CD or CDELT values. No frame conversion or clipping to the image bounds.
 * FITS 4.0 §8 and Calabretta & Greisen (2002) §5.1.3.
 */
export const createFitsTanProjection = (hdu: {
  readonly cards: readonly { readonly keyword: string; readonly value?: unknown }[]
}): FitsTanProjection => {
  const cards = hdu?.cards
  if (!isUnknownArray(cards)) throw invalidInput('FITS TAN requires header cards')
  const values = new Map<string, unknown>()
  let cd = false
  let pc = false
  for (const card of cards) {
    if (typeof card?.keyword !== 'string') throw invalidInput('Invalid FITS header card')
    const { keyword, value } = card
    if (distortion.test(keyword) || legacyMatrix.test(keyword)) {
      throw unsupportedOperation(`FITS TAN does not support ${keyword}`)
    }
    const entry = /^(CD|PC)(\d+)_(\d+)$/u.exec(keyword)
    if (entry) {
      if (!/^(?:CD|PC)[1-9]\d{0,2}_[1-9]\d{0,2}$/u.test(keyword))
        throw invalidInput(`Invalid FITS matrix keyword ${keyword}`)
      if (entry[1] === 'CD') cd = true
      else pc = true
      const row = Number(entry[2])
      const col = Number(entry[3])
      if (row > 2 || col > 2) {
        if ((row <= 2 || col <= 2) && finite(value, keyword) !== 0) {
          throw unsupportedOperation('FITS TAN requires independent celestial axes')
        }
        continue
      }
    } else if (!coordinateCard.test(keyword)) continue
    if (values.has(keyword)) throw invalidInput(`FITS TAN repeats ${keyword}`)
    values.set(keyword, value)
  }

  if (values.get('CTYPE1') !== 'RA---TAN' || values.get('CTYPE2') !== 'DEC--TAN') {
    throw unsupportedOperation('FITS TAN requires RA---TAN then DEC--TAN')
  }
  for (const key of ['CUNIT1', 'CUNIT2']) {
    if (values.has(key) && values.get(key) !== 'deg')
      throw unsupportedOperation('FITS TAN requires degrees')
  }
  const number = (key: string, fallback?: number) =>
    finite(values.has(key) ? values.get(key) : fallback, key)
  const axes = number('WCSAXES', 2)
  if (!Number.isSafeInteger(axes) || axes < 2) throw invalidInput('Invalid FITS WCSAXES')
  const x0 = number('CRPIX1') - 1
  const y0 = number('CRPIX2') - 1
  const ra0 = longitude(number('CRVAL1'))
  const dec0 = number('CRVAL2')
  const latitude = declination(dec0)
  const latPole = number('LATPOLE', 90)
  if (
    Math.abs(dec0) === 90 ||
    longitude(number('LONPOLE', 180)) !== 180 ||
    (latPole !== 90 && latPole !== dec0)
  ) {
    throw unsupportedOperation('FITS TAN requires the standard nonpolar orientation')
  }
  const sin0 = Math.sin(latitude)
  const cos0 = Math.cos(latitude)

  if (cd && (pc || values.has('CDELT1') || values.has('CDELT2'))) {
    throw unsupportedOperation('FITS TAN does not mix CD and PC/CDELT conventions')
  }
  // PC rows are scaled by CDELT. Missing PC entries default to identity,
  // while missing CD entries default to zero.
  const sx = cd ? 1 : number('CDELT1')
  const sy = cd ? 1 : number('CDELT2')
  const a = cd ? number('CD1_1', 0) : sx * number('PC1_1', 1)
  const b = cd ? number('CD1_2', 0) : sx * number('PC1_2', 0)
  const c = cd ? number('CD2_1', 0) : sy * number('PC2_1', 0)
  const d = cd ? number('CD2_2', 0) : sy * number('PC2_2', 1)
  const det = finite(a * d - b * c, 'matrix determinant')
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d))
  if (Math.abs(det) <= Number.EPSILON * scale * scale)
    throw invalidInput('Singular FITS TAN matrix')

  return Object.freeze({
    pixelToSky(x: number, y: number) {
      const dx = finite(x, 'x') - x0
      const dy = finite(y, 'y') - y0
      const east = finite(a * dx + b * dy, 'east offset') * radians
      const north = finite(c * dx + d * dy, 'north offset') * radians
      const horizontal = cos0 - north * sin0
      return {
        ra: longitude(ra0 + Math.atan2(east, horizontal) / radians),
        dec: Math.atan2(sin0 + north * cos0, Math.hypot(east, horizontal)) / radians,
      }
    },
    skyToPixel(ra: number, dec: number) {
      const delta = (longitude(finite(ra, 'right ascension')) - ra0) * radians
      const lat = declination(dec)
      const cos = Math.cos(lat)
      const sin = Math.sin(lat)
      const along = cos * Math.cos(delta)
      const depth = sin0 * sin + cos0 * along
      if (depth <= 8 * Number.EPSILON)
        throw invalidInput('Sky coordinate is outside the FITS TAN hemisphere')
      const east = (cos * Math.sin(delta)) / (depth * radians)
      const north = (cos0 * sin - sin0 * along) / (depth * radians)
      return {
        x: finite(x0 + (d * east - b * north) / det, 'projected x'),
        y: finite(y0 + (a * north - c * east) / det, 'projected y'),
      }
    },
  })
}
