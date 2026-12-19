import { memoryZarrSink } from '../../../../examples/verified-measurements/memory-zarr.ts'
import type { OmeZarrSink } from '../../../../src/scientific/ome-zarr/index.ts'
import { omeZarrReader } from '../../../../src/scientific/readers/ome-zarr.ts'
import { BlobSource } from '../../../../src/source.ts'

export const isStackChunk = (key: string) => /^0\/\d+\/\d+\/\d+\/\d+$/u.test(key)

async function writeFile(
  root: FileSystemDirectoryHandle,
  key: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<File> {
  const parts = key.split('/')
  const name = parts.pop()
  if (!name) throw new Error('Missing stack object name.')
  let directory = root
  for (const part of parts) {
    signal?.throwIfAborted()
    directory = await directory.getDirectoryHandle(part, { create: true })
  }
  try {
    await directory.getFileHandle(name)
    throw new Error('The destination changed. Choose a new, empty folder.')
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
  }
  signal?.throwIfAborted()
  const handle = await directory.getFileHandle(name, { create: true })
  if ((await handle.getFile()).size !== 0) throw new Error('The destination is occupied.')
  const stream = await handle.createWritable()
  try {
    // Finish an owned file before honoring cancellation at the next boundary.
    // Aborting a new stream would leave an empty file that blocks resume.
    await stream.write(bytes.slice())
    await stream.close()
  } catch (error) {
    await stream.abort().catch(() => {})
    throw error
  }
  return handle.getFile()
}

/**
 * A user-selected, exclusively owned empty folder backs the large chunks.
 * The writer owns the metadata and publication marker in its private sink.
 * After publication, copy that metadata to the folder, .zgroup last. The
 * browser has no transactional directory export. Never delete user files.
 */
export function folderDestination(folder: FileSystemDirectoryHandle) {
  const metadata = memoryZarrSink()
  const chunks = new Map<string, File>()
  const sink: OmeZarrSink = {
    async begin(mode, signal) {
      if (mode === 'create' && !(await folder.keys().next()).done)
        throw new Error('Choose an empty folder. Existing files are left untouched.')
      const session = await metadata.sink.begin(mode, signal)
      return {
        ...session,
        async *keys(signal) {
          yield* session.keys(signal)
          for (const key of chunks.keys()) {
            signal?.throwIfAborted()
            yield key
          }
        },
        async resolve(key, signal) {
          signal?.throwIfAborted()
          const file = chunks.get(key)
          return file ? { id: key, source: new BlobSource(file) } : session.resolve(key, signal)
        },
        async put(key, bytes, prefix, signal) {
          if (!isStackChunk(key)) return session.put(key, bytes, prefix, signal)
          if (prefix !== undefined || chunks.has(key))
            throw new Error('A stored chunk changed. Use a new, empty folder.')
          chunks.set(key, await writeFile(folder, key, bytes, signal))
        },
      }
    },
  }

  async function finish(signal: AbortSignal) {
    const group = metadata.objects.get('.zgroup')
    if (!group) throw new Error('The stack is incomplete.')
    for (const [key, bytes] of metadata.objects) {
      if (key === '.zgroup') continue
      const file = await writeFile(folder, key, bytes, signal)
      const copy = new Uint8Array(await file.arrayBuffer())
      if (copy.byteLength !== bytes.length || !copy.every((value, i) => value === bytes[i]))
        throw new Error('Metadata readback failed. Keep the original and choose a new folder.')
      chunks.set(key, file)
    }
    const marker = await writeFile(folder, '.zgroup', group, signal)
    return omeZarrReader.open({
      primary: { name: '.zgroup', id: 'primary', source: new BlobSource(marker) },
      companions: {
        async resolve(request) {
          const name = request.kind === 'relative-name' ? request.name : request.relativeName
          if (!name) return
          const file = chunks.get(name)
          if (file) return { name, id: name, source: new BlobSource(file) }
        },
      },
    })
  }
  return { sink, finish }
}
