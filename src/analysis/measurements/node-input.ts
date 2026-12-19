import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { FileSource } from '../../node-source.ts'
import { type MeasurementInput, type OpenMeasurementOptions, openMeasurement } from './session.ts'

export async function openMeasurementFile(
  kind: MeasurementInput['kind'],
  path: string,
  options: OpenMeasurementOptions = {},
) {
  throwIfAborted(options.signal)
  const source = await FileSource.open(path, options).catch(() => {
    throwIfAborted(options.signal)
    throw invalidInput('Cannot open the measurement input as a regular file')
  })
  return openMeasurement({ kind, source }, options)
}
