import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { SkyPosition } from './wcs.ts'

export type HealpixOrdering = 'RING' | 'NESTED'

const deg = Math.PI / 180
const maxSide = 2 ** 24

/** Powers of two through order 24 keep all 12*nside^2 indices safe integers. */
export function healpixCount(nside: number): number {
  if (!Number.isSafeInteger(nside) || nside < 1 || nside > maxSide || (nside & (nside - 1)) !== 0)
    throw invalidInput('HEALPix NSIDE must be a power of two through 2^24')
  return 12 * nside * nside
}

function checkPixel(nside: number, pixel: number) {
  const count = healpixCount(nside)
  if (!Number.isSafeInteger(pixel) || pixel < 0 || pixel >= count)
    throw invalidInput('Invalid HEALPix pixel index')
}

function checkPosition(lon: number, lat: number) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90)
    throw invalidInput('Expected finite HEALPix longitude and latitude in degrees')
}

function validateOrdering(ordering: HealpixOrdering) {
  if (ordering !== 'RING' && ordering !== 'NESTED') throw invalidInput('Unknown HEALPix ordering')
}

// Górski et al. (2005), eqs. 13–14. Consume two bits at a time using
// arithmetic division so high-order face indices never enter 32-bit shifts.
export function nestedCoordinates(pixel: number) {
  let x = 0
  let y = 0
  for (let weight = 1; pixel > 0; weight *= 2) {
    x += weight * (pixel % 2)
    y += weight * (Math.floor(pixel / 2) % 2)
    pixel = Math.floor(pixel / 4)
  }
  return { x, y }
}

function nestedIndex(nside: number, face: number, x: number, y: number) {
  let index = face * nside * nside
  for (let weight = 1; x || y; weight *= 4) {
    index += weight * ((x & 1) + 2 * (y & 1))
    x >>>= 1
    y >>>= 1
  }
  return index
}

function ringInfo(n: number, i: number) {
  const k = Math.min(i, 4 * n - i)
  if (k < n) {
    const start = i < n ? 2 * k * (k - 1) : 12 * n * n - 2 * k * (k + 1)
    // The half-angle formula preserves the distance from the pole at high order.
    const lat = (i < n ? 1 : -1) * (Math.PI / 2 - 2 * Math.asin(k / (Math.sqrt(6) * n)))
    return { start, count: 4 * k, shift: 0.5, lat }
  }
  const start = 2 * n * (n - 1) + (i - n) * 4 * n
  return {
    start,
    count: 4 * n,
    shift: (i - n) % 2 === 0 ? 0.5 : 0,
    lat: Math.asin((2 * (2 * n - i)) / (3 * n)),
  }
}

function toRing(n: number, pixel: number) {
  const face = Math.floor(pixel / (n * n))
  const { x, y } = nestedCoordinates(pixel % (n * n))
  const row = Math.floor(face / 4)
  const i = (row + 2) * n - x - y - 1
  const { count, shift, start } = ringInfo(n, i)
  const meridian = 2 * (face % 4) + 1 - (row % 2)
  const offset = ((meridian * count) / 4 + x - y) / 2 - shift
  return start + (offset < 0 ? offset + count : offset % count)
}

/** Center of a zero-based HEALPix cell. Longitude and latitude are degrees. */
export function healpixCenter(
  nside: number,
  pixel: number,
  ordering: HealpixOrdering = 'NESTED',
): SkyPosition {
  checkPixel(nside, pixel)
  validateOrdering(ordering)
  const index = ordering === 'RING' ? pixel : toRing(nside, pixel)
  const cap = 2 * nside * (nside - 1)
  const total = 12 * nside * nside
  const polarRing = (p: number) => Math.floor((1 + Math.sqrt(1 + 2 * p)) / 2)
  const i =
    index < cap
      ? polarRing(index)
      : index >= total - cap
        ? 4 * nside - polarRing(total - index - 1)
        : nside + Math.floor((index - cap) / (4 * nside))
  const { count, shift, start, lat } = ringInfo(nside, i)
  return { lon: (360 * (index - start + shift)) / count, lat: lat / deg }
}

/** Cell containing this direction in degrees. Exact cell edges have two or more valid owners. */
export function healpixIndex(
  nside: number,
  lon: number,
  lat: number,
  ordering: HealpixOrdering = 'NESTED',
): number {
  healpixCount(nside)
  validateOrdering(ordering)
  checkPosition(lon, lat)
  const phase = (((lon % 360) + 360) % 360) / 90
  const z = Math.sin(lat * deg)
  let pixel: number
  if (Math.abs(z) <= 2 / 3) {
    // In the equatorial belt, edges are straight lines in (longitude, sin(latitude)).
    const a = Math.floor(nside * (0.5 + phase - 0.75 * z))
    const b = Math.floor(nside * (0.5 + phase + 0.75 * z))
    const up = Math.floor(a / nside)
    const down = Math.floor(b / nside)
    const face = up === down ? 4 + (up % 4) : up < down ? up : 8 + down
    pixel = nestedIndex(nside, face, b % nside, nside - 1 - (a % nside))
  } else {
    const sector = Math.floor(phase)
    const t = phase - sector
    const radius = nside * Math.sqrt(6) * Math.sin(((90 - Math.abs(lat)) * deg) / 2)
    const a = Math.min(nside - 1, Math.floor(t * radius))
    const b = Math.min(nside - 1, Math.floor((1 - t) * radius))
    pixel =
      z > 0
        ? nestedIndex(nside, sector, nside - 1 - b, nside - 1 - a)
        : nestedIndex(nside, sector + 8, a, b)
  }
  return ordering === 'NESTED' ? pixel : toRing(nside, pixel)
}

/** Return the same cell in the other ordering. */
export function convertHealpix(nside: number, pixel: number, from: HealpixOrdering): number {
  checkPixel(nside, pixel)
  validateOrdering(from)
  if (from === 'NESTED') return toRing(nside, pixel)
  const { lon, lat } = healpixCenter(nside, pixel, 'RING')
  return healpixIndex(nside, lon, lat)
}

/** Return the NESTED parent at NSIDE/2. */
export function healpixParent(nside: number, pixel: number): number {
  checkPixel(nside, pixel)
  if (nside === 1) throw invalidInput('Base HEALPix cells have no parent')
  return Math.floor(pixel / 4)
}

/** Return the four NESTED children at twice the input NSIDE. */
export function healpixChildren(nside: number, pixel: number): readonly number[] {
  checkPixel(nside, pixel)
  healpixCount(2 * nside)
  return [pixel * 4, pixel * 4 + 1, pixel * 4 + 2, pixel * 4 + 3]
}

export interface HealpixConeOptions extends AbortOptions {
  readonly ordering?: HealpixOrdering
  readonly maxPixels?: number
}

// sin²(a/2) - sin²(b/2), retaining small differences near the antipode.
const haversineDifference = (a: number, b: number) => Math.sin((a + b) / 2) * Math.sin((a - b) / 2)

/** Enumerate centers inside a spherical cap. Radius is in degrees. */
export function healpixCone(
  nside: number,
  lon: number,
  lat: number,
  radius: number,
  options: HealpixConeOptions = {},
): number[] {
  const { ordering = 'NESTED', maxPixels = 1_000_000, signal } = options
  throwIfAborted(signal)
  healpixCount(nside)
  checkPosition(lon, lat)
  validateOrdering(ordering)
  if (
    !Number.isFinite(radius) ||
    radius < 0 ||
    radius > 180 ||
    !Number.isSafeInteger(maxPixels) ||
    maxPixels < 1
  )
    throw invalidInput('Invalid HEALPix cone radius or result limit')
  const center = lat * deg
  const phase = (((lon % 360) + 360) % 360) / 360
  const eps = 32 * Number.EPSILON
  const angle = Math.min(Math.PI, radius * deg + eps)
  // Binary search the northern cap edge. On each intersecting ring,
  // invert the haversine formula to obtain one wrapped longitude interval.
  let low = 1
  let high = 4 * nside
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (ringInfo(nside, middle).lat > center + angle) low = middle + 1
    else high = middle
  }
  const result: number[] = []
  for (let i = low; i < 4 * nside; i++) {
    throwIfAborted(signal)
    const ring = ringInfo(nside, i)
    if (ring.lat < center - angle) break
    const near = Math.abs(ring.lat - center)
    if (angle < near) continue
    const far = Math.PI - Math.abs(ring.lat + center)
    // Compare the farthest point directly. Rounding a haversine near one
    // can otherwise add or drop the opposite cell on a nearly full sphere.
    const fraction =
      angle >= far
        ? 0.5
        : Math.atan2(
            Math.sqrt(haversineDifference(angle, near)),
            Math.sqrt(haversineDifference(far, angle)),
          ) / Math.PI
    const middle = phase * ring.count - ring.shift
    const left = Math.ceil(middle - ring.count * fraction - eps * ring.count)
    const right = Math.min(
      left + ring.count - 1,
      Math.floor(middle + ring.count * fraction + eps * ring.count),
    )
    if (result.length + right - left + 1 > maxPixels)
      throw limitExceeded('HEALPix cone exceeds maxPixels')
    for (let j = left; j <= right; j++) {
      const index = ring.start + ((j + ring.count) % ring.count)
      result.push(ordering === 'RING' ? index : convertHealpix(nside, index, 'RING'))
    }
  }
  return result
}
