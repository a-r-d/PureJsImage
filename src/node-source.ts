import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import { invalidInput } from './errors.ts'
import type { ImageLimits } from './limits.ts'
import { validateInputSize } from './limits.ts'
import {
  BufferedSource,
  createImageSource as createPortableImageSource,
  type ImageSource,
  type ImageSourceReadOptions,
  type ImageInput as PortableImageInput,
  sourceSessionEnd,
  sourceSessionStart,
  stableSourceBuffers,
} from './source.ts'
import type { LocalFileSourceIdentity } from './source-identity-contract.ts'
import { imageSourceIdentity } from './source-identity-contract.ts'

export type ImageInput = PortableImageInput | string

const availableLength = (size: number, offset: number, length: number): number => {
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw invalidInput('Read offset must be non-negative')
  if (!Number.isSafeInteger(length) || length < 0)
    throw invalidInput('Read length must be non-negative')
  return offset >= size ? 0 : Math.min(length, size - offset)
}

// Track only actual Node file handles. Custom source identities can be supplied
// by callers and are not proof that a source is backed by a local file.
export const localFiles = new WeakMap<ImageSource, { dev: bigint; ino: bigint }>()

export class FileSource implements ImageSource {
  readonly path: string
  readonly size: number
  readonly [stableSourceBuffers] = true
  readonly #identity: LocalFileSourceIdentity
  #handle: Promise<import('node:fs/promises').FileHandle> | undefined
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
    const { stat } = await import('node:fs/promises')
    const file = await stat(path, { bigint: true })
    throwIfAborted(options.signal)
    if (!file.isFile()) throw invalidInput(`Image path is not a file: ${path}`)
    const source = new FileSource(path, Number(file.size), Number(file.mtimeNs) / 1e6)
    localFiles.set(source, { dev: file.dev, ino: file.ino })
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
    const available = availableLength(this.size, offset, length)
    if (available === 0) return new Uint8Array()
    if (this.#sessions === 0) {
      const { open } = await import('node:fs/promises')
      const file = await open(this.path, 'r')
      try {
        const data = await this.#read(file, offset, available)
        throwIfAborted(options.signal)
        return data
      } finally {
        await file.close()
      }
    }
    const data = await this.#read(await this.#sharedHandle(), offset, available)
    throwIfAborted(options.signal)
    return data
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

  async #sharedHandle(): Promise<import('node:fs/promises').FileHandle> {
    // Publish the pending open before yielding so concurrent readers share one descriptor.
    this.#handle ??= import('node:fs/promises').then(({ open }) => open(this.path, 'r'))
    const handle = this.#handle
    try {
      return await handle
    } catch (error) {
      if (this.#handle === handle) this.#handle = undefined
      throw error
    }
  }

  async #read(
    file: import('node:fs/promises').FileHandle,
    offset: number,
    available: number,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const output = new Uint8Array(available)
    const { bytesRead } = await file.read(output, 0, available, offset)
    return output.subarray(0, bytesRead)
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
