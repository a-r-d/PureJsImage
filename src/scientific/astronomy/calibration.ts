import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../../limits.ts'
import {
  type AstroFrame,
  type AstroSource,
  asAstroSource,
  validateAstroFrame,
  validateAstroRegion,
} from './frame.ts'
import { checkShape, middle, positiveInteger, positiveValue, validSample } from './stack-common.ts'
import { type StackedFrame, type StackOptions, stackFrames } from './stack-tiles.ts'

type Input = AstroFrame | AstroSource

export interface CalibratedFrame extends AstroFrame {
  readonly data: Float64Array
  readonly mask: Uint8Array
}

export interface CalibrationOptions<T = AstroFrame> {
  readonly bias?: T
  /** Bias-subtracted dark at darkExposure. Omit both times only for equal exposures. */
  readonly dark?: T
  /** Relative sensitivity normalized to unity. */
  readonly flat?: T
  readonly exposure?: number
  readonly darkExposure?: number
  readonly normalizeExposure?: boolean
  /** A nonzero byte flags a defective pixel. */
  readonly badPixels?: Uint8Array
  /** Raw samples at or above this level are invalid. */
  readonly saturation?: number
}

const validateCalibration = (n: number, options: CalibrationOptions<Input>) => {
  const { exposure, dark, darkExposure, normalizeExposure, badPixels, saturation } = options
  if (exposure !== undefined) positiveValue(exposure, 'Exposure')
  if (darkExposure !== undefined) positiveValue(darkExposure, 'Dark exposure')
  if (normalizeExposure && exposure === undefined)
    throw invalidInput('Normalization needs an exposure')
  if (dark ? (exposure === undefined) !== (darkExposure === undefined) : darkExposure !== undefined)
    throw invalidInput('Supply both exposure times when scaling a dark')
  if (badPixels !== undefined && (!(badPixels instanceof Uint8Array) || badPixels.length !== n))
    throw invalidInput('Expected one bad-pixel byte per sample')
  if (saturation !== undefined && !Number.isFinite(saturation))
    throw invalidInput('Invalid saturation level')
}

const sample = (frame: AstroFrame | undefined, i: number, fallback: number): number => {
  if (!frame) return fallback
  return frame.mask?.[i] === 0 ? Number.NaN : (frame.data[i] ?? Number.NaN)
}

/** Subtract bias and exposure-scaled dark, then divide by normalized flat. */
export function calibrateFrame(
  frame: AstroFrame,
  options: CalibrationOptions & AbortOptions = {},
): CalibratedFrame {
  const { width, height } = frame
  const { bias, dark, flat, saturation, badPixels, signal } = options
  throwIfAborted(signal)
  validateAstroFrame(frame)
  validateImageDimensions(width, height, 1, defaultImageLimits, 9)
  for (const part of [bias, dark, flat]) if (part) checkShape(part, frame)
  validateCalibration(frame.data.length, options)
  const ratio = dark ? (options.exposure ?? 1) / (options.darkExposure ?? 1) : 1
  positiveValue(ratio, 'Exposure ratio')
  const seconds = options.normalizeExposure ? (options.exposure ?? 1) : 1
  const data = new Float64Array(width * height),
    mask = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++) {
    const raw = sample(frame, i, 0)
    const response = sample(flat, i, 1)
    const value =
      badPixels?.[i] ||
      raw >= (saturation ?? Infinity) ||
      response <= 0 ||
      !Number.isFinite(response)
        ? Number.NaN
        : (raw - sample(bias, i, 0) - ratio * sample(dark, i, 0)) / response / seconds
    if (Number.isFinite(value)) {
      data[i] = value
      mask[i] = 1
    } else data[i] = Number.NaN
  }
  return { width, height, data, mask }
}

/** Lazy calibration. Each input is read at the requested coordinates only. */
export function calibratedSource(
  input: Input,
  options: CalibrationOptions<Input> = {},
): AstroSource {
  const source = asAstroSource(input)
  const { width, height } = source
  validateCalibration(width * height, options)
  const { bias, dark, flat, badPixels, ...params } = options
  const adapt = (part?: Input) => {
    if (!part) return
    if (part.width !== width || part.height !== height)
      throw invalidInput('Calibration dimensions must match')
    return asAstroSource(part)
  }
  const biasSource = adapt(bias),
    darkSource = adapt(dark),
    flatSource = adapt(flat)
  const defects = badPixels ? asAstroSource({ width, height, data: badPixels }) : undefined
  return {
    width,
    height,
    async read(region, signal) {
      throwIfAborted(signal)
      validateAstroRegion(region, width, height)
      validateImageDimensions(region.width, region.height, 1, defaultImageLimits, 9)
      const raw = await source.read(region, signal)
      const flags = (await defects?.read(region, signal))?.data
      return calibrateFrame(raw, {
        ...params,
        ...(signal ? { signal } : {}),
        ...(flags instanceof Uint8Array ? { badPixels: flags } : {}),
        ...(biasSource ? { bias: await biasSource.read(region, signal) } : {}),
        ...(darkSource ? { dark: await darkSource.read(region, signal) } : {}),
        ...(flatSource ? { flat: await flatSource.read(region, signal) } : {}),
      })
    },
  }
}

/** Replace flagged hot or cold pixels with the median of their usable, unflagged neighbors.
 * Repairs never feed subsequent repairs. Masked inputs remain masked.
 */
export function correctBadPixels(
  frame: AstroFrame,
  badPixels: Uint8Array,
  options: AbortOptions = {},
): CalibratedFrame & { readonly repaired: Uint8Array } {
  const { width, height } = frame
  validateImageDimensions(width, height, 1, defaultImageLimits, 10)
  const corrected = calibrateFrame(frame, { badPixels, ...options })
  const repaired = new Uint8Array(width * height)
  const adjacent = new Float64Array(8)
  for (let i = 0; i < badPixels.length; i++) {
    if (!badPixels[i] || !validSample(frame, i)) continue
    const x = i % width,
      y = Math.floor(i / width)
    let n = 0
    for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
      for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
        const j = yy * width + xx
        if (!badPixels[j] && validSample(frame, j)) adjacent[n++] = frame.data[j] ?? 0
      }
    }
    if (n > 0) {
      adjacent.fill(Infinity, n)
      adjacent.sort()
      corrected.data[i] = middle(adjacent, n)
      corrected.mask[i] = 1
      repaired[i] = 1
    }
  }
  return { ...corrected, repaired }
}

export interface MasterOptions extends Omit<StackOptions, 'method' | 'weights'> {
  readonly method?: Exclude<StackOptions['method'], 'sum' | 'weighted-mean' | undefined>
  readonly saturation?: number
  readonly badPixels?: Uint8Array
}
export interface CalibrationExposure {
  readonly frame: Input
  readonly exposure: number
}

function masterOptions(options: MasterOptions, count: number) {
  throwIfAborted(options.signal)
  positiveInteger(count, 'Calibration exposure count', 100_000)
  const { saturation, badPixels, method = 'median', ...stack } = options
  if (!['mean', 'median', 'sigma-clipped', 'winsorized'].includes(method))
    throw invalidInput('Invalid master combination method')
  return {
    stack: { ...stack, method },
    reject: {
      ...(saturation === undefined ? {} : { saturation }),
      ...(badPixels ? { badPixels } : {}),
    },
  }
}

export const masterBias = async (
  inputs: readonly Input[],
  options: MasterOptions = {},
): Promise<StackedFrame> => {
  const { stack, reject } = masterOptions(options, inputs.length)
  return stackFrames(
    inputs.map((input) => calibratedSource(input, reject)),
    stack,
  )
}

/** Combine dark current in counts per unit exposure. Inputs must already be bias-free if bias is omitted. */
export const masterDark = async (
  inputs: readonly CalibrationExposure[],
  { bias, ...options }: MasterOptions & { readonly bias?: Input } = {},
): Promise<StackedFrame> => {
  const { stack, reject } = masterOptions(options, inputs.length)
  return stackFrames(
    inputs.map(({ frame, exposure }) =>
      calibratedSource(frame, {
        ...reject,
        ...(bias ? { bias } : {}),
        exposure,
        normalizeExposure: true,
      }),
    ),
    stack,
  )
}

// One pass over a flat for illumination. Re-read it lazily while combining.
async function flatMean(source: AstroSource, options: MasterOptions): Promise<number> {
  const { width, height } = source
  const perTile = positiveInteger(
    options.maxWorkingBytes ?? 32 * 1024 * 1024,
    'Stack working bytes',
  )
  const tile = Math.min(
    256,
    positiveInteger(options.tileSize ?? 256, 'Flat tile size'),
    Math.floor(Math.sqrt(perTile / 38)),
  )
  if (tile < 1) throw invalidInput('Flat working budget cannot hold one pixel')
  let count = 0,
    mean = 0
  for (let y = 0; y < height; y += tile) {
    for (let x = 0; x < width; x += tile) {
      const block = await source.read(
        { x, y, width: Math.min(tile, width - x), height: Math.min(tile, height - y) },
        options.signal,
      )
      for (let i = 0; i < block.data.length; i++) {
        const value = block.data[i] ?? 0
        if (validSample(block, i) && value > 0) mean += (value - mean) / ++count
      }
    }
  }
  return positiveValue(mean, 'Flat illumination')
}

/** Calibrate and normalize individual flats for unequal illumination, then normalize the combined response. */
export async function masterFlat(
  inputs: readonly CalibrationExposure[],
  {
    bias,
    darkRate,
    ...options
  }: MasterOptions & { readonly bias?: Input; readonly darkRate?: Input } = {},
): Promise<StackedFrame> {
  const { stack, reject } = masterOptions(options, inputs.length)
  const first = inputs[0]?.frame
  if (!first) throw invalidInput('No flat exposures supplied')
  const maxDecodedBytes = positiveInteger(
    options.maxOutputBytes ?? defaultImageLimits.maxDecodedBytes,
    'Stack output bytes',
  )
  validateImageDimensions(
    first.width,
    first.height,
    1,
    { ...defaultImageLimits, maxDecodedBytes },
    21,
  )
  const sources: AstroSource[] = []
  for (const { frame, exposure } of inputs) {
    if (frame.width !== first.width || frame.height !== first.height)
      throw invalidInput('Flat dimensions must match')
    const flat = calibratedSource(frame, {
      ...reject,
      ...(bias ? { bias } : {}),
      ...(darkRate ? { dark: darkRate, darkExposure: 1 } : {}),
      exposure,
    })
    const mean = await flatMean(flat, options)
    sources.push({
      width: flat.width,
      height: flat.height,
      async read(region, signal) {
        const block = await flat.read(region, signal)
        const data = new Float64Array(block.data.length)
        for (let i = 0; i < data.length; i++) {
          const value = block.data[i] ?? 0
          data[i] = value > 0 && validSample(block, i) ? value / mean : Number.NaN
        }
        return { width: block.width, height: block.height, data }
      },
    })
  }
  const result = await stackFrames(sources, stack)
  const mean = await flatMean(asAstroSource(result), options)
  for (let i = 0; i < result.data.length; i++) result.data[i] = (result.data[i] ?? 0) / mean
  return result
}
