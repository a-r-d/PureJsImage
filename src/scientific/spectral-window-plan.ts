import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import {
  arrayValue,
  finiteNumber,
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  onlyKeys,
  positiveInteger,
  recordValue,
  requiredString,
  resolveScientificAxisAtResolutionLevel,
  type ScientificPlaneReadRequest,
} from './dataset.ts'
import { isSignalAxis } from './spectral.ts'
import { maximumSpectrumReadBytes } from './spectrum-runs.ts'

export interface SpectralWindow {
  readonly name: string
  readonly from: number
  readonly to: number
  readonly reduction: 'sum' | 'mean' | 'integral'
}

export interface SpectralBackgroundCorrection {
  readonly name: string
  /** A sum window. */
  readonly peak: string
  /** An arithmetic mean window. Subtract one mean per peak channel. */
  readonly background: string
}

export interface SpectralRatio {
  readonly name: string
  readonly numerator: string
  readonly denominator: string
}

export interface SpectralWindowLimits {
  readonly maxOutputs?: number
  readonly maxSelectedChannels?: number
  /** Execution buffers. Reader internals, source backing stores and metadata are separate. */
  readonly maxWorkingBytes?: number
  /** Maximum native span, unpacked count interval or scalar plane request, before source buffering. */
  readonly maxReadBytes?: number
}

export interface SpectralWindowRequest {
  readonly spectralAxis: string
  /** Must match the calibrated axis exactly. No inferred units or conversions. */
  readonly unit: string
  readonly selection: Omit<ScientificPlaneReadRequest, 'signal'>
  readonly windows: readonly SpectralWindow[]
  readonly corrections?: readonly SpectralBackgroundCorrection[]
  readonly ratios?: readonly SpectralRatio[]
  /** Include the union of contributing samples in each output lease. */
  readonly retainSamples?: boolean
  readonly limits?: SpectralWindowLimits
}

export type SpectralWindowOutput = { readonly unit: string | null } & (
  | (SpectralWindow & { readonly kind: 'window'; readonly indices: readonly number[] })
  | (SpectralBackgroundCorrection & { readonly kind: 'correction'; readonly peakChannels: number })
  | (SpectralRatio & { readonly kind: 'ratio' })
)

function limits(value: unknown): Required<SpectralWindowLimits> {
  const input = value === undefined ? {} : recordValue(value, 'Spectral limits')
  onlyKeys(
    input,
    ['maxOutputs', 'maxSelectedChannels', 'maxWorkingBytes', 'maxReadBytes'],
    'Spectral limits',
  )
  const read = (key: keyof SpectralWindowLimits, fallback: number, maximum: number) => {
    const n = input[key] === undefined ? fallback : positiveInteger(input[key], key)
    if (n > maximum) throw limitExceeded(`${key} exceeds ${maximum}`)
    return n
  }
  return Object.freeze({
    maxOutputs: read('maxOutputs', 16, 32),
    maxSelectedChannels: read('maxSelectedChannels', 4096, 65536),
    maxWorkingBytes: read('maxWorkingBytes', 16 * 1024 * 1024, 128 * 1024 * 1024),
    maxReadBytes: read('maxReadBytes', maximumSpectrumReadBytes, maximumSpectrumReadBytes),
  })
}

function weighted(output: SpectralWindowOutput) {
  return output.kind === 'window' && output.reduction === 'integral' && output.indices.length > 1
}

/** Normalize unknown job input and resolve the calibrated centers without opening a source. */
export function resolveSpectralWindows(
  descriptor: NormalizedScientificDatasetDescriptor,
  value: unknown,
) {
  const input = recordValue(value, 'Spectral window request')
  onlyKeys(
    input,
    [
      'spectralAxis',
      'unit',
      'selection',
      'windows',
      'corrections',
      'ratios',
      'retainSamples',
      'limits',
    ],
    'Spectral window request',
  )
  if (descriptor.components.length !== 1 || !descriptor.capabilities.regionReads)
    throw unsupportedOperation('Spectral windows require single-component region reads')
  const spectralAxis = requiredString(input.spectralAxis, 'spectralAxis')
  const unit = requiredString(input.unit, 'Spectral unit')
  const region = recordValue(input.selection, 'Spectral selection')
  if ('signal' in region)
    throw invalidInput('Pass signal to read(), outside the spectral selection')
  const fixed = arrayValue(region.fixedIndices, 'Spectral fixedIndices')
  if (fixed.length > descriptor.axes.length) throw invalidInput('Too many fixed indices')
  const first = normalizeScientificPlaneReadRequest(descriptor, {
    ...region,
    fixedIndices: [...fixed, { axisId: spectralAxis, index: 0 }],
  })
  const selection = Object.freeze({
    ...first,
    fixedIndices: Object.freeze(first.fixedIndices.filter((item) => item.axisId !== spectralAxis)),
  })
  const axis = resolveScientificAxisAtResolutionLevel(
    descriptor,
    spectralAxis,
    selection.resolutionLevel,
  )
  const { coordinates } = axis
  if (!isSignalAxis(axis) || (coordinates.type !== 'linear' && coordinates.type !== 'lookup'))
    throw unsupportedOperation(
      `Axis ${spectralAxis} lacks numeric spectral calibration. Read raw indices with readPlane().`,
    )
  if (!axis.unit)
    throw unsupportedOperation(
      `Axis ${spectralAxis} has no calibrated unit. Read raw indices with readPlane().`,
    )
  if (axis.unit !== unit)
    throw invalidInput(`Axis ${spectralAxis} uses ${axis.unit}. Specify windows in that unit.`)
  if (axis.length > 1_000_000)
    throw limitExceeded('Spectral calibration exceeds 1,000,000 channels')
  if (input.retainSamples !== undefined && typeof input.retainSamples !== 'boolean')
    throw invalidInput('retainSamples must be boolean')
  const budget = limits(input.limits)
  const windows = arrayValue(input.windows, 'windows')
  const corrections =
    input.corrections === undefined ? [] : arrayValue(input.corrections, 'corrections')
  const ratios = input.ratios === undefined ? [] : arrayValue(input.ratios, 'ratios')
  if (!windows.length) throw invalidInput('Select at least one spectral window')
  if (windows.length + corrections.length + ratios.length > budget.maxOutputs)
    throw limitExceeded('Spectral products exceed maxOutputs')
  const names = new Set<string>()
  const nameOf = (value: unknown) => {
    const name = requiredString(value, 'Spectral product name')
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(name))
      throw invalidInput('Invalid spectral product name')
    if (names.has(name)) throw invalidInput(`Duplicate spectral product ${name}`)
    names.add(name)
    return name
  }
  const raw: (SpectralWindow & { indices: number[] })[] = []
  for (const entry of windows) {
    const w = recordValue(entry, 'Spectral window')
    onlyKeys(w, ['name', 'from', 'to', 'reduction'], 'Spectral window')
    const name = nameOf(w.name)
    const from = finiteNumber(w.from, 'Spectral window from')
    const to = finiteNumber(w.to, 'Spectral window to')
    const reduction = w.reduction
    if (from > to) throw invalidInput(`Spectral window ${name} requires from <= to`)
    if (reduction !== 'sum' && reduction !== 'mean' && reduction !== 'integral')
      throw invalidInput('Choose sum, mean or integral')
    raw.push({ name, from, to, reduction, indices: [] })
  }
  const selectedIndices: number[] = []
  const centers: number[] = []
  const centerAt = (i: number) =>
    coordinates.type === 'linear'
      ? coordinates.origin + coordinates.step * i
      : (coordinates.values[i] ?? Number.NaN)
  let memberships = 0
  for (let i = 0; i < axis.length; i++) {
    const center = centerAt(i)
    if (!Number.isFinite(center))
      throw invalidInput('Spectral calibration contains a nonfinite center')
    for (const w of raw) {
      if (center < w.from || center > w.to) continue
      if (++memberships > 131072) throw limitExceeded('Too many overlapping spectral contributions')
      if (selectedIndices.at(-1) !== i) {
        if (selectedIndices.length === budget.maxSelectedChannels)
          throw limitExceeded('Spectral union exceeds maxSelectedChannels')
        selectedIndices.push(i)
        centers.push(center)
      }
      w.indices.push(i)
    }
  }
  const outputs: SpectralWindowOutput[] = []
  const sampleUnit = descriptor.components[0]?.unit ?? null
  for (const w of raw) {
    if (!w.indices.length)
      throw invalidInput(`Spectral window ${w.name} contains no channel centers`)
    const integral = w.reduction === 'integral' && w.indices.length > 1
    if (integral) w.indices.sort((a, b) => centerAt(a) - centerAt(b))
    outputs.push(
      Object.freeze({
        ...w,
        kind: 'window',
        indices: Object.freeze(w.indices),
        unit: integral && sampleUnit !== null ? `${sampleUnit}·${unit}` : sampleUnit,
      }),
    )
  }
  const product = (value: unknown) => {
    const name = requiredString(value, 'Spectral product reference')
    const output = outputs.find((item) => item.name === name)
    if (!output || output.kind === 'ratio')
      throw invalidInput(`Expected a window or correction named ${name}`)
    return output
  }
  for (const entry of corrections) {
    const c = recordValue(entry, 'Background correction')
    onlyKeys(c, ['name', 'peak', 'background'], 'Background correction')
    const peak = product(c.peak)
    const background = product(c.background)
    if (
      peak.kind !== 'window' ||
      peak.reduction !== 'sum' ||
      background.kind !== 'window' ||
      background.reduction !== 'mean'
    )
      throw invalidInput('Background correction requires a sum peak and a mean background')
    outputs.push(
      Object.freeze({
        kind: 'correction',
        name: nameOf(c.name),
        peak: peak.name,
        background: background.name,
        peakChannels: peak.indices.length,
        unit: sampleUnit,
      }),
    )
  }
  for (const entry of ratios) {
    const r = recordValue(entry, 'Spectral ratio')
    onlyKeys(r, ['name', 'numerator', 'denominator'], 'Spectral ratio')
    const numerator = product(r.numerator)
    const denominator = product(r.denominator)
    if (weighted(numerator) !== weighted(denominator))
      throw invalidInput('Spectral ratio requires compatible units')
    outputs.push(
      Object.freeze({
        kind: 'ratio',
        name: nameOf(r.name),
        numerator: numerator.name,
        denominator: denominator.name,
        unit: '1',
      }),
    )
  }
  if (!Number.isSafeInteger(selection.width * selection.height * outputs.length * 9))
    throw limitExceeded('Spectral output exceeds safe byte addressing')
  return Object.freeze({
    selection,
    spectralAxis,
    unit,
    coordinateType: coordinates.type,
    calibration: axis.calibration ?? null,
    sampleType: descriptor.sampleType,
    sampleUnit,
    inclusion: 'inclusive-centers' as const,
    invalid: 'propagate-nodata-nonfinite-zero-divisor' as const,
    selectedIndices: Object.freeze(selectedIndices),
    centers: Object.freeze(centers),
    outputs: Object.freeze(outputs),
    retainSamples: input.retainSamples === true,
    limits: budget,
  })
}
