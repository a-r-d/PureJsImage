import { openZipArchive } from '../../archive/zip.ts'
import { unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import type { ScientificReader } from '../reader.ts'
import { instrument } from './instrument-array.ts'
import { npyReader } from './npy.ts'
import { singleDatasetDocument } from './shared.ts'
export const pantaRheiReaderDescriptor = instrument('panta-rhei', 'Panta Rhei PRZ', ['prz'])
const zipHeader = (b: Uint8Array) => b[0] === 80 && b[1] === 75 && b[2] === 3 && b[3] === 4
export const pantaRheiReader: ScientificReader = {
  descriptor: pantaRheiReaderDescriptor,
  matchesHeader: zipHeader,
  async probe(context) {
    if (!context.primary.name?.toLowerCase().endsWith('.prz')) return { confidence: 0 }
    return { confidence: zipHeader(await context.primary.source.read(0, 4, context)) ? 1 : 0 }
  },
  async open(context) {
    const zip = await openZipArchive(
      context.primary.source,
      {
        maxEntries: 256,
        maxMemberBytes: 64 * 1024 * 1024,
        maxTotalDecodedBytes: 128 * 1024 * 1024,
      },
      context.signal,
    )
    // Metadata can contain nonnumeric Python objects. Only read the measurement.
    if (!zip.get('data.npy') || !zip.get('data_model.npy') || !zip.get('file_format_version.npy'))
      throw unsupportedOperation('Expected a Panta Rhei numeric archive')
    const source = new MemorySource(await zip.read('data.npy', context))
    const document = await npyReader.open({ ...context, primary: { source, id: 'data.npy' } })
    const dataset = await document.openDataset('array')
    return singleDatasetDocument({
      context,
      reader: pantaRheiReaderDescriptor,
      metadata: {},
      datasetId: 'data',
      dataset,
    })
  },
}
