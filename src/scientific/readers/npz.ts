import { throwIfAborted } from '../../abort.ts'
import { openZipArchive, type ZipLimits } from '../../archive/zip.ts'
import { limitExceeded, unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createNpyReader, type NpyReaderOptions } from './npy.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const npzReaderDescriptor = Object.freeze({
  id: 'purejsimage/npz',
  version: '1.0.0',
  format: 'NumPy NPZ',
  extensions: Object.freeze(['npz']),
  mediaTypes: Object.freeze(['application/x-npz']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})
export const createNpzReader = (
  options: Readonly<NpyReaderOptions & { readonly zip?: ZipLimits }> = {},
): ScientificReader => {
  const npy = createNpyReader(options)
  return Object.freeze({
    descriptor: npzReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const header = await context.primary.source.read(0, 30, context)
      if (
        header[0] !== 80 ||
        header[1] !== 75 ||
        header[2] !== 3 ||
        header[3] !== 4 ||
        header.length !== 30
      )
        return { confidence: 0 }
      const length = new DataView(header.buffer, header.byteOffset).getUint16(26, true)
      if (length < 5 || length > 4096 || length + 30 > context.primary.source.size)
        return { confidence: 0 }
      const suffix = await context.primary.source.read(30 + length - 4, 4, context)
      if (new TextDecoder().decode(suffix) !== '.npy') return { confidence: 0 }
      return {
        confidence: resourceHasHint(
          context.primary,
          npzReaderDescriptor.extensions,
          npzReaderDescriptor.mediaTypes,
        )
          ? 1
          : 0.95,
      }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const limits = {
        maxEntries: 1024,
        maxMemberBytes: 134217728,
        maxTotalDecodedBytes: 268435456,
        ...options.zip,
      }
      const zip = await openZipArchive(context.primary.source, limits, context.signal)
      const arrays = []
      for (const entry of zip.entries) {
        throwIfAborted(context.signal)
        if (!entry.path.endsWith('.npy') || entry.path.length <= 4)
          throw unsupportedOperation('NPZ requires named NPY members')
        if (entry.compressedBytes > limits.maxMemberBytes)
          throw limitExceeded('NPZ compressed member exceeds maxMemberBytes')
        const id = entry.path.slice(0, -4)
        const source =
          entry.compression === 'stored'
            ? await zip.openStored(entry.path, context)
            : new MemorySource(await zip.read(entry.path, context))
        const member = await npy.open({ ...context, primary: { id, name: entry.path, source } })
        arrays.push({ id, name: id, dataset: await member.openDataset('array') })
      }
      if (!arrays.length) throw unsupportedOperation('NPZ contains no arrays')
      return arrayDocument(context, npzReaderDescriptor, arrays)
    },
  })
}
export const npzReader = createNpzReader()
