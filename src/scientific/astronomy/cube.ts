import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { FitsDataset } from '../formats/fits.ts'
import {
  type AstroFrame,
  type AstroRegion,
  type AstroSource,
  asAstroSource,
  astroPlane,
  validateAstroRegion,
} from './frame.ts'
import { aperturePhotometry, type CircularAperture, validateAperture } from './photometry.ts'
import { createSpectralAxis } from './wcs-spectral.ts'

/** Channel widths are positive, even for descending coordinates. One unit per axis. */
export interface SpectralCube {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly unit: string
  readonly intensityUnit?: string
  channel(index: number): { center: number; width: number; source: AstroSource | AstroFrame }
}

/** Linear, separable axis 3 of a FITS cube, including a single-channel cutout. */
export function fitsSpectralCube(image: FitsDataset): SpectralCube {
  if (image.hdu.dimensions.length !== 3)
    throw unsupportedOperation('Use openImage on a 3D FITS cube. A 2D slice has no channel axis.')
  const axis = createSpectralAxis(image.hdu, 3)
  const intensityUnit = image.channels[0]?.unit
  return {
    width: image.sizeX,
    height: image.sizeY,
    channels: image.sizeZ,
    unit: axis.unit,
    ...(intensityUnit ? { intensityUnit } : {}),
    channel(index) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= image.sizeZ)
        throw invalidInput('Channel outside FITS cube')
      return {
        center: axis.pixelToWorld(index),
        width: Math.abs(axis.step),
        // The raster adapter omits singleton axes from the plane request.
        source:
          image.sizeZ === 1
            ? astroPlane(image)
            : astroPlane(image, { fixedIndices: [{ axisId: 'z', index }] }),
      }
    },
  }
}

export interface ChannelSelection {
  /** Inclusive start, exclusive end. */
  readonly start?: number
  readonly end?: number
  readonly signal?: AbortSignal
  /** Retained output and accumulators. Does not include the source's current region. */
  readonly maxWorkingBytes?: number
}

function selection(cube: SpectralCube, options: ChannelSelection) {
  const { start = 0, end = cube.channels, maxWorkingBytes = 128 * 1024 * 1024 } = options
  throwIfAborted(options.signal)
  if (
    !Number.isSafeInteger(cube.channels) ||
    cube.channels > 0xffffffff ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > cube.channels ||
    !Number.isSafeInteger(maxWorkingBytes) ||
    maxWorkingBytes < 1 ||
    !cube.unit.trim()
  )
    throw invalidInput('Invalid spectral axis, channel range or working limit')
  return { start, end, maxWorkingBytes }
}

async function readChannel(
  cube: SpectralCube,
  index: number,
  region: AstroRegion,
  signal?: AbortSignal,
) {
  throwIfAborted(signal)
  const { center, width, source } = cube.channel(index)
  if (
    !Number.isFinite(center) ||
    !Number.isFinite(width) ||
    width <= 0 ||
    source.width !== cube.width ||
    source.height !== cube.height
  )
    throw invalidInput('Invalid channel geometry or width')
  return { center, width, frame: await asAstroSource(source).read(region, signal) }
}

export interface ExtractedSpectrum {
  readonly unit: string
  readonly intensityUnit?: string
  readonly coordinates: Float64Array
  readonly widths: Float64Array
  readonly values: Float64Array
  readonly areas: Float64Array
  readonly mask: Uint8Array
}

/** Sample one integer pixel or sum a circular aperture with exact fractional weights. */
export async function extractSpectrum(
  cube: SpectralCube,
  position: CircularAperture | { x: number; y: number },
  options: ChannelSelection = {},
): Promise<ExtractedSpectrum> {
  const { start, end, maxWorkingBytes } = selection(cube, options)
  const { x, y } = position
  let region: AstroRegion = { x, y, width: 1, height: 1 }
  if ('radius' in position) {
    validateAperture(position)
    const r = position.radius
    const left = Math.max(0, Math.floor(x - r + 0.5)),
      top = Math.max(0, Math.floor(y - r + 0.5))
    region = {
      x: left,
      y: top,
      width: Math.min(cube.width, Math.ceil(x + r + 0.5)) - left,
      height: Math.min(cube.height, Math.ceil(y + r + 0.5)) - top,
    }
  }
  validateAstroRegion(region, cube.width, cube.height)
  const n = end - start
  if (n > maxWorkingBytes / 33) throw limitExceeded('Spectrum exceeds maxWorkingBytes')
  const coordinates = new Float64Array(n),
    widths = new Float64Array(n),
    areas = new Float64Array(n),
    values = new Float64Array(n),
    mask = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const { center, width, frame } = await readChannel(cube, start + i, region, options.signal)
    coordinates[i] = center
    widths[i] = width
    if ('radius' in position) {
      const result = aperturePhotometry(frame, {
        x: x - region.x,
        y: y - region.y,
        radius: position.radius,
      })
      values[i] = result.flux
      areas[i] = result.area
    } else {
      const value = frame.data[0] ?? NaN
      const valid = frame.mask?.[0] !== 0 && Number.isFinite(value)
      values[i] = valid ? value : NaN
      areas[i] = valid ? 1 : 0
    }
    mask[i] = Number.isFinite(values[i]) ? 1 : 0
  }
  return {
    unit: cube.unit,
    ...(cube.intensityUnit ? { intensityUnit: cube.intensityUnit } : {}),
    coordinates,
    widths,
    areas,
    values,
    mask,
  }
}

export interface MomentMap extends AstroFrame {
  readonly data: Float64Array
  readonly mask: Uint8Array
}

export interface CubeMoments {
  readonly region: AstroRegion
  readonly unit: string
  readonly intensityUnit?: string
  readonly moment0: MomentMap
  readonly moment1: MomentMap
  readonly moment2: MomentMap
  readonly mean: MomentMap
  readonly coverage: Uint32Array
}

/** One pass, constant storage in channel count. Integrates a rectangular spectral slab.
 * Moment 2 is the intensity-weighted central second moment, not its square root.
 */
export async function spectralMoments(
  cube: SpectralCube,
  options: ChannelSelection & { region?: AstroRegion } = {},
): Promise<CubeMoments> {
  const { start, end, maxWorkingBytes } = selection(cube, options)
  const region = options.region ?? { x: 0, y: 0, width: cube.width, height: cube.height }
  validateAstroRegion(region, cube.width, cube.height)
  const { width, height } = region
  const n = width * height
  if (n > maxWorkingBytes / 40)
    throw limitExceeded('Spectral maps exceed maxWorkingBytes. Request a smaller region.')
  const map = () => ({ width, height, data: new Float64Array(n), mask: new Uint8Array(n) })
  const moment0 = map(),
    moment1 = map(),
    moment2 = map(),
    mean = map(),
    coverage = new Uint32Array(n)
  const a = moment0.data,
    b = moment1.data,
    c = moment2.data,
    m = mean.data
  // Keep a running centroid relative to the first channel and a weighted
  // central sum of squares. Each pixel can start on a different channel.
  const cancellation = Math.sqrt(Number.EPSILON)
  let origin = 0
  let previousCenter = 0
  for (let i = start; i < end; i++) {
    const { center, width: delta, frame } = await readChannel(cube, i, region, options.signal)
    if (i === start) origin = center
    const d = center - origin
    const offset = previousCenter - center
    for (let j = 0; j < n; j++) {
      const value = frame.data[j] ?? NaN
      let amount = 0
      if (frame.mask?.[j] !== 0 && Number.isFinite(value)) {
        amount = value * delta
        m[j] = (m[j] ?? 0) + value
        coverage[j] = (coverage[j] ?? 0) + 1
      }
      const raw = moment2.mask[j]
      if (amount === 0 && !raw) continue
      const previous = a[j] ?? 0
      const total = previous + amount
      const location = b[j] ?? 0
      a[j] = total
      // Signed weights can leave the centroid undefined or badly conditioned.
      // Flag raw moments about the latest channel until the sum recovers.
      // Translating these even across gaps avoids squaring a large frequency
      // offset relative to a distant, possibly empty, first channel.
      const cancelled = Math.abs(total) <= cancellation * Math.abs(amount)
      if (raw || cancelled) {
        // When an empty channel is farther away than the signed centroid,
        // centering directly avoids subtracting two large squared offsets.
        if (amount === 0 && Math.abs(previous * offset) > Math.abs(location)) {
          const shift = location / previous
          b[j] = previousCenter - origin + shift
          c[j] = (c[j] ?? 0) - location * shift
          moment2.mask[j] = 0
          continue
        }
        const first = raw ? location + previous * offset : previous * (location - d)
        const second = (c[j] ?? 0) + (raw ? (location + first) * offset : first * (location - d))
        if (cancelled || amount === 0) {
          b[j] = first
          c[j] = second
          moment2.mask[j] = 1
        } else {
          const shift = first / total
          b[j] = d + shift
          c[j] = second - first * shift
          moment2.mask[j] = 0
        }
      } else if (previous === 0) {
        b[j] = d
      } else {
        const distance = d - location
        b[j] = location + (amount / total) * distance
        c[j] = (c[j] ?? 0) + (previous / total) * amount * distance * distance
      }
    }
    previousCenter = center
  }
  for (let j = 0; j < n; j++) {
    const sum = a[j] ?? 0,
      count = coverage[j] ?? 0
    if (sum === 0) b[j] = c[j] = NaN
    else {
      const raw = moment2.mask[j]
      const shift = (b[j] ?? 0) / (raw ? sum : 1)
      b[j] = (raw ? previousCenter : origin) + shift
      c[j] = (c[j] ?? 0) / sum - (raw ? shift * shift : 0)
    }
    m[j] = (m[j] ?? 0) / count
    if (!count || !Number.isFinite(sum)) a[j] = b[j] = c[j] = NaN
  }
  for (const result of [moment0, moment1, moment2, mean]) {
    for (let i = 0; i < n; i++) {
      const valid = Number.isFinite(result.data[i])
      result.mask[i] = valid ? 1 : 0
      if (!valid) result.data[i] = NaN
    }
  }
  return {
    region,
    unit: cube.unit,
    ...(cube.intensityUnit ? { intensityUnit: cube.intensityUnit } : {}),
    moment0,
    moment1,
    moment2,
    mean,
    coverage,
  }
}
