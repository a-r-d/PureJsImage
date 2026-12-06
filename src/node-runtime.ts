import { once } from 'node:events'
import type { FileHandle } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultHighWaterMark } from 'node:stream'
import {
  constants,
  createDeflate,
  createInflate,
  type Deflate,
  deflateSync,
  type ZlibOptions,
} from 'node:zlib'

import { ImageError, invalidInput, limitExceeded } from './errors.ts'
import { MemoryTemporaryStore } from './memory-temporary-store.ts'
import type { NodeImageLibraryOptions } from './node-options.ts'
import type {
  DeflateEncoder,
  DeflateOptions,
  ImageRuntime,
  TemporaryStore,
  TemporaryStoreOptions,
} from './runtime.ts'

interface NodeTemporaryFile {
  close(): Promise<void>
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesRead: number }>
  truncate(length: number): Promise<void>
  write(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesWritten: number }>
}

export class NodeTemporaryStore implements TemporaryStore {
  readonly #directory: string
  readonly #expectedBytes: number
  #file: NodeTemporaryFile | undefined
  #memory: MemoryTemporaryStore | undefined
  #maximumWrittenEnd = 0
  #closed = false

  constructor(directory: string, file: NodeTemporaryFile, expectedBytes: number) {
    this.#directory = directory
    this.#file = file
    this.#expectedBytes = expectedBytes
  }

  async #readFile(position: number, target: Uint8Array): Promise<void> {
    const file = this.#file
    if (!file) throw new Error('Temporary file is unavailable')
    let offset = 0
    while (offset < target.byteLength) {
      const { bytesRead } = await file.read(
        target,
        offset,
        target.byteLength - offset,
        position + offset,
      )
      if (bytesRead < 1) throw new Error('Temporary data is truncated')
      offset += bytesRead
    }
  }

  async #writeFile(position: number, data: Uint8Array): Promise<void> {
    const file = this.#file
    if (!file) throw new Error('Temporary file is unavailable')
    let offset = 0
    while (offset < data.byteLength) {
      const { bytesWritten } = await file.write(
        data,
        offset,
        data.byteLength - offset,
        position + offset,
      )
      if (bytesWritten < 1) throw new Error('Temporary write made no progress')
      offset += bytesWritten
    }
  }

  async #removeFile(): Promise<void> {
    const file = this.#file
    let cleanupError: unknown
    try {
      await file?.close()
      this.#file = undefined
    } catch (error) {
      cleanupError = error
    }
    try {
      const { rm } = await import('node:fs/promises')
      await rm(this.#directory, { recursive: true, force: true })
    } catch (error) {
      cleanupError ??= error
    }
    if (cleanupError !== undefined) throw cleanupError
  }

  async #switchToMemory(): Promise<MemoryTemporaryStore> {
    if (this.#memory) return this.#memory
    const memory = new MemoryTemporaryStore(this.#expectedBytes)
    const scratch = new Uint8Array(Math.min(1024 * 1024, this.#maximumWrittenEnd))
    for (let position = 0; position < this.#maximumWrittenEnd; position += scratch.byteLength) {
      const amount = Math.min(scratch.byteLength, this.#maximumWrittenEnd - position)
      const target = scratch.subarray(0, amount)
      await this.#readFile(position, target)
      await memory.write(position, target)
    }
    this.#memory = memory
    try {
      await this.#removeFile()
    } catch {
      // Retry cleanup when the store closes. The recovered bytes are already in memory.
    }
    return memory
  }

  async read(position: number, target: Uint8Array): Promise<void> {
    if (this.#closed) throw new Error('Temporary store is closed')
    if (this.#memory) {
      await this.#memory.read(position, target)
      return
    }
    try {
      await this.#readFile(position, target)
    } catch (fileError) {
      try {
        const memory = await this.#switchToMemory()
        await memory.read(position, target)
      } catch {
        throw fileError
      }
    }
  }

  async write(position: number, data: Uint8Array): Promise<void> {
    if (this.#closed) throw new Error('Temporary store is closed')
    if (this.#memory) {
      await this.#memory.write(position, data)
      return
    }
    try {
      await this.#writeFile(position, data)
      this.#maximumWrittenEnd = Math.max(this.#maximumWrittenEnd, position + data.byteLength)
    } catch (fileError) {
      try {
        const memory = await this.#switchToMemory()
        await memory.write(position, data)
        this.#maximumWrittenEnd = Math.max(this.#maximumWrittenEnd, position + data.byteLength)
      } catch {
        throw fileError
      }
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return
    let closeError: unknown
    try {
      await this.#memory?.close()
    } catch (error) {
      closeError = error
    }
    try {
      await this.#removeFile()
    } catch (error) {
      closeError ??= error
    }
    if (closeError !== undefined) throw closeError
    this.#closed = true
  }
}

export type NodeRuntimeOptions = NodeImageLibraryOptions

const createFileTemporaryStore = async (
  options: TemporaryStoreOptions,
): Promise<TemporaryStore> => {
  const { mkdtemp, open, rm } = await import('node:fs/promises')
  const directory = await mkdtemp(join(tmpdir(), options.prefix))
  let file: FileHandle | undefined
  try {
    file = await open(join(directory, 'tiles'), 'w+')
    const probe = Uint8Array.of(0xa5)
    const { bytesWritten } = await file.write(probe, 0, probe.byteLength, 0)
    if (bytesWritten !== probe.byteLength)
      throw new Error('Temporary file probe write was incomplete')
    const result = new Uint8Array(probe.byteLength)
    const { bytesRead } = await file.read(result, 0, result.byteLength, 0)
    if (bytesRead !== result.byteLength || result[0] !== probe[0]) {
      throw new Error('Temporary file probe read did not match its write')
    }
    await file.truncate(0)
    return new NodeTemporaryStore(directory, file, options.expectedBytes)
  } catch (error) {
    try {
      await file?.close()
    } catch {
      // Preserve the capability-probe error.
    }
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

const createTemporaryStoreFactory = (
  runtimeOptions: Readonly<NodeRuntimeOptions>,
): ImageRuntime['createTemporaryStore'] => {
  if (
    runtimeOptions.temporaryFiles !== undefined &&
    typeof runtimeOptions.temporaryFiles !== 'boolean'
  ) {
    throw invalidInput('temporaryFiles must be a boolean')
  }
  const temporaryFiles = runtimeOptions.temporaryFiles ?? false
  return async (options: TemporaryStoreOptions): Promise<TemporaryStore> => {
    if (temporaryFiles) {
      try {
        return await createFileTemporaryStore(options)
      } catch {
        // File storage is an optional optimization. Preserve portable memory behavior.
      }
    }
    return new MemoryTemporaryStore(options.expectedBytes)
  }
}

const zlibOptions = (options: DeflateOptions): ZlibOptions => ({
  level: options.level,
  strategy: options.strategy === 'rle' ? constants.Z_RLE : constants.Z_DEFAULT_STRATEGY,
})

// Use the same zlib wrapper and checksum validation as Node's DecompressionStream.
export async function* inflatePng(
  compressed: AsyncIterable<Uint8Array>,
  maximumDecodedBytes: number,
): AsyncGenerator<Uint8Array> {
  // Drain every nonempty write before asking the source for another borrowed view.
  const options = { chunkSize: 64 * 1024, writableHighWaterMark: 1, rejectGarbageAfterEnd: true }
  const inflater = createInflate(options)
  const controller = new AbortController()
  let feedError: unknown
  const feeding = (async () => {
    try {
      for await (const chunk of compressed) {
        if (controller.signal.aborted) return
        if (!inflater.write(chunk)) await once(inflater, 'drain', { signal: controller.signal })
      }
      inflater.end()
    } catch (error) {
      feedError = error
      inflater.destroy(error instanceof Error ? error : new Error('PNG inflate source failed'))
    }
  })()
  let decodedBytes = 0
  try {
    for await (const data of inflater) {
      if (!(data instanceof Uint8Array)) throw invalidInput('PNG inflater returned invalid data')
      if (data.byteLength > maximumDecodedBytes - decodedBytes) {
        throw limitExceeded(`PNG decompressed data exceeds maxDecodedBytes ${maximumDecodedBytes}`)
      }
      decodedBytes += data.byteLength
      yield data
    }
    await feeding
    if (feedError !== undefined) throw feedError
  } catch (error) {
    if (error instanceof ImageError) throw error
    if (feedError instanceof ImageError) throw feedError
    throw invalidInput('PNG image data could not be decompressed')
  } finally {
    controller.abort()
    inflater.destroy()
    await feeding
  }
}

const deflateFinished = (): Error => new Error('Deflate encoder is already finished')

class NodeDeflateEncoder implements DeflateEncoder {
  readonly ownedInput?: DeflateEncoder
  readonly #deflater: Deflate
  readonly #completion: Promise<void>
  #finished = false

  constructor(
    options: DeflateOptions,
    onData: (chunk: Uint8Array) => Promise<void>,
    inputBlockBytes?: number,
  ) {
    // A write at the high-water mark waits for drain. Leave room for one
    // filtered block while the pipeline produces the next, up to 128 KiB.
    const writableHighWaterMark =
      inputBlockBytes !== undefined &&
      Number.isSafeInteger(inputBlockBytes) &&
      inputBlockBytes >= getDefaultHighWaterMark(false) &&
      inputBlockBytes < 128 * 1024
        ? inputBlockBytes + 1
        : undefined
    const streamOptions = { ...zlibOptions(options), writableHighWaterMark }
    const deflater = createDeflate(streamOptions)
    this.#deflater = deflater
    this.#completion = new Promise((resolve, reject) => {
      let writes = Promise.resolve()
      deflater.on('data', (chunk: unknown) => {
        deflater.pause()
        if (!(chunk instanceof Uint8Array)) {
          reject(invalidInput('Deflate compressor returned invalid data'))
          return
        }
        writes = writes.then(() => onData(chunk))
        writes.then(
          () => deflater.resume(),
          (error: unknown) => {
            reject(error)
            deflater.destroy(error instanceof Error ? error : new Error('Deflate output failed'))
          },
        )
      })
      deflater.once('error', (error: unknown) => reject(error))
      deflater.once('end', () => writes.then(resolve, reject))
    })
    if ((inputBlockBytes ?? 0) >= 128 * 1024) {
      // The native queue is too small for a full PNG batch. Give the producer one block of lookahead.
      let pending: Promise<void> | undefined
      let spare: Uint8Array | undefined
      let lookaheadBytes = 128 * 1024
      const release = () => {
        spare = undefined
      }
      this.#completion.then(release, release)
      this.ownedInput = {
        inputBuffer(length) {
          // A producer that recycles drained scratch can overlap one larger block.
          lookaheadBytes = 256 * 1024
          const previous = spare
          spare = undefined
          return previous?.length === length ? previous : undefined
        },
        write: async (data) => {
          await pending
          if (deflater.destroyed && !this.#finished) return this.#completion
          const write = this.write(data)
          if (data.length < deflater.writableHighWaterMark || data.length > lookaheadBytes)
            return write
          pending = write
          write.then(
            () => {
              spare = data
            },
            () => undefined,
          )
        },
        finish: async () => {
          await pending
          return this.finish()
        },
        abort: (reason) => this.abort(reason),
      }
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.#finished) throw deflateFinished()
    if (!this.#deflater.write(data)) await once(this.#deflater, 'drain')
  }

  async finish(): Promise<void> {
    if (this.#finished) throw deflateFinished()
    this.#finished = true
    this.#deflater.end()
    await this.#completion
  }

  async abort(reason: unknown): Promise<void> {
    this.#finished = true
    if (!this.#deflater.destroyed) {
      this.#deflater.destroy(reason instanceof Error ? reason : new Error('Deflate aborted'))
    }
    try {
      await this.#completion
    } catch {
      // The pipeline reports the original operation failure.
    }
  }
}

export const createNodeRuntime = (options: Readonly<NodeRuntimeOptions> = {}): ImageRuntime =>
  Object.freeze({
    availableParallelism,
    createTemporaryStore: createTemporaryStoreFactory(options),
    createDeflateEncoder(
      options: DeflateOptions,
      onData: (chunk: Uint8Array) => Promise<void>,
      inputBlockBytes?: number,
    ): DeflateEncoder {
      return new NodeDeflateEncoder(options, onData, inputBlockBytes)
    },
    async createParallelDeflateEncoder(
      options: DeflateOptions,
      onData: (chunk: Uint8Array) => Promise<void>,
      threads: number,
      inputBytes: number,
    ): Promise<DeflateEncoder | undefined> {
      // libuv defaults to four threads. Keep the per-image memory bound on larger pools too.
      const poolSize = Number(process.env.UV_THREADPOOL_SIZE ?? 4)
      if (!Number.isSafeInteger(threads) || !Number.isSafeInteger(poolSize)) return undefined
      const jobs = Math.min(threads, poolSize, 4)
      if (jobs < 2) return undefined
      const { ParallelDeflateEncoder, deflateChunkBytes } = await import(
        './node-parallel-deflate.ts'
      )
      return inputBytes > deflateChunkBytes
        ? new ParallelDeflateEncoder(jobs, zlibOptions(options), onData)
        : undefined
    },
    async deflate(data: Uint8Array, options: DeflateOptions): Promise<Uint8Array> {
      return Uint8Array.from(deflateSync(data, zlibOptions(options)))
    },
  })

export const nodeRuntime: ImageRuntime = createNodeRuntime()
