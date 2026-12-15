import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import {
  admitRasterAllocation,
  type RasterOperationLimits,
  resolveRasterOperationLimits,
} from '../../analysis/raster-contracts.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  type AstroFrame,
  type AstroRegion,
  type AstroSource,
  asAstroSource,
  validateAstroRegion,
} from './frame.ts'
import { SkyOverlap } from './reproject-area.ts'
import { interpolate } from './reproject-interpolate.ts'
import { type CelestialWcs, convertCelestial, WcsDomainError } from './wcs.ts'
import { skyGridKeys } from './wcs-sphere.ts'

export interface SkyObservation {
  readonly source: AstroFrame | AstroSource
  readonly wcs: CelestialWcs
}

export interface SkyGrid {
  readonly width: number
  readonly height: number
  readonly wcs: CelestialWcs
}

export interface SkyReprojectionOptions extends AbortOptions {
  /** Defaults to bilinear. Area requires two undistorted TAN grids. */
  readonly method?: 'nearest' | 'bilinear' | 'bicubic' | 'area'
  /** Defaults to surface brightness. Integrated flux requires area and a single input. */
  readonly quantity?: 'surface-brightness' | 'integrated-flux'
  /** A window in absolute output coordinates. Defaults to the whole target grid. */
  readonly region?: AstroRegion
  readonly limits?: Pick<
    RasterOperationLimits,
    'maxTilePixels' | 'maxInputs' | 'maxOutputBytes' | 'maxWorkingBytes'
  > & {
    /** Maximum number of source pixels in a single read. Defaults to 262144. */
    readonly maxSourcePixels?: number
  }
}

export interface ReprojectedSky extends AstroFrame {
  readonly data: Float64Array
  readonly mask: Uint8Array
  /** Valid solid-angle fraction for area, valid interpolation support otherwise.
   * For mosaics, sum of the individual footprints, which can exceed one. */
  readonly footprint: Float64Array
}

export interface SkyMosaic extends ReprojectedSky {
  /** Sum of exposure weights times valid footprints. */
  readonly weights: Float64Array
}

type WeightedObservation = SkyObservation & { readonly weight?: number }
type Method = NonNullable<SkyReprojectionOptions['method']>
const blockSize = 64

/** Reproject a scalar plane into the target WCS. Samples outside the source
 * have mask zero, zero footprint and NaN data. */
export const reprojectSky = async (
  observation: SkyObservation,
  target: SkyGrid,
  options: SkyReprojectionOptions = {},
): Promise<ReprojectedSky> => project([observation], target, options, false)

/** Average measurements of the same surface brightness on a common grid.
 * Weights are positive scalars, for example inverse variances. */
export const mosaicSky = async (
  observations: readonly WeightedObservation[],
  target: SkyGrid,
  options: SkyReprojectionOptions = {},
): Promise<SkyMosaic> => project(observations, target, options, true)

async function project(
  observations: readonly WeightedObservation[],
  target: SkyGrid,
  options: SkyReprojectionOptions,
  mosaic: true,
): Promise<SkyMosaic>
async function project(
  observations: readonly WeightedObservation[],
  target: SkyGrid,
  options: SkyReprojectionOptions,
  mosaic: false,
): Promise<ReprojectedSky>
async function project(
  observations: readonly WeightedObservation[],
  target: SkyGrid,
  options: SkyReprojectionOptions,
  mosaic: boolean,
): Promise<ReprojectedSky> {
  const { signal, method = 'bilinear', quantity = 'surface-brightness' } = options
  throwIfAborted(signal)
  if (method !== 'nearest' && method !== 'bilinear' && method !== 'bicubic' && method !== 'area')
    throw invalidInput('Unknown sky resampling method')
  if (quantity !== 'surface-brightness' && quantity !== 'integrated-flux')
    throw invalidInput('Unknown sky measurement quantity')
  if (quantity === 'integrated-flux' && (method !== 'area' || mosaic))
    throw unsupportedOperation('Integrated flux requires single-image area reprojection')
  const region = options.region ?? { x: 0, y: 0, width: target.width, height: target.height }
  validateAstroRegion(region, target.width, target.height)
  const limits = resolveRasterOperationLimits(options.limits)
  if (!observations.length) throw invalidInput('At least one sky observation is required')
  if (observations.length > limits.maxInputs) throw limitExceeded('Sky mosaic exceeds maxInputs')
  const maxSourcePixels = options.limits?.maxSourcePixels ?? 262_144
  if (!Number.isSafeInteger(maxSourcePixels) || maxSourcePixels < 1)
    throw invalidInput('Invalid maxSourcePixels')
  const { width, height } = region
  const size = width * height
  const vertices = (Math.min(blockSize, width) + 1) * (Math.min(blockSize, height) + 1)
  // Float64 science + footprint + optional weights, plus one mask byte.
  // Reserve space for the mapped grid and small polygon/interpolation buffers.
  const { peakWorkingBytes } = admitRasterAllocation(
    region,
    'uint8',
    mosaic ? 25 : 17,
    limits,
    vertices * 16 + 1024,
  )
  const maxWindow = Math.min(
    maxSourcePixels,
    Math.floor((limits.maxWorkingBytes - peakWorkingBytes) / 9),
  )
  if (maxWindow < 1) throw limitExceeded('Sky source window exceeds maxWorkingBytes')

  const data = new Float64Array(size).fill(NaN)
  const mask = new Uint8Array(size)
  const footprint = new Float64Array(size)
  const weights = mosaic ? new Float64Array(size) : undefined
  const coords = new Float64Array(vertices * 2)
  const sample = { value: 0, footprint: 0 }

  for (const observation of observations) {
    throwIfAborted(signal)
    const weight = weights ? (observation.weight ?? 1) : 1
    if (!Number.isFinite(weight) || weight <= 0)
      throw invalidInput('Sky mosaic weight must be positive and finite')
    const source = asAstroSource(observation.source)
    const overlap =
      method === 'area'
        ? new SkyOverlap(observation.wcs, target.wcs, quantity === 'integrated-flux')
        : undefined
    const result = overlap ?? sample
    const interpolation = method === 'area' ? undefined : method
    const readBlock = async (block: AstroRegion): Promise<void> => {
      throwIfAborted(signal)
      const window = mapGrid(block, coords, method, target.wcs, observation.wcs, source)
      if (!window) return
      // Wraps and large scale changes can make a small target span a huge
      // source window. Bisect it before asking the reader for any samples.
      if (window.width > maxWindow / window.height) {
        if (block.width === 1 && block.height === 1)
          throw limitExceeded('One sky pixel exceeds the source window budget')
        if (block.width >= block.height) {
          const split = Math.floor(block.width / 2)
          await readBlock({ ...block, width: split })
          await readBlock({ ...block, x: block.x + split, width: block.width - split })
        } else {
          const split = Math.floor(block.height / 2)
          await readBlock({ ...block, height: split })
          await readBlock({ ...block, y: block.y + split, height: block.height - split })
        }
        return
      }
      const frame = await source.read(window, signal)
      const stride = 2 * (block.width + (overlap ? 1 : 0))
      for (let row = 0; row < block.height; row++) {
        throwIfAborted(signal)
        let out = (block.y + row - region.y) * width + block.x - region.x
        for (let col = 0; col < block.width; col++, out++) {
          const index = row * stride + col * 2
          if (overlap) {
            overlap.sample(frame, window, coords, index, stride, signal)
          } else if (interpolation) {
            const x = coords[index] ?? NaN
            if (!Number.isFinite(x)) continue
            interpolate(
              frame,
              x - window.x,
              (coords[index + 1] ?? NaN) - window.y,
              interpolation,
              sample,
            )
          }
          if (result.footprint === 0) continue
          if (!Number.isFinite(result.value)) throw invalidInput('Sky resampling overflow')
          if (weights) {
            const contribution = weight * result.footprint
            const previous = weights[out] ?? 0
            const total = previous + contribution
            if (!(contribution > 0) || !Number.isFinite(total))
              throw invalidInput('Sky weight outside numeric range')
            data[out] =
              previous === 0
                ? result.value
                : (data[out] ?? NaN) * (previous / total) + result.value * (contribution / total)
            if (!Number.isFinite(data[out])) throw invalidInput('Sky mosaic overflow')
            weights[out] = total
          } else {
            data[out] = result.value
          }
          mask[out] = 1
          footprint[out] = (footprint[out] ?? 0) + result.footprint
        }
      }
    }

    for (let y = 0; y < height; y += blockSize) {
      for (let x = 0; x < width; x += blockSize) {
        await readBlock({
          x: x + region.x,
          y: y + region.y,
          width: Math.min(width - x, blockSize),
          height: Math.min(height - y, blockSize),
        })
      }
    }
  }
  return { width, height, data, mask, footprint, ...(weights ? { weights } : {}) }
}

// A shared tangent point, frame and pole make the inter-grid transform
// affine. In particular, preserve exact pixel centres and boundaries when
// two independent headers describe the same grid. Round-tripping through
// spherical coordinates can otherwise leak valid neighbors into mask holes.
const tangentMap = (source: CelestialWcs, target: CelestialWcs) => {
  const a = source.tangentPlane
  const b = target.tangentPlane
  if (
    !a ||
    !b ||
    source.frame !== target.frame ||
    a.lon !== b.lon ||
    a.lat !== b.lat ||
    a.lonPole !== b.lonPole
  )
    return
  const det = a.xx * a.yy - a.xy * a.yx
  const xx = (a.yy * b.xx - a.xy * b.yx) / det
  const xy = (a.yy * b.xy - a.xy * b.yy) / det
  const yx = (a.xx * b.yx - a.yx * b.xx) / det
  const yy = (a.xx * b.yy - a.yx * b.xy) / det
  return {
    xx,
    xy,
    yx,
    yy,
    x: a.crpixX - (xx * b.crpixX + xy * b.crpixY),
    y: a.crpixY - (yx * b.crpixX + yy * b.crpixY),
  }
}

// Cache every transformed centre or corner. A four-corner bounding box alone
// misses curved edges and discontinuities on non-gnomonic sky projections.
const mapGrid = (
  block: AstroRegion,
  coords: Float64Array,
  method: Method,
  target: CelestialWcs,
  source: CelestialWcs,
  grid: AstroSource,
): AstroRegion | undefined => {
  const affine = tangentMap(source, target)
  const key = skyGridKeys.get(source)
  const sameGrid = source === target || (key !== undefined && key === skyGridKeys.get(target))
  const area = method === 'area'
  const extra = area ? 1 : 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let n = 0
  let outside = false
  for (let j = 0; j < block.height + extra; j++) {
    for (let i = 0; i < block.width + extra; i++, n += 2) {
      let x = block.x + i - extra * 0.5
      let y = block.y + j - extra * 0.5
      if (affine) {
        const dx = affine.xx * x + affine.xy * y + affine.x
        y = affine.yx * x + affine.yy * y + affine.y
        x = dx
      } else {
        try {
          // Even identical SIN and all-sky grids can contain projection gaps.
          const sky = target.pixelToSky(x, y)
          if (!sameGrid) {
            const native =
              source.frame === target.frame
                ? sky
                : convertCelestial(sky.lon, sky.lat, target.frame, source.frame)
            const pixel = source.skyToPixel(native.lon, native.lat)
            x = pixel.x
            y = pixel.y
          }
        } catch (error) {
          if (!(error instanceof WcsDomainError)) throw error
          outside = true
          coords[n] = NaN
          continue
        }
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw invalidInput('Nonfinite WCS result')
      if (!area && (x < -0.5 || y < -0.5 || x >= grid.width - 0.5 || y >= grid.height - 0.5)) {
        coords[n] = NaN
        continue
      }
      coords[n] = x
      coords[n + 1] = y
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  if (minX === Infinity) return
  if (area && outside) throw unsupportedOperation('TAN pixel crosses the source tangent horizon')
  const halo = method === 'bicubic' ? 1 : 0
  const point = method === 'nearest'
  const x = Math.max(0, Math.floor(minX + (area || point ? 0.5 : 0)) - halo)
  const y = Math.max(0, Math.floor(minY + (area || point ? 0.5 : 0)) - halo)
  const right = Math.min(
    grid.width,
    area ? Math.ceil(maxX + 0.5) : point ? Math.floor(maxX + 0.5) + 1 : Math.ceil(maxX) + 1 + halo,
  )
  const bottom = Math.min(
    grid.height,
    area ? Math.ceil(maxY + 0.5) : point ? Math.floor(maxY + 0.5) + 1 : Math.ceil(maxY) + 1 + halo,
  )
  if (x >= right || y >= bottom) return
  return { x, y, width: right - x, height: bottom - y }
}
