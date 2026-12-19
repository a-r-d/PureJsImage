import type { BigIntStats } from 'node:fs'
import { type FileHandle, open, stat } from 'node:fs/promises'
import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import { invalidInput, truncatedInput } from './errors.ts'
import type { ImageLimits } from './limits.ts'
import { validateInputSize } from './limits.ts'
import {
  BufferedSource,
  createImageSource as createPortableImageSource,
  type ImageSource,
  type ImageSourceReadOptions,
  localPageBytes,
  localPageReads,
  type ImageInput as PortableImageInput,
  readLength,
  sourceSessionEnd,
  sourceSessionStart,
  stableSourceBuffers,
} from './source.ts'
import type { LocalFileSourceIdentity } from './source-identity-contract.ts'
import { imageSourceIdentity, localFileChecks } from './source-identity-contract.ts'

export type ImageInput = PortableImageInput | string

// Track only actual Node file handles. Custom source identities can be supplied
// by callers and are not proof that a source is backed by a local file.
interface LocalFile {
  readonly path: string
  readonly dev: bigint
  readonly ino: bigint
  readonly mtimeNs: bigint
}
export const localFiles = new WeakMap<ImageSource, LocalFile>()

function checkFile(original: LocalFile | undefined, size: number, current: BigIntStats) {
  if (
    !original ||
    original.dev !== current.dev ||
    original.ino !== current.ino ||
    original.mtimeNs !== current.mtimeNs ||
    size !== Number(current.size)
  )
    throw invalidInput('Image file changed after opening')
}

export class FileSource implements ImageSource {
  readonly path: string
  readonly size: number
  readonly [stableSourceBuffers] = true
  readonly #identity: LocalFileSourceIdentity
  #handle: Promise<FileHandle> | undefined
  #samplePages?: BufferedSource
  #sessions = 0

  private constructor(path: string, size: number, lastModified: number) {
    this.path = path
    this.size = size
    this.#identity = Object.freeze({
      kind: 'local-file',
      strength: 'weak',
      stability: 'metadata',
      nameOrPath: path,
      size,
      lastModified,
    })
  }

  static async open(path: string, options: Readonly<AbortOptions> = {}): Promise<FileSource> {
    throwIfAborted(options.signal)
    const file = await stat(path, { bigint: true })
    throwIfAborted(options.signal)
    if (!file.isFile()) throw invalidInput(`Image path is not a file: ${path}`)
    const size = Number(file.size)
    const source = new FileSource(path, size, Number(file.mtimeNs) / 1e6)
    const original = { path, dev: file.dev, ino: file.ino, mtimeNs: file.mtimeNs }
    localFiles.set(source, original)
    localFileChecks.set(source.#identity, async () => {
      const current = await stat(path, { bigint: true }).catch(() => {
        throw invalidInput('Cannot verify the opened image file')
      })
      checkFile(original, size, current)
    })
    return source
  }

  [imageSourceIdentity](): LocalFileSourceIdentity {
    return this.#identity
  }

  async read(
    offset: number,
    length: number,
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array<ArrayBuffer>> {
    throwIfAborted(options.signal)
    const available = readLength(this.size, offset, length)
    if (available === 0) return new Uint8Array()
    const shared = this.#sessions > 0
    const file = await (shared ? this.#sharedHandle() : this.#openHandle())
    try {
      if (shared && options[localPageReads]) {
        // Validate the opened file before using pages from an earlier selection.
        // Fill at most four pages through ordinary reads without the hint.
        this.#samplePages ??= new BufferedSource(this, localPageBytes)
        const signal = options.signal
        return Uint8Array.from(
          await this.#samplePages.read(offset, available, signal === undefined ? {} : { signal }),
        )
      }
      const output = new Uint8Array(available)
      for (let read = 0; read < available; ) {
        const { bytesRead } = await file.read(output, read, available - read, offset + read)
        throwIfAborted(options.signal)
        if (bytesRead === 0)
          throw truncatedInput(`Expected ${available} bytes at offset ${offset}, received ${read}`)
        read += bytesRead
      }
      return output
    } finally {
      if (!shared) await file.close()
    }
  }

  [sourceSessionStart](): void {
    this.#sessions += 1
  }

  async [sourceSessionEnd](): Promise<void> {
    if (this.#sessions < 1) throw new Error('File source session is not active')
    this.#sessions -= 1
    if (this.#sessions !== 0 || !this.#handle) return
    const handle = this.#handle
    this.#handle = undefined
    await (await handle).close()
  }

  async #openHandle(): Promise<FileHandle> {
    const handle = await open(this.path, 'r')
    try {
      // BufferedSource can still hold pages from an earlier session. Check
      // the opened file itself so a rename cannot mix two uploads.
      checkFile(localFiles.get(this), this.size, await handle.stat({ bigint: true }))
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async #sharedHandle(): Promise<FileHandle> {
    // Publish the pending open before yielding so concurrent readers share one descriptor.
    this.#handle ??= this.#openHandle()
    const handle = this.#handle
    try {
      return await handle
    } catch (error) {
      if (this.#handle === handle) this.#handle = undefined
      throw error
    }
  }
}

export const createImageSource = async (
  input: ImageInput,
  limits: ImageLimits,
  options: Readonly<AbortOptions> = {},
): Promise<ImageSource> => {
  throwIfAborted(options.signal)
  if (typeof input !== 'string' && !(input instanceof FileSource))
    return createPortableImageSource(input, limits, options)
  const source = typeof input === 'string' ? await FileSource.open(input, options) : input
  validateInputSize(source.size, limits)
  throwIfAborted(options.signal)
  const result =
    typeof input === 'string'
      ? new BufferedSource(source)
      : await createPortableImageSource(source, limits, options)
  const file = localFiles.get(source)
  if (file) localFiles.set(result, file)
  return result
}
