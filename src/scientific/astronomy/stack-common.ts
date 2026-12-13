import { invalidInput } from '../../errors.ts'
import { type AstroFrame, validateAstroFrame } from './frame.ts'

export const positiveInteger = (
  value: number,
  name: string,
  maximum = Number.MAX_SAFE_INTEGER,
): number => {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
    throw invalidInput(`${name} must be a positive integer no larger than ${maximum}`)
  return value
}

export const positiveValue = (value: number, name: string): number => {
  if (!Number.isFinite(value) || value <= 0)
    throw invalidInput(`${name} must be finite and positive`)
  return value
}

export const checkShape = (frame: AstroFrame, size: Pick<AstroFrame, 'width' | 'height'>): void => {
  validateAstroFrame(frame)
  if (frame.width !== size.width || frame.height !== size.height)
    throw invalidInput('Astronomical frame dimensions do not match')
}

export const validSample = (frame: AstroFrame, i: number): boolean =>
  frame.mask?.[i] !== 0 && Number.isFinite(frame.data[i])

/** Avoid overflow when averaging the middle two values. */
export const middle = (sorted: Float64Array, n: number): number => {
  const i = Math.floor(n / 2)
  const upper = sorted[i] ?? Number.NaN
  if (n % 2 !== 0) return upper
  const lower = sorted[i - 1] ?? Number.NaN
  const sum = lower + upper
  return Number.isFinite(sum) ? sum / 2 : lower / 2 + upper / 2
}
