import { invalidInput, limitExceeded } from '../../errors.ts'
import {
  finiteNumber,
  positiveInteger,
  recordValue,
  requiredString,
} from '../../scientific/dataset.ts'
import { canonicalJson } from '../canonical-json.ts'

export interface MeasurementRoi {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MeasurementWindow {
  readonly from: number
  readonly to: number
}

export interface PeakRatioRequest {
  readonly schemaVersion: 1
  readonly operation: 'peak-ratio'
  readonly datasetId: string
  readonly roi: MeasurementRoi
  readonly spectralAxis: string
  readonly unit: string
  readonly peakA: MeasurementWindow
  readonly backgroundA: MeasurementWindow
  readonly peakB: MeasurementWindow
  readonly backgroundB: MeasurementWindow
}

export interface NdviRequest {
  readonly schemaVersion: 1
  readonly operation: 'ndvi'
  /** The native 10 m red grid is the reference for both bands. */
  readonly datasetId: 'B04'
  readonly roi: MeasurementRoi
  readonly maskClouds: boolean
}

export type MeasurementRequest = PeakRatioRequest | NdviRequest

export const maxJobBytes = 1024 * 1024
export const maxSubsetBytes = 16 * 1024 * 1024
export const maxPixels = 262_144
export const maxChannels = 4096

export const measurementJson = (value: unknown) =>
  canonicalJson(value, { maxBytes: maxJobBytes, maxValues: 65_536, maxDepth: 32 })

// Property names are supplied by the caller too. Identify the enclosing
// field without echoing a private path or URL in a shared diagnostic.
export function measurementKeys(
  value: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  label: string,
) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalidInput(`Unknown property in ${label}`)
  }
}

function text(value: unknown, field: string) {
  const string = requiredString(value, field)
  if (string.length > 128 || /\p{Cc}/u.test(string)) throw invalidInput(`Invalid ${field}`)
  return string
}

function position(value: unknown, field: string) {
  const number = finiteNumber(value, field)
  if (!Number.isSafeInteger(number) || number < 0)
    throw invalidInput(`${field} must be a non-negative safe integer`)
  return number
}

function rectangle(value: unknown): MeasurementRoi {
  const r = recordValue(value, 'roi')
  measurementKeys(r, ['x', 'y', 'width', 'height'], 'roi')
  const x = position(r.x, 'roi.x')
  const y = position(r.y, 'roi.y')
  const width = positiveInteger(r.width, 'roi.width')
  const height = positiveInteger(r.height, 'roi.height')
  if (width * height > maxPixels) throw limitExceeded(`ROI exceeds ${maxPixels} pixels`)
  if (!Number.isSafeInteger(x + width) || !Number.isSafeInteger(y + height))
    throw invalidInput('ROI extent exceeds safe integers')
  return Object.freeze({ x, y, width, height })
}

function window(value: unknown, field: string): MeasurementWindow {
  const bounds = recordValue(value, field)
  measurementKeys(bounds, ['from', 'to'], field)
  return Object.freeze({
    from: finiteNumber(bounds.from, `${field}.from`),
    to: finiteNumber(bounds.to, `${field}.to`),
  })
}

export function parseMeasurementRequest(value: unknown): MeasurementRequest {
  const r = recordValue(value, 'Measurement request')
  if (r.schemaVersion !== 1) throw invalidInput('Unsupported measurement request version')
  if (r.operation === 'ndvi') {
    measurementKeys(
      r,
      ['schemaVersion', 'operation', 'datasetId', 'roi', 'maskClouds'],
      'measurement request',
    )
    if (r.datasetId !== 'B04') throw invalidInput('NDVI requires the B04 reference grid')
    if (typeof r.maskClouds !== 'boolean') throw invalidInput('Specify maskClouds as a boolean')
    return Object.freeze({
      schemaVersion: 1,
      operation: r.operation,
      datasetId: r.datasetId,
      roi: rectangle(r.roi),
      maskClouds: r.maskClouds,
    })
  }
  if (r.operation !== 'peak-ratio') throw invalidInput('Unknown measurement operation')
  measurementKeys(
    r,
    [
      'schemaVersion',
      'operation',
      'datasetId',
      'roi',
      'spectralAxis',
      'unit',
      'peakA',
      'backgroundA',
      'peakB',
      'backgroundB',
    ],
    'measurement request',
  )
  return Object.freeze({
    schemaVersion: 1,
    operation: r.operation,
    datasetId: text(r.datasetId, 'datasetId'),
    roi: rectangle(r.roi),
    spectralAxis: text(r.spectralAxis, 'spectralAxis'),
    unit: text(r.unit, 'unit'),
    peakA: window(r.peakA, 'peakA'),
    backgroundA: window(r.backgroundA, 'backgroundA'),
    peakB: window(r.peakB, 'peakB'),
    backgroundB: window(r.backgroundB, 'backgroundB'),
  })
}
