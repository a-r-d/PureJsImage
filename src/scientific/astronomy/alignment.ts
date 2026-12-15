import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput } from '../../errors.ts'
import { type AstroFrame, type AstroSource, asAstroSource } from './frame.ts'
import {
  alignedSource,
  registerStars,
  type StarPosition,
  type StarRegistration,
} from './registration.ts'
import { reprojectSky } from './reproject.ts'
import { type CelestialWcs, convertCelestial, WcsDomainError } from './wcs.ts'

export interface AlignmentInput {
  readonly source: AstroSource | AstroFrame
  /** Brightest first, in full-image pixel coordinates. At most 128 are used. */
  readonly stars: readonly StarPosition[]
  readonly wcs?: CelestialWcs
}

export interface ExposureAlignment {
  readonly source: AstroSource
  readonly method: 'wcs' | 'translation' | 'similarity' | 'unchanged'
  /** Checks use overlapping moving stars for WCS, or stars withheld from the fit. */
  readonly checked: number
  readonly matches: number
  readonly rms: number
  readonly registration?: StarRegistration
}

// Compare candidates on the same moving stars. Count unmatched stars as one
// pixel of error so a fit cannot win just by dropping difficult matches.
function assess(
  points: readonly StarPosition[],
  targets: readonly StarPosition[],
  used = new Uint8Array(targets.length),
) {
  let squared = 0,
    matches = 0
  for (const point of points) {
    let best = -1,
      distance = 1
    for (const [j, target] of targets.entries()) {
      if (used[j]) continue
      const d = (point.x - target.x) ** 2 + (point.y - target.y) ** 2
      if (d <= distance) {
        distance = d
        best = j
      }
    }
    if (best < 0) continue
    used[best] = 1
    matches++
    squared += distance
  }
  if (matches < Math.max(3, Math.ceil(points.length * 0.2))) return
  return {
    matches,
    rms: Math.sqrt(squared / matches),
    loss: (squared + points.length - matches) / points.length,
  }
}

function catalog(stars: readonly StarPosition[]) {
  const list = stars.slice(0, 128)
  for (const star of list)
    if (
      !star ||
      !Number.isFinite(star.x) ||
      !Number.isFinite(star.y) ||
      Math.max(Math.abs(star.x), Math.abs(star.y)) > 1e12
    )
      throw invalidInput('Invalid alignment catalog')
  return list
}

/** Prefer the declared sky grids. Refuse inconsistent grids rather than silently
 * replacing them with a fitted transform. Without a pair of WCS solutions,
 * reserve one third of the moving catalog to check translation and similarity. */
export function autoAlignExposure(
  moving: AlignmentInput,
  reference: AlignmentInput,
  options: AbortOptions = {},
): ExposureAlignment {
  throwIfAborted(options.signal)
  const input = asAstroSource(moving.source)
  const { width, height } = asAstroSource(reference.source)
  const stars = catalog(moving.stars),
    targets = catalog(reference.stars)
  const from = moving.wcs,
    to = reference.wcs
  if (from && to) {
    const predicted = []
    for (const star of stars) {
      try {
        const sky = from.pixelToSky(star.x, star.y)
        const { lon, lat } = convertCelestial(sky.lon, sky.lat, from.frame, to.frame)
        const p = to.skyToPixel(lon, lat)
        if (p.x >= -0.5 && p.y >= -0.5 && p.x < width - 0.5 && p.y < height - 0.5) predicted.push(p)
      } catch (error) {
        if (!(error instanceof WcsDomainError)) throw error
      }
    }
    const score = assess(predicted, targets)
    if (!score)
      throw invalidInput(
        'Too few stars agree with the FITS sky coordinates. Check the field and WCS.',
      )
    return {
      method: 'wcs',
      checked: predicted.length,
      matches: score.matches,
      rms: score.rms,
      source: {
        width,
        height,
        read(region, signal) {
          return reprojectSky(
            { source: input, wcs: from },
            { width, height, wcs: to },
            { region, ...(signal ? { signal } : {}) },
          )
        },
      },
    }
  }
  const split = Math.floor((stars.length * 2) / 3)
  const training = stars.slice(0, split),
    checks = stars.slice(split)
  if (training.length < 4 || checks.length < 3)
    throw invalidInput('Too few stars to check the alignment independently.')
  let result: ExposureAlignment | undefined
  // Reserve the training matches even when checking the unchanged grid.
  const used = new Uint8Array(targets.length)
  const baseline =
    input.width === width && input.height === height && assess(training, targets, used)
      ? assess(checks, targets, used)
      : undefined
  let loss = baseline?.loss ?? Infinity
  if (baseline)
    result = {
      source: input,
      method: 'unchanged',
      checked: checks.length,
      matches: baseline.matches,
      rms: baseline.rms,
    }
  for (const model of ['translation', 'similarity'] as const) {
    let registration: StarRegistration
    try {
      registration = registerStars(training, targets, { ...options, model, tolerance: 1 })
    } catch (error) {
      if (error instanceof ImageError && error.code === 'INVALID_INPUT') continue
      throw error
    }
    const { a, b, c, d, tx, ty } = registration.transform
    const projected = checks.map(({ x, y }) => ({ x: a * x + b * y + tx, y: c * x + d * y + ty }))
    used.fill(0)
    for (const pair of registration.matches) used[pair.reference] = 1
    const score = assess(projected, targets, used)
    // Prefer the simpler model for differences below 0.01 squared pixel per star.
    if (!score || score.loss + 0.01 >= loss) continue
    loss = score.loss
    result = {
      source: alignedSource(input, registration.transform, { width, height }),
      method: model,
      registration,
      checked: checks.length,
      matches: score.matches,
      rms: score.rms,
    }
  }
  if (!result) throw invalidInput('No alignment passed the independent star check.')
  return result
}
