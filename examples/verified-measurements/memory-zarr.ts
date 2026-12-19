import { MemorySource } from 'purejsimage/browser'
import { createScientificFileContext } from 'purejsimage/scientific/browser'
import { lifReader } from 'purejsimage/scientific/readers/lif'
import { omeZarrReader } from 'purejsimage/scientific/readers/ome-zarr'
import {
  type OmeZarrSink,
  type OmeZarrWriteOptions,
  writeOmeZarrStack,
} from 'purejsimage/scientific/writers/ome-zarr'

export async function exportLeicaStack(
  file: File,
  datasetId: string,
  sink: OmeZarrSink,
  options: OmeZarrWriteOptions = {},
) {
  const abort = options.signal ? { signal: options.signal } : {}
  const doc = await lifReader.open(createScientificFileContext(file, { id: 'primary', ...abort }))
  try {
    const dataset = await doc.openDataset(datasetId, abort)
    return await writeOmeZarrStack(dataset, sink, options)
  } finally {
    await doc.close?.()
  }
}

/** The caller closes the returned document after the last read. */
export function openMemoryStack(objects: ReadonlyMap<string, Uint8Array>) {
  const group = objects.get('.zgroup')
  if (!group) throw new Error('No completed stack')
  return omeZarrReader.open({
    primary: { name: '.zgroup', id: 'primary', source: new MemorySource(group) },
    companions: {
      async resolve(request) {
        const key = request.kind === 'relative-name' ? request.name : request.relativeName
        if (!key) return
        const bytes = objects.get(key)
        if (bytes) return { id: key, name: key, source: new MemorySource(bytes) }
      },
    },
  })
}

/** Portable example for small exports. Larger stacks need a storage-backed sink. */
export function memoryZarrSink(): { sink: OmeZarrSink; objects: ReadonlyMap<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>()
  const maxBytes = 16 * 1024 * 1024
  let stored = 0
  let busy = false
  const sink: OmeZarrSink = {
    async begin(mode, signal) {
      signal?.throwIfAborted()
      if (busy || objects.has('.zgroup') || (mode === 'create') !== (objects.size === 0))
        throw new Error('Conflicting memory destination')
      busy = true
      const save = (key: string, bytes: Uint8Array, prefixBytes?: number) => {
        if (!busy) throw new Error('Session has closed')
        const previous = objects.get(key)
        if (
          previous?.length !== prefixBytes ||
          (previous && !previous.every((b, i) => bytes[i] === b))
        )
          throw new Error('Object already exists or changed')
        const next = stored + bytes.length - (prefixBytes ?? 0)
        if (next > maxBytes) throw new Error('Memory destination is limited to 16 MiB')
        // The writer will reuse its tile after put settles. This sink owns its copy.
        objects.set(key, bytes.slice())
        stored = next
      }
      return {
        async *keys(signal) {
          for (const key of objects.keys()) {
            signal?.throwIfAborted()
            yield key
          }
        },
        async resolve(key, signal) {
          signal?.throwIfAborted()
          const bytes = objects.get(key)
          return bytes ? { id: key, source: new MemorySource(bytes) } : undefined
        },
        async put(key, bytes, prefixBytes, signal) {
          signal?.throwIfAborted()
          save(key, bytes, prefixBytes)
        },
        async publish(group, signal) {
          signal?.throwIfAborted()
          save('.zgroup', group)
          busy = false
        },
        async abort(discard) {
          if (discard && mode === 'create') {
            objects.clear()
            stored = 0
          }
          busy = false
        },
      }
    },
  }
  return { sink, objects }
}
