import { combineAbortSignals, throwIfAborted, waitForPromise } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { EvidenceContext, EvidenceManagedLease } from '../../evidence.ts'
import type { ImageSource } from '../../source.ts'
import type { NormalizedScientificDatasetDescriptor } from '../dataset.ts'
import { spectralChunkGrids } from '../spectra-source.ts'
import type { Hdf5FileLayer } from './hdf5.ts'
import type { Hdf5ChunkReadOptions, Hdf5PlannedChunk } from './hdf5-chunks.ts'
import {
  type Hdf5DatasetObject,
  type Hdf5File,
  type Hdf5OpenOptions,
  openHdf5File,
} from './hdf5-file.ts'
import { readHdf5DecodedChunk } from './hdf5-filters.ts'

const maxEntries = 4096

export function recordSpectralChunkGrid(
  descriptor: NormalizedScientificDatasetDescriptor,
  data: Hdf5DatasetObject,
  budget: number | undefined,
  axes = descriptor.axes,
) {
  const { layout } = data.metadata
  if (layout.kind !== 'chunked' || budget === undefined || layout.chunkBytes > budget) return
  spectralChunkGrids.set(descriptor, {
    lengths: new Map(axes.map(({ id }, i) => [id, layout.chunkDimensions[i] ?? 1])),
    capacity: Math.min(maxEntries, Math.floor(budget / layout.chunkBytes)),
  })
}

interface Entry {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly lease: EvidenceManagedLease | undefined
}

export interface Hdf5CachedOpenOptions extends Hdf5OpenOptions {
  /** Opt in to retaining decoded chunks per file. Separate from filter scratch and output. */
  readonly decodedChunkCacheBytes?: number
  /** Caller-owned. Close the file before finalizing the evidence session. */
  readonly evidence?: EvidenceContext
}

// Specialized readers that manage their own HDF5 lifetime can omit this module.
export async function openHdf5FileWithCache(
  source: ImageSource,
  options: Readonly<Hdf5CachedOpenOptions> = {},
): Promise<Hdf5File> {
  throwIfAborted(options.signal)
  const evidence = options.evidence?.child('hdf5-chunks')
  const cache =
    options.decodedChunkCacheBytes === undefined
      ? undefined
      : new Hdf5ChunkCache(options.decodedChunkCacheBytes, evidence)
  return openHdf5File(source, options, cache, evidence)
}

/** One lifetime per document. Object addresses are only unique within a file. */
export class Hdf5ChunkCache {
  readonly #files = new Map<Hdf5FileLayer, number>()
  readonly #entries = new Map<string, Entry>()
  readonly #lifetime = new AbortController()
  readonly #limit: number
  readonly #evidence: EvidenceContext | undefined
  #resident = 0
  #pending = 0
  #tail: Promise<void> = Promise.resolve()

  constructor(limit: number, evidence?: EvidenceContext) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw invalidInput('HDF5 decoded chunk cache bytes must be a positive safe integer')
    this.#limit = limit
    this.#evidence = evidence
  }

  close() {
    if (this.#lifetime.signal.aborted) return
    this.#lifetime.abort(invalidInput('HDF5 file is closed'))
    this.#files.clear()
    for (const entry of this.#entries.values()) entry.lease?.release()
    this.#entries.clear()
    this.#resident = 0
  }

  // Serialize only until each chunk is decoded. Never hold a queue slot across
  // a user yield. A cancelled request cannot cancel another reader of this key.
  read(
    file: Hdf5FileLayer,
    object: Hdf5DatasetObject,
    plan: Hdf5PlannedChunk,
    options: Readonly<Hdf5ChunkReadOptions>,
  ): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const signal = combineAbortSignals(this.#lifetime.signal, options.signal)
    throwIfAborted(signal)
    if (this.#pending >= 32) throw limitExceeded('HDF5 decoded chunk cache has 32 pending reads')
    this.#pending++
    const result = this.#tail.then(() => this.#load(file, object, plan, { ...options, signal }))
    const done = () => {
      this.#pending--
    }
    this.#tail = result.then(done, done)
    return waitForPromise(result, signal)
  }

  async #load(
    file: Hdf5FileLayer,
    object: Hdf5DatasetObject,
    plan: Hdf5PlannedChunk,
    options: Readonly<Hdf5ChunkReadOptions>,
  ) {
    throwIfAborted(options.signal)
    let id = this.#files.get(file)
    if (id === undefined) {
      id = this.#files.size
      this.#files.set(file, id)
    }
    const key = `${id}/${object.address}/${plan.scaledCoordinates.join(',')}`
    const entry = this.#entries.get(key)
    if (entry) {
      // A hit bypasses both the chunk index and readRaw. Check the same identity.
      await file.metadataCache.assertSourceIdentity(options)
      throwIfAborted(options.signal)
      this.#entries.delete(key)
      this.#entries.set(key, entry)
      this.#evidence?.cache({ action: 'hit', bytes: entry.bytes.byteLength })
      return entry.bytes
    }
    this.#evidence?.cache({ action: 'miss' })
    const { decoded } = await readHdf5DecodedChunk(file, object.metadata, plan, options)
    // The identity may have changed while a source or filter was suspended.
    await file.metadataCache.assertSourceIdentity(options)
    throwIfAborted(options.signal)
    if (!decoded || decoded.byteLength > this.#limit) return decoded
    while (this.#resident > this.#limit - decoded.byteLength || this.#entries.size >= maxEntries) {
      const oldest = this.#entries.entries().next().value
      if (!oldest) break
      const [id, previous] = oldest
      this.#entries.delete(id)
      this.#resident -= previous.bytes.byteLength
      previous.lease?.release()
      this.#evidence?.cache({ action: 'evict', bytes: previous.bytes.byteLength })
    }
    throwIfAborted(options.signal)
    const lease = this.#evidence?.allocate('hdf5-decoded-chunks', decoded.byteLength, 'cache')
    // A trace subscriber may cancel the request or close the file synchronously.
    if (options.signal?.aborted) {
      lease?.release()
      options.signal.throwIfAborted()
    }
    this.#entries.set(key, { bytes: decoded, lease })
    this.#resident += decoded.byteLength
    return decoded
  }
}
