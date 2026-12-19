import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { FileSource } from '../../node-source.ts'
import { createScientificPathContext } from '../../scientific/node.ts'
import type { ScientificCompanionResolver } from '../../scientific/reader.ts'
import { type MeasurementInput, type OpenMeasurementOptions, openMeasurement } from './session.ts'
import { resolveMeasurementLimits } from './source.ts'

// The ENVI reader already tries the valid suffixes. Asking the Node role
// resolver to expand them again could select an unrelated name like a.bin.bin.
function exactEnviFiles(companions: ScientificCompanionResolver): ScientificCompanionResolver {
  return {
    async resolve(request, options) {
      const name = request.kind === 'role' ? request.relativeName : request.name
      return name ? companions.resolve({ kind: 'relative-name', name }, options) : undefined
    },
  }
}

export async function openMeasurementFile(
  kind: MeasurementInput['kind'],
  path: string,
  request: OpenMeasurementOptions = {},
) {
  throwIfAborted(request.signal)
  const options = { ...request, limits: resolveMeasurementLimits(request.limits) }
  if (kind === 'sentinel2' || kind === 'envi') {
    const context = await createScientificPathContext(path, { id: 'primary' }).catch(() => {
      throwIfAborted(options.signal)
      if (kind === 'envi') throw invalidInput('Cannot open the ENVI header')
      throw invalidInput('Cannot open the Sentinel-2 product metadata')
    })
    const companions =
      context.companions && kind === 'envi'
        ? exactEnviFiles(context.companions)
        : context.companions
    return openMeasurement(
      {
        kind,
        source: context.primary.source,
        ...(kind === 'envi' && context.primary.name ? { primaryName: context.primary.name } : {}),
        ...(companions ? { companions } : {}),
      },
      options,
    )
  }
  const source = await FileSource.open(path, options).catch(() => {
    throwIfAborted(options.signal)
    throw invalidInput('Cannot open the measurement input as a regular file')
  })
  return openMeasurement({ kind, source }, options)
}
