import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { createScientificLibrary } from '../../scientific/library.ts'
import {
  normalizeScientificRelativeName,
  type ScientificCompanionRequest,
  type ScientificCompanionResolver,
  type ScientificResource,
} from '../../scientific/reader.ts'
import { enviReader } from '../../scientific/readers/envi.ts'
import type { ImageSource } from '../../source.ts'
import type { ReadMeter } from './source.ts'

/** Keep paths out of the job and bind both identity passes to the same pair. */
export async function openEnviMeasurement(
  source: ImageSource,
  primaryName: string | undefined,
  companions: ScientificCompanionResolver | undefined,
  meter: ReadMeter,
  options: AbortOptions,
) {
  const name = primaryName === undefined ? undefined : normalizeScientificRelativeName(primaryName)
  if (name && !name.toLowerCase().endsWith('.hdr'))
    throw invalidInput('Open the ENVI .hdr file as the measurement input')
  if (!companions) throw invalidInput('ENVI requires the binary data companion')
  const resolve = async (request: ScientificCompanionRequest) => {
    try {
      return await companions.resolve(request, options)
    } catch {
      throwIfAborted(options.signal)
      throw invalidInput('Cannot resolve a unique ENVI data companion')
    }
  }
  let data: ScientificResource | undefined
  const document = await createScientificLibrary({ readers: [enviReader] }).open({
    primary: { id: 'header', source: meter.measure(source), ...(name ? { name } : {}) },
    readerId: enviReader.descriptor.id,
    ...options,
    companions: {
      async resolve(request) {
        if (request.kind !== 'role' || request.role !== 'data')
          throw invalidInput('Expected an ENVI header as the measurement input')
        const file = await resolve(request)
        throwIfAborted(options.signal)
        if (!file) return undefined
        // A browser File resolver tries the exact basename first. An
        // extensionless match must not hide another possible data file.
        if (name && file.name === name.slice(0, -4)) {
          for (const suffix of ['.raw', '.img', '.dat', '.bin']) {
            const extra = await resolve({ kind: 'relative-name', name: file.name + suffix })
            if (extra) throw invalidInput('Cannot resolve a unique ENVI data companion')
          }
        }
        if (data || file.source === source)
          throw invalidInput('ENVI requires one distinct binary companion')
        data = { id: 'data', source: file.source }
        return { id: 'data', source: meter.measure(data.source) }
      },
    },
  })
  if (!data) throw invalidInput('ENVI binary companion is missing')
  const pinned: ScientificCompanionResolver = {
    async resolve(request) {
      return request.kind === 'role' && request.role === 'data' ? data : undefined
    },
  }
  return { document, resources: [data, { id: 'header', source }], companions: pinned }
}
