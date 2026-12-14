import { constants, type FileHandle, open, rm, stat } from 'node:fs/promises'
import { invalidInput } from './errors.ts'
import { localFiles } from './node-source.ts'
import type { ImageSink } from './sink.ts'
import { Uint8ArraySink } from './sink.ts'
import type { ImageSource } from './source.ts'

export class BufferSink implements ImageSink {
  readonly #sink = new Uint8ArraySink()

  write(chunk: Uint8Array): Promise<void> {
    return this.#sink.write(chunk)
  }

  close(): Promise<void> {
    return this.#sink.close()
  }

  abort(reason: unknown): Promise<void> {
    return this.#sink.abort(reason)
  }

  toBuffer(): Uint8Array {
    const data = this.#sink.toUint8Array()
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  }
}

type FileIdentity = { dev: bigint; ino: bigint }

const sameFile = (a: FileIdentity, b: FileIdentity) => a.dev === b.dev && a.ino === b.ino

async function pathMatchesFile(path: string, file: FileIdentity) {
  try {
    return sameFile(await stat(path, { bigint: true }), file)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

export class FileSink implements ImageSink {
  readonly #path: string
  #handle: FileHandle | undefined

  readonly #input: ReturnType<typeof localFiles.get>
  constructor(path: string, source?: ImageSource) {
    this.#path = path
    this.#input = source && localFiles.get(source)
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (!this.#handle) {
      const flags = this.#input ? constants.O_CREAT | constants.O_WRONLY : 'w'
      const file = await open(this.#path, flags)
      try {
        if (this.#input) {
          // An upload may have been replaced since open(). Protect both files and their aliases.
          const output = await file.stat({ bigint: true })
          if (sameFile(output, this.#input) || (await pathMatchesFile(this.#input.path, output)))
            throw invalidInput('Output path must differ from the input file')
          await file.truncate(0)
        }
        // Only attach a handle once abort() can safely remove partial output.
        this.#handle = file
      } catch (error) {
        await file.close()
        throw error
      }
    }
    let offset = 0
    while (offset < chunk.byteLength) {
      const { bytesWritten } = await this.#handle.write(chunk, offset, chunk.byteLength - offset)
      if (bytesWritten === 0) throw new Error('File sink could not make write progress')
      offset += bytesWritten
    }
  }

  async close(): Promise<void> {
    await this.#handle?.close()
    this.#handle = undefined
  }

  async abort(): Promise<void> {
    if (!this.#handle) return
    try {
      const output = await this.#handle.stat({ bigint: true })
      // A newer writer may already have renamed its result over this path.
      if (await pathMatchesFile(this.#path, output)) await rm(this.#path, { force: true })
    } finally {
      await this.close()
    }
  }
}
