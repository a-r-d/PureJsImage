import { invalidInput } from './errors.ts'
import { localFiles } from './node-source.ts'
import type { ImageSink } from './sink.ts'
import { Uint8ArraySink } from './sink.ts'
import type { ImageSource } from './source.ts'

export class BufferSink implements ImageSink {
  readonly #sink = new Uint8ArraySink()

  async write(chunk: Uint8Array): Promise<void> {
    await this.#sink.write(chunk)
  }

  async close(): Promise<void> {
    await this.#sink.close()
  }

  async abort(reason: unknown): Promise<void> {
    await this.#sink.abort(reason)
  }

  toBuffer(): Uint8Array {
    const data = this.#sink.toUint8Array()
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  }
}

export class FileSink implements ImageSink {
  readonly #path: string
  #handle: import('node:fs/promises').FileHandle | undefined

  readonly #input: ReturnType<typeof localFiles.get>
  constructor(path: string, source?: ImageSource) {
    this.#path = path
    this.#input = source && localFiles.get(source)
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (!this.#handle) {
      const { open, constants } = await import('node:fs/promises')
      if (!this.#input) this.#handle = await open(this.#path, 'w')
      else {
        // Compare open files before truncation, including symlinks and hard links.
        // Never attach a rejected handle to the sink: abort() removes partial output.
        const file = await open(this.#path, constants.O_CREAT | constants.O_WRONLY)
        try {
          const { dev, ino } = await file.stat({ bigint: true })
          if (dev === this.#input.dev && ino === this.#input.ino)
            throw invalidInput('Output path must differ from the input file')
          await file.truncate(0)
          this.#handle = file
        } catch (error) {
          await file.close()
          throw error
        }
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
    await this.close()
    const { rm } = await import('node:fs/promises')
    await rm(this.#path, { force: true })
  }
}
