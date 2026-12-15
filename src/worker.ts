import type {
  CropOptions,
  ImageLibrary,
  ImageLimitOptions,
  ResizeFit,
  ResizeKernel,
} from './browser.ts'
import { encodeToSize, type SizeTargetOptions } from './encode-to-size.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import { resolveLimits } from './limits.ts'
import { Uint8ArraySink } from './sink.ts'

type WorkerSizeTarget = Pick<
  SizeTargetOptions,
  'maxBytes' | 'minQuality' | 'maxAttempts' | 'fallbackWidth'
>

export type ImageWorkerJob = {
  /** Apply EXIF orientation before interpreting crop coordinates and resize dimensions. */
  readonly autoOrient?: boolean
  readonly crop?: CropOptions
  readonly resize?: (
    | { readonly width: number; readonly height?: number }
    | { readonly height: number; readonly width?: number }
  ) & {
    readonly fit?: ResizeFit
    readonly kernel?: ResizeKernel
    readonly withoutEnlargement?: boolean | 'clamp'
    readonly withoutReduction?: boolean
  }
} & (
  | { readonly format: 'png'; readonly quality?: never; readonly sizeTarget?: never }
  | {
      readonly format: 'jpeg' | 'webp' | 'avif'
      readonly quality?: number
      readonly sizeTarget?: never
    }
  | {
      readonly format: 'jpeg' | 'webp'
      readonly quality?: number
      /** Search up to quality (default 100) for a file within both byte limits. */
      readonly sizeTarget: WorkerSizeTarget
    }
)

export type ImageWorkerProgress = 'opening' | 'processing' | 'writing'
export interface ImageWorkerRunOptions {
  readonly signal?: AbortSignal
  /** Give up the entire ArrayBuffer as soon as the job is accepted, even while queued. */
  readonly transfer?: boolean
  readonly onProgress?: (stage: ImageWorkerProgress) => void
}

export interface ImageWorker {
  run(
    input: Uint8Array | ArrayBuffer | Blob,
    job: ImageWorkerJob,
    options?: ImageWorkerRunOptions,
  ): Promise<Uint8Array>
  close(): void
}

const byteLimit = 32 * 1024 * 1024
const nonnegative = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw invalidInput(`${name} must be a nonnegative safe integer`)
  return value
}
const positive = (value: unknown, name: string, maximum = Number.MAX_SAFE_INTEGER): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw invalidInput(`${name} must be a positive integer`)
  if (value > maximum) throw invalidInput(`${name} must be at most ${maximum}`)
  return value
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const readSizeTarget = (value: unknown, quality = 100): WorkerSizeTarget => {
  if (!record(value)) throw invalidInput('Invalid size target')
  const { maxBytes, minQuality, maxAttempts, fallbackWidth } = value
  return {
    maxBytes: positive(maxBytes, 'maxBytes'),
    ...(minQuality !== undefined && { minQuality: positive(minQuality, 'minQuality', quality) }),
    ...(maxAttempts !== undefined && { maxAttempts: positive(maxAttempts, 'maxAttempts', 100) }),
    ...(fallbackWidth !== undefined && { fallbackWidth: positive(fallbackWidth, 'fallbackWidth') }),
  }
}

// Only copy the small set of fields the worker understands. Queued jobs
// must neither retain caller-owned objects nor clone extra binary payloads.
const readJob = (value: unknown): ImageWorkerJob => {
  if (!record(value)) throw invalidInput('Expected an image worker job')
  const { format, quality, autoOrient, crop, resize, sizeTarget } = value
  if (format !== 'png' && format !== 'jpeg' && format !== 'avif' && format !== 'webp')
    throw invalidInput('Unknown worker output format')
  if (autoOrient !== undefined && typeof autoOrient !== 'boolean')
    throw invalidInput('Invalid autoOrient')
  if (quality !== undefined && format === 'png') throw invalidInput('Invalid worker output quality')
  const ceiling = quality === undefined ? undefined : positive(quality, 'quality', 100)
  const options = ceiling === undefined ? {} : { quality: ceiling }
  let job: ImageWorkerJob
  if (sizeTarget !== undefined) {
    if (format !== 'jpeg' && format !== 'webp')
      throw invalidInput('Size targeting requires JPEG or WebP')
    job = { format, ...options, sizeTarget: readSizeTarget(sizeTarget, ceiling) }
  } else {
    job = format === 'png' ? { format } : { format, ...options }
  }
  let region: CropOptions | undefined
  if (crop !== undefined) {
    if (!record(crop)) throw invalidInput('Invalid crop')
    const { x, y, width, height } = crop
    region = {
      x: nonnegative(x, 'crop.x'),
      y: nonnegative(y, 'crop.y'),
      width: positive(width, 'crop.width'),
      height: positive(height, 'crop.height'),
    }
  }
  const output = { ...job, ...(autoOrient && { autoOrient }), ...(region && { crop: region }) }
  if (resize === undefined) return output
  if (!record(resize)) throw invalidInput('Invalid resize')
  const { width: w, height: h, fit, kernel, withoutEnlargement, withoutReduction } = resize
  const width = w === undefined ? undefined : positive(w, 'resize.width')
  const height = h === undefined ? undefined : positive(h, 'resize.height')
  if (
    (fit !== undefined && (width === undefined || height === undefined)) ||
    (fit !== undefined &&
      fit !== 'contain' &&
      fit !== 'cover' &&
      fit !== 'inside' &&
      fit !== 'outside' &&
      fit !== 'fill') ||
    (kernel !== undefined &&
      kernel !== 'bilinear' &&
      kernel !== 'nearest' &&
      kernel !== 'lanczos3' &&
      kernel !== 'cubic' &&
      kernel !== 'bicubic' &&
      kernel !== 'mitchell' &&
      kernel !== 'lanczos2') ||
    (withoutEnlargement !== undefined &&
      withoutEnlargement !== 'clamp' &&
      typeof withoutEnlargement !== 'boolean') ||
    (withoutReduction !== undefined && typeof withoutReduction !== 'boolean')
  )
    throw invalidInput('Invalid resize')
  const dimensions =
    typeof width === 'number'
      ? { width, ...(height !== undefined && { height }) }
      : typeof height === 'number'
        ? { height }
        : undefined
  if (!dimensions) throw invalidInput('Missing resize dimensions')
  return {
    ...output,
    resize: {
      ...dimensions,
      ...(fit && { fit }),
      ...(kernel && { kernel }),
      ...(withoutEnlargement !== undefined && { withoutEnlargement }),
      ...(withoutReduction !== undefined && { withoutReduction }),
    },
  }
}

type Payload = Blob | ArrayBuffer
const inputSize = (input: Payload | Uint8Array) =>
  input instanceof Blob ? input.size : input.byteLength

const checkInputSize = (size: number, limit: number): void => {
  // A previously transferred buffer also reports zero bytes.
  if (size === 0) throw invalidInput('Worker input is empty or detached')
  if (size > limit) throw limitExceeded('Worker input exceeds maxInputBytes')
}

const snapshot = (
  input: Uint8Array | ArrayBuffer | Blob,
  transfer: boolean,
  limit: number,
  available: number,
): Payload => {
  if (!(input instanceof Blob || input instanceof Uint8Array || input instanceof ArrayBuffer))
    throw invalidInput('Expected image bytes or a Blob')
  const size = inputSize(input)
  checkInputSize(size, limit)
  if (size > available) throw limitExceeded('Worker queue exceeds maxQueuedBytes')
  if (input instanceof Blob) {
    if (transfer) throw invalidInput('A Blob cannot be transferred')
    return input
  }
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input
  if (!transfer) return new Uint8Array(bytes).buffer
  if (
    !(bytes.buffer instanceof ArrayBuffer) ||
    bytes.byteOffset !== 0 ||
    bytes.byteLength !== bytes.buffer.byteLength
  )
    throw invalidInput('Transfer requires a view of one complete ArrayBuffer')
  return structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
}

interface Pending {
  readonly id: number
  readonly job: ImageWorkerJob
  readonly input: Payload
  readonly signal: AbortSignal | undefined
  readonly progress: ImageWorkerRunOptions['onProgress']
  readonly resolve: (output: Uint8Array) => void
  readonly reject: (error: unknown) => void
  readonly abort: () => void
}

const failure = (message: Record<string, unknown>): Error => {
  const { code, reason } = message
  const text = typeof reason === 'string' ? reason : 'Image worker failed'
  if (
    code === 'INVALID_INPUT' ||
    code === 'LIMIT_EXCEEDED' ||
    code === 'UNSUPPORTED_FORMAT' ||
    code === 'UNSUPPORTED_OPERATION' ||
    code === 'TRUNCATED_INPUT'
  )
    return new ImageError(code, text)
  return new Error(text)
}

/** Lazily create one dedicated worker. Only one pipeline runs at a time. */
export const createImageWorker = (
  create: () => Worker,
  options: {
    readonly maxQueuedJobs?: number
    /** Limit the combined input bytes of waiting jobs. Excludes the active job. */
    readonly maxQueuedBytes?: number
    readonly maxInputBytes?: number
    readonly timeoutMs?: number
  } = {},
): ImageWorker => {
  if (typeof Worker !== 'function') throw unsupportedOperation('Dedicated workers are unavailable')
  const maxBytes = positive(options.maxInputBytes ?? byteLimit, 'maxInputBytes')
  const maxQueued = nonnegative(options.maxQueuedJobs ?? 2, 'maxQueuedJobs')
  const { maxQueuedBytes } = options
  if (maxQueuedBytes !== undefined) nonnegative(maxQueuedBytes, 'maxQueuedBytes')
  const timeout = positive(options.timeoutMs ?? 120_000, 'timeoutMs')
  if (timeout > 2147483647) throw invalidInput('Worker timeout is too large')
  const queue: Pending[] = []
  let worker: Worker | undefined
  let active: Pending | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let nextId = 0
  const availableBytes = () => {
    if (maxQueuedBytes === undefined || (!active && !queue.length)) return Infinity
    let remaining = maxQueuedBytes
    for (const item of queue) {
      // After cancellation the next job owns the active slot until start() runs.
      if (!active && item === queue[0]) continue
      remaining -= inputSize(item.input)
    }
    return remaining
  }
  const stop = () => {
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      worker.terminate()
    }
    worker = undefined
  }
  const release = (item: Pending) => {
    item.signal?.removeEventListener('abort', item.abort)
    if (active === item) {
      clearTimeout(timer)
      if (worker) worker.onmessage = null
      active = undefined
    } else {
      const index = queue.indexOf(item)
      if (index >= 0) queue.splice(index, 1)
    }
    if (!closed && !active && queue.length) queueMicrotask(start)
  }
  const fail = (item: Pending, error: unknown) => {
    if (active === item) stop()
    release(item)
    item.reject(error)
  }
  // Keep the idle worker's error handlers outside the per-job closure.
  const watchErrors = (instance: Worker) => {
    instance.onerror = (event) => {
      if (instance !== worker) return
      event.preventDefault()
      if (active) fail(active, new Error(event.message || 'Image worker failed'))
      else stop()
    }
    instance.onmessageerror = () => {
      if (instance !== worker) return
      if (active) fail(active, new Error('Unreadable image worker response'))
      else stop()
    }
  }
  function start(): void {
    if (closed || active) return
    const item = queue.shift()
    if (!item) return
    active = item
    try {
      const instance = worker ?? create()
      if (active !== item) {
        instance.terminate()
        return
      }
      if (!worker) {
        worker = instance
        watchErrors(instance)
      }
      instance.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (instance !== worker || item !== active) return
        if (record(data) && data.id === item.id) {
          if (data.stage === 'opening' || data.stage === 'processing' || data.stage === 'writing') {
            try {
              item.progress?.(data.stage)
            } catch (error) {
              if (item === active) fail(item, error)
            }
            return
          }
          if (data.output instanceof ArrayBuffer) {
            release(item)
            if (item.job.sizeTarget && data.output.byteLength > item.job.sizeTarget.maxBytes) {
              item.reject(limitExceeded('Worker output exceeds maxBytes'))
              return
            }
            // Older cached workers silently ignore unfamiliar job fields.
            if (
              (item.job.autoOrient && data.autoOrient !== true) ||
              (item.job.resize?.withoutReduction && data.withoutReduction !== true) ||
              (item.job.sizeTarget && data.sizeTarget !== true)
            ) {
              item.reject(unsupportedOperation('Update the worker to support these upload options'))
              return
            }
            item.resolve(new Uint8Array(data.output))
            return
          }
          if (typeof data.reason === 'string') {
            release(item)
            item.reject(failure(data))
            return
          }
        }
        fail(item, new Error('Unexpected image worker response'))
      }
      timer = setTimeout(
        () => fail(item, new DOMException('Image worker timed out', 'TimeoutError')),
        timeout,
      )
      const { id, input, job } = item
      instance.postMessage({ id, input, job }, input instanceof ArrayBuffer ? [input] : [])
    } catch (error) {
      fail(item, error)
    }
  }
  return {
    async run(input, job, { signal, transfer = false, onProgress } = {}) {
      signal?.throwIfAborted()
      if (typeof transfer !== 'boolean') throw invalidInput('transfer must be a boolean')
      if (onProgress !== undefined && typeof onProgress !== 'function')
        throw invalidInput('onProgress must be a function')
      const request = readJob(job)
      signal?.throwIfAborted()
      if (closed) throw unsupportedOperation('Image worker is closed')
      if (queue.length + (active ? 1 : 0) >= maxQueued + 1)
        throw limitExceeded('Image worker queue is full')
      const bytes = snapshot(input, transfer, maxBytes, availableBytes())
      return new Promise<Uint8Array>((resolve, reject) => {
        const item: Pending = {
          id: nextId++,
          input: bytes,
          job: request,
          signal,
          progress: onProgress,
          resolve,
          reject,
          abort: () => fail(item, signal?.reason),
        }
        signal?.addEventListener('abort', item.abort, { once: true })
        queue.push(item)
        start()
      })
    },
    close() {
      closed = true
      stop()
      const error = new DOMException('Image worker closed', 'AbortError')
      if (active) fail(active, error)
      for (const item of queue.splice(0)) fail(item, error)
    },
  }
}

/** Install in a dedicated worker with the application's explicit codec registration. */
export const serveImageWorker = (
  library: ImageLibrary,
  options: {
    readonly limits?: ImageLimitOptions
    readonly maxOutputBytes?: number
    /** Resized samples kept for sizeTarget retries. Default 8 MiB. Zero disables caching. */
    readonly maxCacheBytes?: number
  } = {},
): void => {
  if (
    typeof document !== 'undefined' ||
    typeof globalThis.postMessage !== 'function' ||
    typeof globalThis.addEventListener !== 'function'
  )
    throw unsupportedOperation('serveImageWorker requires a dedicated worker')
  const limits = resolveLimits({
    ...options.limits,
    maxInputBytes: options.limits?.maxInputBytes ?? byteLimit,
    maxPixels: options.limits?.maxPixels ?? 16_777_216,
    maxDecodedBytes: options.limits?.maxDecodedBytes ?? 64 * 1024 * 1024,
  })
  const maxOutput = positive(options.maxOutputBytes ?? byteLimit, 'maxOutputBytes')
  const { maxCacheBytes } = options
  if (maxCacheBytes !== undefined) nonnegative(maxCacheBytes, 'maxCacheBytes')
  let busy = false
  globalThis.addEventListener('message', async ({ data }: MessageEvent<unknown>) => {
    if (!record(data) || typeof data.id !== 'number') return
    const { id, input } = data
    if (busy) {
      globalThis.postMessage({ id, reason: 'Image worker is already busy', code: 'LIMIT_EXCEEDED' })
      return
    }
    busy = true
    try {
      if (!(input instanceof ArrayBuffer || input instanceof Blob))
        throw invalidInput('Missing worker input')
      checkInputSize(inputSize(input), limits.maxInputBytes)
      const job = readJob(data.job)
      globalThis.postMessage({ id, stage: 'opening' })
      let image = await library.open(input, { limits })
      if (job.autoOrient) image = image.autoOrient()
      if (job.crop) image = image.crop(job.crop)
      if (job.resize) image = image.resize(job.resize)
      const quality = job.quality === undefined ? {} : { quality: job.quality }
      const encoded =
        job.format === 'png'
          ? image.png()
          : job.format === 'jpeg'
            ? image.jpeg(quality)
            : job.format === 'webp'
              ? image.webp(quality)
              : image.avif(quality)
      globalThis.postMessage({ id, stage: 'processing' })
      const sendOutput = (output: ArrayBufferLike) =>
        globalThis.postMessage(
          {
            id,
            output,
            autoOrient: job.autoOrient,
            withoutReduction: job.resize?.withoutReduction,
            sizeTarget: !!job.sizeTarget,
          },
          { transfer: [output] },
        )
      if (job.sizeTarget) {
        const { data } = await encodeToSize(encoded, {
          ...job.sizeTarget,
          ...(maxCacheBytes !== undefined && { maxCacheBytes }),
          maxBytes: Math.min(job.sizeTarget.maxBytes, maxOutput),
        })
        globalThis.postMessage({ id, stage: 'writing' })
        sendOutput(data.buffer)
        return
      }
      const sink = new Uint8ArraySink()
      let written = 0
      await encoded.toSink({
        write(chunk) {
          if (chunk.byteLength > maxOutput - written)
            throw limitExceeded('Worker output exceeds maxOutputBytes')
          if (written === 0 && chunk.length) globalThis.postMessage({ id, stage: 'writing' })
          written += chunk.byteLength
          return sink.write(chunk)
        },
        close: () => sink.close(),
        abort: (error) => sink.abort(error),
      })
      sendOutput(sink.toUint8Array().buffer)
    } catch (error) {
      globalThis.postMessage({
        id,
        reason: error instanceof Error ? error.message : String(error),
        code: error instanceof ImageError ? error.code : undefined,
      })
    } finally {
      busy = false
    }
  })
}
