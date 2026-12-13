import { throwIfAborted } from '../../abort.ts'
import {
  admitRasterAllocation,
  type RasterOperationLimits,
} from '../../analysis/raster-contracts.ts'
import { invalidInput } from '../../errors.ts'
import { type AstroFrame, type AstroSource, asAstroSource, validateAstroRegion } from './frame.ts'
import type { StarTransform } from './registration.ts'
import { interpolate } from './reproject-interpolate.ts'

/** Inverse mapped surface brightness on the reference pixel grid.
 * Nonzero interpolation weights must all have valid support.
 */
export function alignedSource(
  input: AstroSource | AstroFrame,
  transform: StarTransform,
  reference: Pick<AstroFrame, 'width' | 'height'>,
  options: {
    readonly method?: 'nearest' | 'bilinear'
    readonly limits?: Pick<
      RasterOperationLimits,
      'maxTilePixels' | 'maxOutputBytes' | 'maxWorkingBytes'
    >
  } = {},
): AstroSource {
  const source = asAstroSource(input)
  const { width, height } = reference
  validateAstroRegion({ x: 0, y: 0, width, height }, width, height)
  const { a, b, c, d, tx, ty } = transform
  const det = a * d - b * c
  if (
    ![a, b, c, d, tx, ty, det].every(Number.isFinite) ||
    Math.abs(det) <= 1e-12 * (a * a + b * b + c * c + d * d)
  )
    throw invalidInput('Invalid or singular registration transform')
  const method = options.method ?? 'bilinear'
  if (method !== 'nearest' && method !== 'bilinear')
    throw invalidInput('Invalid alignment resampling method')
  const xx = d / det,
    xy = -b / det,
    yx = -c / det,
    yy = a / det
  return {
    width,
    height,
    async read(region, signal) {
      throwIfAborted(signal)
      validateAstroRegion(region, width, height)
      const x0 = region.x - tx,
        y0 = region.y - ty
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity
      for (const x of [x0, x0 + region.width - 1])
        for (const y of [y0, y0 + region.height - 1]) {
          const u = xx * x + xy * y,
            v = yx * x + yy * y
          if (!Number.isFinite(u) || !Number.isFinite(v))
            throw invalidInput('Registration coordinates exceed numeric range')
          minX = Math.min(minX, u)
          minY = Math.min(minY, v)
          maxX = Math.max(maxX, u)
          maxY = Math.max(maxY, v)
        }
      const left = Math.max(0, Math.floor(minX)),
        top = Math.max(0, Math.floor(minY))
      const w = Math.max(0, Math.min(source.width, Math.ceil(maxX) + 1) - left)
      const h = Math.max(0, Math.min(source.height, Math.ceil(maxY) + 1) - top)
      admitRasterAllocation(region, 'uint8', 9, options.limits, w * h * 9)
      const data = new Float64Array(region.width * region.height).fill(Number.NaN)
      const mask = new Uint8Array(data.length)
      const output = { width: region.width, height: region.height, data, mask }
      if (!w || !h) return output
      const block = await source.read({ x: left, y: top, width: w, height: h }, signal)
      const sample = { value: 0, footprint: 0 }
      let i = 0
      for (let row = 0; row < region.height; row++) {
        const y = y0 + row
        for (let col = 0; col < region.width; col++, i++) {
          const x = x0 + col
          const u = xx * x + xy * y - left,
            v = yx * x + yy * y - top
          if (u < -0.5 || v < -0.5 || u >= w - 0.5 || v >= h - 0.5) continue
          interpolate(block, u, v, method, sample)
          if (sample.footprint >= 1 - 1e-12 && Number.isFinite(sample.value)) {
            data[i] = sample.value
            mask[i] = 1
          }
        }
      }
      return output
    },
  }
}
