import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { type AstroFrame, validateAstroFrame } from './frame.ts'
import type { CelestialWcs, SkyPosition } from './wcs.ts'

export interface CircularAperture {
  /** Zero-based pixel center. */
  readonly x: number
  readonly y: number
  readonly radius: number
}

export interface PhotometryOptions extends CircularAperture {
  /** Inner and outer radii of the local mean sky annulus. */
  readonly annulus?: readonly [number, number]
  /** Independent per-pixel 1-sigma error including shot noise, in sample units. */
  readonly error?: number | Float32Array | Float64Array
  readonly wcs?: CelestialWcs
  readonly signal?: AbortSignal
}

export type PhotometryFlag =
  | 'edge'
  | 'masked'
  | 'empty'
  | 'no-background'
  | 'invalid-error'
  | 'overflow'

export interface ApertureMeasurement extends CircularAperture {
  readonly sky?: SkyPosition
  readonly frame?: CelestialWcs['frame']
  readonly area: number
  readonly sum: number
  readonly backgroundArea: number
  readonly background: number
  readonly flux: number
  readonly uncertainty?: number
  readonly snr?: number
  readonly flags: readonly PhotometryFlag[]
}

// Signed area under a disk between (0,0) and (x,y). The primitives for a
// horizontal strip and the circular segment meet at sqrt(r²-y²).
function quadrant(x: number, y: number, r: number): number {
  const a = Math.min(Math.abs(x), r)
  const b = Math.min(Math.abs(y), r)
  const t = Math.min(a, Math.sqrt((r - b) * (r + b)))
  let area = t * b
  if (t < a)
    area +=
      (a * Math.sqrt((r - a) * (r + a)) - t * b + r * r * (Math.asin(a / r) - Math.asin(t / r))) / 2
  return x * y < 0 ? -area : area
}

function overlap(dx: number, dy: number, r: number): number {
  const x = Math.abs(dx),
    y = Math.abs(dy)
  const outerX = x + 0.5,
    outerY = y + 0.5
  if (outerX * outerX + outerY * outerY <= r * r) return 1
  const innerX = Math.max(0, x - 0.5),
    innerY = Math.max(0, y - 0.5)
  if (innerX * innerX + innerY * innerY >= r * r) return 0
  return Math.max(
    0,
    Math.min(
      1,
      quadrant(outerX, outerY, r) -
        quadrant(x - 0.5, outerY, r) -
        quadrant(outerX, y - 0.5, r) +
        quadrant(x - 0.5, y - 0.5, r),
    ),
  )
}

export function validateAperture({ x, y, radius }: CircularAperture): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius <= 0)
    throw invalidInput('Expected finite pixel coordinates and a positive aperture radius')
}

/** Exact geometric fractions for square pixels. Flux is in sample units summed over usable pixel area. */
export function aperturePhotometry(
  image: AstroFrame,
  options: PhotometryOptions,
): ApertureMeasurement {
  validateAstroFrame(image)
  validateAperture(options)
  const { x, y, radius, error, annulus, wcs, signal } = options
  throwIfAborted(signal)
  const outer = annulus?.[1] ?? radius
  if (
    annulus &&
    (!Number.isFinite(annulus[0]) ||
      annulus[0] < radius ||
      !Number.isFinite(annulus[1]) ||
      annulus[1] <= annulus[0])
  )
    throw invalidInput('Sky annulus must be outside the aperture')
  if (
    error !== undefined &&
    (typeof error === 'number'
      ? !Number.isFinite(error) || error < 0
      : error.length !== image.data.length)
  )
    throw invalidInput('Supply a nonnegative scalar error or an error map matching the frame')
  const flags = new Set<PhotometryFlag>()
  if (
    x - outer < -0.5 ||
    y - outer < -0.5 ||
    x + outer > image.width - 0.5 ||
    y + outer > image.height - 0.5
  )
    flags.add('edge')
  let area = 0,
    sum = 0,
    backgroundArea = 0,
    skySum = 0,
    variance = 0,
    skyVariance = 0,
    covariance = 0
  const xmin = Math.max(0, Math.ceil(x - outer - 0.5)),
    xmax = Math.min(image.width - 1, Math.floor(x + outer + 0.5))
  const ymin = Math.max(0, Math.ceil(y - outer - 0.5)),
    ymax = Math.min(image.height - 1, Math.floor(y + outer + 0.5))
  for (let row = ymin; row <= ymax; row++) {
    throwIfAborted(signal)
    for (let col = xmin; col <= xmax; col++) {
      const i = row * image.width + col
      const value = image.data[i] ?? NaN
      const w = overlap(col - x, row - y, radius)
      const b = annulus
        ? Math.max(0, overlap(col - x, row - y, outer) - overlap(col - x, row - y, annulus[0]))
        : 0
      if (!w && !b) continue
      if (image.mask?.[i] === 0 || !Number.isFinite(value)) {
        flags.add('masked')
        continue
      }
      area += w
      sum += w * value
      backgroundArea += b
      skySum += b * value
      if (error !== undefined) {
        const sigma = typeof error === 'number' ? error : (error[i] ?? NaN)
        if (!Number.isFinite(sigma) || sigma < 0) flags.add('invalid-error')
        // The same boundary pixel may contribute to both integrals.
        variance += (w * sigma) ** 2
        skyVariance += (b * sigma) ** 2
        covariance += w * b * sigma * sigma
      }
    }
  }
  if (!area) flags.add('empty')
  if (annulus && !backgroundArea) flags.add('no-background')
  const background = annulus ? skySum / backgroundArea : 0
  const flux = area ? sum - area * background : NaN
  if (area && (!annulus || backgroundArea) && !Number.isFinite(flux)) flags.add('overflow')
  const uncertainty = Math.sqrt(
    Math.max(
      0,
      variance +
        (annulus
          ? (area / backgroundArea) ** 2 * skyVariance - 2 * (area / backgroundArea) * covariance
          : 0),
    ),
  )
  if (error !== undefined && !Number.isFinite(uncertainty)) flags.add('invalid-error')
  const haveError = error !== undefined && Number.isFinite(flux) && !flags.has('invalid-error')
  return {
    x,
    y,
    radius,
    area,
    sum,
    backgroundArea,
    background,
    flux,
    flags: [...flags],
    ...(wcs ? { sky: wcs.pixelToSky(x, y), frame: wcs.frame } : {}),
    ...(haveError ? { uncertainty, ...(uncertainty > 0 ? { snr: flux / uncertainty } : {}) } : {}),
  }
}
