import { invalidInput, limitExceeded } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'

// Both header dialects terminate individual fields with semicolons. Keep
// duplicates in acquisition order for the format-specific consistency checks.
export function* detectorFields(
  body: string,
  dialect: 'edf' | 'smv',
): Generator<readonly [string, string]> {
  // EDF metadata can include indexed CIF keys and units such as ADU/count.
  const namePattern =
    dialect === 'edf' ? /^[a-zA-Z0-9_.~:+() /[\]-]{1,128}$/u : /^[a-zA-Z0-9_.~:+() -]{1,128}$/u
  let count = 0
  let start = 0
  while (start < body.length) {
    const end = body.indexOf(';', start)
    if (end < 0) {
      if (body.slice(start).trim()) throw invalidInput('Unterminated detector header field')
      break
    }
    const field = body.slice(start, end).trim()
    const equals = field.indexOf('=')
    const name = field.slice(0, equals).trim()
    const raw = field.slice(equals + 1).trim()
    const value = dialect === 'edf' && /^\0+$/u.test(raw) ? '' : raw
    if (equals < 1 || !namePattern.test(name) || /[\r\n\0]/u.test(value))
      throw invalidInput('Invalid detector header field')
    if (++count > 4096) throw limitExceeded('Detector header exceeds 4096 fields')
    yield [name, value]
    start = end + 1
  }
}

export const detectorInteger = (value: string | undefined) => {
  if (!value || !/^\d+$/u.test(value) || Number(value) < 1 || !Number.isSafeInteger(Number(value)))
    throw invalidInput('Expected a positive detector header integer')
  return Number(value)
}

export const detectorAxis = (
  id: 'x' | 'y',
  length: number,
  resourceId: string,
  locator: string,
  unit: 'm' | 'mm',
  pitch?: string,
): ScientificAxisDescriptor => {
  if (pitch === undefined) return { id, kind: 'space', length, coordinates: { type: 'index' } }
  const step = Number(pitch)
  if (
    !/^[+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(pitch) ||
    step <= 0 ||
    !Number.isFinite(step * length)
  )
    throw invalidInput('Invalid detector pixel size')
  return {
    id,
    kind: 'space',
    length,
    unit,
    coordinates: { type: 'linear', origin: 0, step },
    calibration: {
      kind: 'derived',
      resourceId,
      locator,
      formula: 'index * pixelSize',
      note: 'Relative to the first stored pixel center.',
    },
  }
}
