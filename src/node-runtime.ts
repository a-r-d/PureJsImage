import { once } from 'node:events'
import type { FileHandle } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultHighWaterMark } from 'node:stream'
import { constants, createDeflate, createInflate, deflateSync, type ZlibOptions } from 'node:zlib'

import { ImageError, invalidInput, limitExceeded } from './errors.ts'
import { MemoryTemporaryStore } from './memory-temporary-store.ts'
import type { NodeImageLibraryOptions } from './node-options.ts'
import type {
  DeflateEncoder,
  DeflateInputBatch,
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
  readonly #maxMemoryBytes: number | undefined
  #file: NodeTemporaryFile | undefined
  #memory: MemoryTemporaryStore | undefined
  #maximumWrittenEnd = 0
  #closed = false

  constructor(
    directory: string,
    file: NodeTemporaryFile,
    expectedBytes: number,
    maxMemoryBytes?: number,
  ) {
    this.#maxMemoryBytes = maxMemoryBytes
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
    const memory = new MemoryTemporaryStore(this.#expectedBytes, this.#maxMemoryBytes)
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
    return new NodeTemporaryStore(directory, file, options.expectedBytes, options.maxMemoryBytes)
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
    return new MemoryTemporaryStore(options.expectedBytes, options.maxMemoryBytes)
  }
}

const streamError = (reason: unknown, message: string): Error =>
  reason instanceof Error ? reason : new Error(message)

const zlibOptions = (options: DeflateOptions): ZlibOptions => ({
  level: options.level,
  strategy: options.strategy === 'rle' ? constants.Z_RLE : undefined,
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
      inflater.destroy(streamError(error, 'PNG inflate source failed'))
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

// Only these bundled zlib builds have been checked for identical IDAT boundaries.
const supportsPngBuffering =
  process.arch === 'x64' &&
  (process.versions.zlib === '1.3.1-e00f703' || process.versions.zlib === '1.4-02826db') &&
  process.config.variables.node_shared_zlib === false

const createDeflateEncoder = (
  options: DeflateOptions,
  onData: (chunk: Uint8Array) => Promise<void>,
  inputBlockBytes = 0,
  buffering?: DeflateInputBatch,
  framedOutput?: (output: Uint8Array) => Promise<void>,
): DeflateEncoder => {
  // A write at the high-water mark waits for drain. Leave room for one
  // filtered block while the pipeline produces the next, up to 128 KiB.
  const writableHighWaterMark =
    Number.isSafeInteger(inputBlockBytes) &&
    inputBlockBytes >= getDefaultHighWaterMark(false) &&
    inputBlockBytes < 128 * 1024
      ? inputBlockBytes + 1
      : undefined
  const wideOutput = supportsPngBuffering && framedOutput
  const streamOptions = {
    ...zlibOptions(options),
    writableHighWaterMark,
    chunkSize: wideOutput ? 256 * 1024 : undefined,
  }
  const deflater = createDeflate(streamOptions)
  const completion = new Promise<void>((resolve, reject) => {
    let writes = Promise.resolve()
    deflater.on('data', (chunk: unknown) => {
      deflater.pause()
      writes = writes.then(() => {
        if (!(chunk instanceof Uint8Array))
          throw invalidInput('Deflate compressor returned invalid data')
        return (wideOutput || onData)(chunk)
      })
      writes.then(
        () => deflater.resume(),
        (error: unknown) => {
          reject(error)
          deflater.destroy(streamError(error, 'Deflate output failed'))
        },
      )
    })
    deflater.once('error', reject)
    deflater.once('end', () => resolve(writes))
  })
  // A sink can fail while the producer is awaiting its next input block.
  // Observe rejection now. The original promise still reports it to the writer.
  let spare: Uint8Array | undefined
  const release = () => {
    spare = undefined
  }
  void completion.then(release, release)

  if (supportsPngBuffering && buffering) {
    const vector: NonNullable<typeof deflater._writev> = (entries, done) =>
      buffering.write(entries, (bytes, next) => deflater._write(bytes, 'binary', next), done)
    // Writable selects a vector at the end of its running write. A real drain
    // keeps the queued inputs non-final. Tiny inputs fit in one final block.
    Object.defineProperty(deflater, '_writev', {
      get: () => (deflater.writableNeedDrain || buffering.singleBlock ? vector : undefined),
    })
  }
  let finished = false
  const writer: DeflateEncoder = {
    async write(data) {
      if (finished) throw deflateFinished()
      if (deflater.destroyed) return completion
      if (!deflater.write(data)) await once(deflater, 'drain')
    },
    async finish() {
      if (finished) throw deflateFinished()
      finished = true
      if (!deflater.destroyed) deflater.end()
      await completion
    },
    async abort(reason) {
      finished = true
      deflater.destroy(streamError(reason, 'Deflate aborted'))
      try {
        await completion
      } catch {
        // The pipeline reports the original operation failure.
      }
    },
  }
  if (!(inputBlockBytes >= 128 * 1024)) return writer

  // The native queue is too small for a full PNG batch. Give the producer one block of lookahead.
  let pending: Promise<void> | undefined
  let lookaheadBytes = 128 * 1024
  return {
    ...writer,
    ownedInput: {
      inputBuffer(length) {
        // Recyclable input can overlap one RGBA8 band up to 4096 pixels
        // wide, including the filter byte on each of its 32 scanlines.
        lookaheadBytes = (4096 * 4 + 1) * 32
        const previous = spare
        spare = undefined
        return previous?.length === length ? previous : undefined
      },
      async write(data) {
        await pending
        const write = writer.write(data)
        // Several short writes can fill the queue together. Only recycle
        // the last input if its write really waits for a native drain.
        if (!deflater.writableNeedDrain || data.length > lookaheadBytes) return write
        pending = write
        write.then(
          () => {
            spare = data
          },
          () => undefined,
        )
      },
      async finish() {
        await pending
        return writer.finish()
      },
      abort: writer.abort,
    },
  }
}

const codecWorkers = () => import('./node-codec-workers.ts')

export const createNodeRuntime = (options: Readonly<NodeRuntimeOptions> = {}): ImageRuntime =>
  Object.freeze<ImageRuntime>({
    availableParallelism,
    async createJpegXlWorker() {
      return (await codecWorkers()).startWorker<Uint8Array>('./node-jpegxl-worker')
    },
    async createAvifGridWorker(options) {
      return (await codecWorkers()).createNodeAvifGridWorker(options)
    },
    async createAvifDecodeWorker() {
      return (await codecWorkers()).createNodeAvifDecodeWorker()
    },
    async createAvifAlphaWorker(options, band, fallback) {
      return (await codecWorkers()).createNodeAvifAlphaWorker(options, band, fallback)
    },
    createTemporaryStore: createTemporaryStoreFactory(options),
    createDeflateEncoder,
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
