import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { finite, readWcsHeader, type WcsHeader } from './wcs-header.ts'

/** Frequency, vacuum wavelength, radio, optical or apparent radial velocity. */
export type SpectralType = 'FREQ' | 'WAVE' | 'VRAD' | 'VOPT' | 'VELO'

export interface SpectralAxis {
  readonly type: SpectralType
  readonly unit: string
  /** Multiply a native value by this factor to obtain Hz, m or m/s. */
  readonly siScale: number
  /** Signed coordinate increment per channel in CUNIT. */
  readonly step: number
  readonly restFrequencyHz?: number
  readonly referenceFrame?: string
  pixelToWorld(index: number): number
  worldToPixel(value: number): number
}

const c = 299_792_458
const positive = (value: number, label: string) => {
  if (finite(value, label) <= 0) throw invalidInput(`FITS ${label} must be positive`)
  return value
}
const velocity = (type: SpectralType) => type === 'VRAD' || type === 'VOPT' || type === 'VELO'

const frequencyRatio = (value: number, type: SpectralType) => {
  const beta = value / c
  if (type === 'VRAD') return positive(1 - beta, 'radio frequency ratio')
  if (type === 'VOPT') return 1 / positive(1 + beta, 'optical wavelength ratio')
  if (Math.abs(beta) >= 1) throw invalidInput('Radial velocity must be below light speed')
  return Math.sqrt((1 - beta) / (1 + beta))
}

/**
 * Spectral WCS paper III, Tables 3 and 4. Input and output are SI (Hz, m,
 * m/s). Velocity conversions require a rest frequency unless both operands
 * are velocities. No observer motion or spectral frame correction.
 */
export const convertSpectral = (
  value: number,
  from: SpectralType,
  to: SpectralType,
  restFrequencyHz?: number,
): number => {
  finite(value, 'spectral coordinate')
  if (
    (!velocity(from) && from !== 'WAVE' && from !== 'FREQ') ||
    (!velocity(to) && to !== 'WAVE' && to !== 'FREQ')
  )
    throw unsupportedOperation('Unsupported FITS spectral conversion')
  const rest =
    velocity(from) === velocity(to)
      ? 1
      : positive(finite(restFrequencyHz, 'rest frequency (Hz)'), 'rest frequency')
  const frequency = positive(
    velocity(from) ? rest * frequencyRatio(value, from) : from === 'FREQ' ? value : c / value,
    'frequency',
  )
  if (from === to) return value
  if (to === 'FREQ') return frequency
  if (to === 'WAVE') return positive(c / frequency, 'vacuum wavelength')
  const ratio = positive(frequency / rest, 'frequency ratio')
  if (to === 'VRAD') return finite(c * ((rest - frequency) / rest), 'radio velocity')
  if (to === 'VOPT') return finite(c * ((rest - frequency) / frequency), 'optical velocity')
  const r = Math.min(ratio, 1 / ratio)
  return finite((c * Math.sign(1 - ratio) * (1 - r) * (1 + r)) / (1 + r * r), 'radial velocity')
}

const units = (type: SpectralType): ReadonlyMap<string, number> => {
  if (type === 'FREQ')
    return new Map([
      ['Hz', 1],
      ['kHz', 1e3],
      ['MHz', 1e6],
      ['GHz', 1e9],
      ['THz', 1e12],
    ])
  if (type === 'WAVE')
    return new Map([
      ['m', 1],
      ['cm', 1e-2],
      ['mm', 1e-3],
      ['um', 1e-6],
      ['nm', 1e-9],
      ['Angstrom', 1e-10],
    ])
  return new Map([
    ['m/s', 1],
    ['km/s', 1e3],
    ['m s-1', 1],
    ['km s-1', 1e3],
  ])
}

/** Read one separable linear FITS spectral axis. The axis number is one-based.
 * Pixel coordinates, including fractional channels, are zero-based.
 */
export const createSpectralAxis = (header: WcsHeader, axis = 3): SpectralAxis => {
  if (!Number.isInteger(axis) || axis < 1 || axis > 999)
    throw invalidInput('Invalid FITS spectral axis')
  const { number, string, values, matrix, axes } = readWcsHeader(header, (index) => index === axis)
  if (axis > axes) throw invalidInput('Spectral axis outside FITS WCSAXES')
  const type = string(`CTYPE${axis}`)
  if (type !== 'WAVE' && type !== 'FREQ' && type !== 'VRAD' && type !== 'VOPT' && type !== 'VELO')
    throw unsupportedOperation(`Unsupported FITS spectral axis ${type}`)
  for (const key of values.keys()) {
    if (key.startsWith(`PV${axis}_`) || key.startsWith(`PS${axis}_`) || key === `CROTA${axis}`)
      throw unsupportedOperation(`Unsupported spectral parameter ${key}`)
  }
  const unit = string(`CUNIT${axis}`, type === 'FREQ' ? 'Hz' : type === 'WAVE' ? 'm' : 'm/s')
  const siScale = units(type).get(unit)
  if (siScale === undefined) throw unsupportedOperation(`Unsupported FITS ${type} unit ${unit}`)
  const reference = number(`CRVAL${axis}`)
  const origin = number(`CRPIX${axis}`) - 1
  const step = finite(matrix(axis, axis), 'spectral step')
  if (step === 0) throw invalidInput('Zero FITS spectral step')
  let restFrequencyHz: number | undefined
  for (const key of ['RESTFRQ', 'RESTFREQ', 'RESTWAV']) {
    if (!values.has(key)) continue
    const value = positive(number(key), key)
    const hz = key === 'RESTWAV' ? positive(c / value, 'rest frequency') : value
    if (restFrequencyHz === undefined) restFrequencyHz = hz
    else if (Math.abs(restFrequencyHz - hz) > hz * 1e-8)
      throw invalidInput('Inconsistent FITS rest frequencies')
  }
  return Object.freeze({
    type,
    unit,
    step,
    siScale,
    ...(restFrequencyHz === undefined ? {} : { restFrequencyHz }),
    ...(values.has('SPECSYS') ? { referenceFrame: string('SPECSYS') } : {}),
    pixelToWorld(index: number) {
      return finite(reference + (finite(index, 'channel') - origin) * step, 'spectral coordinate')
    },
    worldToPixel(value: number) {
      return finite(origin + (finite(value, 'spectral coordinate') - reference) / step, 'channel')
    },
  })
}
