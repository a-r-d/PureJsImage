import { invalidInput } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'

/** Inclusive bounds on the delay from the excitation pulse, in nanoseconds. */
export interface PhotonTimeGate {
  readonly fromNs: number
  readonly toNs: number
}

export const timeGate = (input: PhotonTimeGate | undefined) => {
  if (input === undefined) return undefined
  const fromNs = input?.fromNs
  const toNs = input?.toNs
  if (!Number.isFinite(fromNs) || !Number.isFinite(toNs) || fromNs < 0 || toNs < fromNs)
    throw invalidInput('Photon time gate requires finite 0 <= fromNs <= toNs')
  return { fromNs, toNs }
}

// Compare the same calibrated coordinates that callers see. Dividing an
// endpoint by the step and rounding can exclude a bin at an exact boundary.
export const selectTimeGate = (gate: PhotonTimeGate | undefined, bins: number, stepNs: number) => {
  if (!gate) return undefined
  let start = 0
  while (start < bins && start * stepNs < gate.fromNs) start++
  let end = start
  while (end < bins && end * stepNs <= gate.toNs) end++
  if (start === end) throw invalidInput('Photon time gate contains no delay bins')
  return { ...gate, start, length: end - start }
}

export const delayAxis = (
  length: number,
  step: number,
  resourceId: string,
  locator: string,
  formula: string,
): ScientificAxisDescriptor => ({
  id: 'delay',
  name: 'Photon delay',
  kind: 'time',
  length,
  unit: 'ns',
  coordinates: { type: 'linear', origin: 0, step },
  calibration: { kind: 'derived', resourceId, locator, formula },
})
