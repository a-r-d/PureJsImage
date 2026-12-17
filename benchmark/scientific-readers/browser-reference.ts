import { BlobSource, type ImageSource } from '../../src/source.ts'
import {
  ScientificReaderRegistry,
  reduceSpectralRange,
  type ScientificCompanionResolver,
  type ScientificResource,
} from '../../src/scientific/index.ts'
import { references } from './reference-catalog.ts'
import { compareReference } from './references/compare.ts'

declare global {
  interface Window {
    readScientificReference(
      index: number,
    ): Promise<{ samples: number; reads: number; bytes: number }>
  }
}

// The chooser gives us bare file names. Restore only the hierarchy in the
// checked reference, relative to its first file, as the Node resolver does.
window.readScientificReference = async (index) => {
  const item = references[index]
  const files = document.querySelector('input')?.files
  const name = item?.files[0]?.name
  if (!item || !name || files?.length !== item.files.length)
    throw new Error('Reference inputs missing')
  const prefix = name.slice(0, name.lastIndexOf('/') + 1)
  let reads = 0,
    bytes = 0
  const resources = new Map<string, ScientificResource>()
  for (const [i, entry] of item.files.entries()) {
    const file = files[i]
    const relative = entry.name.slice(prefix.length)
    if (
      !file ||
      file.name !== entry.name.split('/').at(-1) ||
      !entry.name.startsWith(prefix) ||
      resources.has(relative)
    )
      throw new Error(`Unexpected relative name for ${entry.name}`)
    const blob = new BlobSource(file)
    const source: ImageSource = {
      size: file.size,
      async read(offset, length, options) {
        const data = await blob.read(offset, length, options)
        reads++
        bytes += data.byteLength
        return data
      },
    }
    resources.set(relative, { id: relative, name: relative, source })
  }
  const primary = resources.get(name.slice(prefix.length))
  if (!primary) throw new Error('Missing primary file')
  const companions: ScientificCompanionResolver = {
    async resolve(request) {
      const key = request.kind === 'relative-name' ? request.name : request.relativeName
      return key === undefined ? undefined : resources.get(key)
    },
  }
  const { reader, dataset, reduction } = item
  const doc = await new ScientificReaderRegistry([reader]).open({
    primary,
    companions,
    readerId: reader.descriptor.id,
  })
  try {
    const source = await doc.openDataset(dataset)
    const samples = await compareReference(
      reduction ? reduceSpectralRange(source, reduction) : source,
      item,
    )
    return { samples, reads, bytes }
  } finally {
    await doc.close?.()
  }
}
