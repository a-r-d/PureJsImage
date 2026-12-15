import {
  BasePlugin,
  type Body,
  type DefinePluginOpts,
  type Meta,
  type PluginOpts,
  type Uppy,
  type UppyFile,
} from '@uppy/core'
import { createImageWorker, type ImageWorker } from 'purejsimage/worker'
import type { JpegJob } from './jpeg.ts'

export interface ImageOptimizerOptions extends PluginOpts {
  /** Hard limit on each encoded JPEG. Defaults to 500,000 bytes. */
  maxBytes?: number
  /** Maximum size of each original JPEG. Defaults to 12,000,000 bytes. */
  maxInputBytes?: number
  /** Fit inside this width in pixels without enlarging. Default 1920. */
  maxWidth?: number
  /** Fit inside this height in pixels without enlarging. Default 1920. */
  maxHeight?: number
  /** Lowest JPEG quality to try. Default 65. */
  minQuality?: number
  /** First and highest JPEG quality to try. Default 75. */
  maxQuality?: number
  /** Total encodes across both sizes. Default 10. */
  maxAttempts?: number
  /** Try a smaller width if the first size misses the limit. Default 960. Use false to disable. */
  fallbackWidth?: number | false
  /** Apply EXIF orientation before resizing. Default true. */
  autoOrient?: boolean
  format?: 'jpeg'
  /** Return a fresh dedicated worker that calls installImageWorker(). */
  createWorker?: () => Worker
}

declare module '@uppy/core' {
  interface PluginTypeRegistry<M extends Meta, B extends Body> {
    ImageOptimizer: ImageOptimizer<M, B>
  }
}

// Both paths honor the dedicated worker's maximum input and output sizes.
const byteLimit = 32 * 1024 * 1024

type ResolvedOptions = DefinePluginOpts<
  ImageOptimizerOptions,
  Exclude<keyof ImageOptimizerOptions, keyof PluginOpts | 'createWorker'>
>

function checkInteger(value: number, name: string, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
    throw new RangeError(`${name} must be an integer from 1 to ${maximum}`)
  return value
}

function settings({
  maxBytes = 500_000,
  maxInputBytes = 12_000_000,
  maxWidth = 1920,
  maxHeight = 1920,
  format = 'jpeg',
  minQuality = 65,
  maxQuality = 75,
  maxAttempts = 10,
  autoOrient = true,
  fallbackWidth = 960,
  createWorker,
  ...plugin
}: ImageOptimizerOptions) {
  if (format !== 'jpeg') throw new TypeError('Only JPEG output is supported')
  if (typeof autoOrient !== 'boolean') throw new TypeError('autoOrient must be a boolean')
  if (createWorker !== undefined && typeof createWorker !== 'function')
    throw new TypeError('createWorker must be a function')
  checkInteger(maxInputBytes, 'maxInputBytes', byteLimit)
  const job: JpegJob = {
    format,
    autoOrient,
    quality: checkInteger(maxQuality, 'maxQuality', 100),
    resize: {
      width: checkInteger(maxWidth, 'maxWidth'),
      height: checkInteger(maxHeight, 'maxHeight'),
      fit: 'inside',
      withoutEnlargement: true,
    },
    sizeTarget: {
      maxBytes: checkInteger(maxBytes, 'maxBytes', byteLimit),
      minQuality: checkInteger(minQuality, 'minQuality', maxQuality),
      maxAttempts: checkInteger(maxAttempts, 'maxAttempts', 100),
      ...(fallbackWidth !== false && {
        fallbackWidth: checkInteger(fallbackWidth, 'fallbackWidth'),
      }),
    },
  }
  const options = {
    ...plugin,
    format,
    maxBytes,
    maxInputBytes,
    maxWidth,
    maxHeight,
    minQuality,
    maxQuality,
    maxAttempts,
    autoOrient,
    fallbackWidth,
    ...(createWorker && { createWorker }),
  }
  return { job, options }
}

export default class ImageOptimizer<M extends Meta, B extends Body> extends BasePlugin<
  ResolvedOptions,
  M,
  B
> {
  #job: JpegJob
  #worker: ImageWorker | undefined
  #prepared = new WeakSet<Blob>()
  #active = new Map<string, AbortController>()
  #installed = false

  constructor(uppy: Uppy<M, B>, options: ImageOptimizerOptions = {}) {
    const resolved = settings(options)
    super(uppy, resolved.options)
    this.#job = resolved.job
    this.id = options.id ?? 'ImageOptimizer'
    this.type = 'modifier'
  }

  override install() {
    this.#installed = true
    this.uppy.addPreProcessor(this.#prepare)
    this.uppy.on('file-removed', this.#removed)
  }

  override uninstall() {
    this.#installed = false
    this.uppy.removePreProcessor(this.#prepare)
    this.uppy.off('file-removed', this.#removed)
    this.#stop()
  }

  override setOptions(options: ImageOptimizerOptions) {
    if (options.id !== undefined && options.id !== this.id)
      throw new Error('Set the plugin id when registering ImageOptimizer')
    // Uppy forwards locale changes. Reapplying the same settings must also preserve retries.
    const current: Record<string, unknown> = { ...this.opts }
    const next = settings({ ...this.opts, ...options })
    if (
      Object.entries(options).some(
        ([key, value]) => key !== 'locale' && key !== 'id' && current[key] !== value,
      )
    ) {
      this.#stop()
      this.#job = next.job
      this.#prepared = new WeakSet()
    }
    super.setOptions({ ...options, ...next.options })
  }

  #stop() {
    for (const controller of this.#active.values()) controller.abort()
    this.#worker?.close()
    this.#worker = undefined
  }

  #removed = (file: UppyFile<M, B>) => {
    this.#active.get(file.id)?.abort()
  }

  async #encode(data: Blob, signal: AbortSignal) {
    signal.throwIfAborted()
    const { createWorker, maxInputBytes } = this.opts
    const job = this.#job
    if (createWorker) {
      this.#worker ??= createImageWorker(createWorker, { maxInputBytes })
      return this.#worker.run(data, job, { signal })
    }
    const { compress } = await import('./jpeg.ts')
    return compress(data, job, signal)
  }

  #prepare = async (ids: string[], uploadId: string) => {
    for (const id of ids) {
      const included = () => this.uppy.getState().currentUploads[uploadId]?.fileIDs.includes(id)
      if (!included()) continue
      // Uppy snapshots all hooks before the first preprocessor runs.
      if (!this.#installed) throw new Error('ImageOptimizer was removed during upload')
      const file = this.uppy.getFile(id)
      if (!file) throw new Error('File removed during upload')
      const { data, name } = file
      if (file.isRemote || !(data instanceof Blob) || file.type !== 'image/jpeg')
        throw new Error(`${name}: select a local JPEG`)
      if (this.#prepared.has(data)) continue
      if (data.size > this.opts.maxInputBytes) throw new Error(`${name}: exceeds maxInputBytes`)
      // Uppy can move a file to a retry or reuse its ID after removal.
      this.#active.get(id)?.abort()
      const controller = new AbortController()
      this.#active.set(id, controller)
      try {
        this.uppy.emit('preprocess-progress', file, {
          mode: 'indeterminate',
          message: 'Compressing JPEG',
        })
        const bytes = await this.#encode(data, controller.signal)
        controller.signal.throwIfAborted()
        if (!included()) continue
        const current = this.uppy.getFile(id)
        if (current?.data !== data) throw new Error('File changed during compression')
        if (!bytes.length || bytes.length > this.#job.sizeTarget.maxBytes)
          throw new Error('Encoded JPEG is empty or exceeds maxBytes')
        const output = new File(
          [
            bytes.buffer instanceof ArrayBuffer
              ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
              : Uint8Array.from(bytes),
          ],
          current.name,
          {
            type: 'image/jpeg',
            ...(data instanceof File && { lastModified: data.lastModified }),
          },
        )
        this.#prepared.add(output)
        this.uppy.setFileState(id, {
          data: output,
          size: output.size,
          progress: { ...current.progress, bytesTotal: output.size },
        })
      } catch (cause) {
        if (included())
          throw new Error(`${name}: ${cause instanceof Error ? cause.message : String(cause)}`, {
            cause,
          })
      } finally {
        if (this.#active.get(id) === controller) this.#active.delete(id)
        if (included()) this.uppy.emit('preprocess-complete', this.uppy.getFile(id))
      }
    }
    // Another file or progress listener could replace an earlier result while we await a later one.
    for (const id of this.uppy.getState().currentUploads[uploadId]?.fileIDs ?? []) {
      const file = this.uppy.getFile(id)
      if (
        file?.isRemote ||
        file?.type !== 'image/jpeg' ||
        !(file.data instanceof Blob) ||
        !this.#prepared.has(file.data)
      )
        throw new Error('File changed during compression. Retry the upload.')
    }
  }
}
