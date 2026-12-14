import { type AbortOptions, throwIfAborted } from './abort.ts'
import type { EncodeRequest, ImageDecoder, ImageEncoder } from './codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import { imageExecutionPlanInput } from './execution-plan-contract.ts'
import { abortableSink, executePipeline } from './executor.ts'
import type { Image } from './image-core.ts'
import { createResizeOperation, type PipelineOperation } from './pipeline.ts'
import { type PixelBlock, pixelBytesPerPixel } from './pixel.ts'
import { type ImageSink, sinkSignal } from './sink.ts'
import { bindImageSourceSignal, withSourceSession } from './source.ts'

export interface SizeTargetOptions extends AbortOptions {
  /** Complete encoded file size, including metadata and container overhead. */
  readonly maxBytes: number
  /** Lowest allowed quality, default 1. The encoder's quality sets the ceiling (default 100). */
  readonly minQuality?: number
  /** Total encodes across both sizes, from 1 to 100. Defaults to 10. */
  readonly maxAttempts?: number
  /** Cache up to this many bytes of downscaled samples. Default 8 MiB. Zero disables reuse. */
  readonly maxCacheBytes?: number
  /** Allow a second, proportionally smaller size if the quality floor misses the target. */
  readonly fallbackWidth?: number
  /** Receives only the selected file. Omit to collect the bytes in data. */
  readonly sink?: ImageSink
}

export interface SizeTargetResult {
  readonly format: 'jpeg' | 'webp'
  readonly width: number
  readonly height: number
  readonly quality: number
  readonly bytes: number
  readonly attempts: number
  readonly data?: Uint8Array
}

// Never allocate the caller's entire budget up front. Once a file overflows,
// discard its chunks but finish consuming rows so validation and caching still run.
class TrialSink implements ImageSink {
  readonly chunks: Uint8Array[] = []
  readonly limit: number
  bytes = 0

  constructor(limit: number) {
    this.limit = limit
  }

  async write(chunk: Uint8Array) {
    if (this.bytes > this.limit || !chunk.length) return
    this.bytes += chunk.length
    if (this.bytes > this.limit) this.chunks.length = 0
    else this.chunks.push(Uint8Array.from(chunk))
  }

  async close() {}
  async abort() {
    this.chunks.length = 0
  }
}

interface CachedRows {
  readonly request: EncodeRequest
  readonly pixels: PixelBlock
}

// Copy only the rendered samples. In particular, never retain a decoder-owned
// view, its release callback, or the padding around a cropped row.
const captureRows = (encoder: ImageEncoder, { stride, data }: PixelBlock): ImageEncoder => {
  return {
    async write(block) {
      await encoder.write(block)
      const start = block.y * stride
      if (block.stride === stride) data.set(block.data.subarray(0, block.height * stride), start)
      else {
        for (let y = 0; y < block.height; y++) {
          const from = y * block.stride
          data.set(block.data.subarray(from, from + stride), start + y * stride)
        }
      }
    },
    finish: () => encoder.finish(),
    async abort(reason) {
      await encoder.abort?.(reason)
    },
  }
}

interface Candidate {
  readonly file: TrialSink
  readonly width: number
  readonly height: number
  readonly quality: number
}

// Probe both endpoints, then bisect. After the bracket closes, check the
// nearest untested qualities above the best fit. Size can reverse or plateau.
const findQuality = async (
  attempt: (quality: number) => Promise<Candidate>,
  limit: number,
  floor: number,
  ceiling: number,
  remaining: number,
  smallerWidth?: number,
): Promise<Candidate | undefined> => {
  const tried = new Uint8Array(101)
  let high = ceiling
  let quality = ceiling
  let best: Candidate | undefined
  for (let i = 0; i < remaining; i++) {
    const candidate = await attempt(quality)
    tried[quality] = 1
    if (candidate.file.bytes <= limit) {
      best = candidate
      if (quality === ceiling) break
    } else {
      if (quality === floor && smallerWidth !== undefined && smallerWidth < candidate.width)
        return undefined
      high = Math.min(high, quality - 1)
    }
    const low = best ? best.quality + 1 : floor
    if (!tried[floor]) quality = floor
    else if (low <= high) quality = Math.floor((low + high) / 2)
    else {
      quality = low
      while (quality <= ceiling && tried[quality]) quality++
      if (quality > ceiling) break
    }
  }
  return best
}

const deliver = async (file: TrialSink, sink?: ImageSink, signal?: AbortSignal) => {
  throwIfAborted(signal)
  if (!sink) {
    const data = new Uint8Array(file.bytes)
    let offset = 0
    for (const chunk of file.chunks) {
      data.set(chunk, offset)
      offset += chunk.length
    }
    return data
  }
  try {
    if (signal) sink[sinkSignal]?.(signal)
    for (const chunk of file.chunks) {
      await sink.write(chunk)
      throwIfAborted(signal)
    }
    await sink.close()
  } catch (error) {
    try {
      await sink.abort(error)
    } catch {}
    throw error
  }
}

const positiveInteger = (value: number, name: string, maximum = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
    throw invalidInput(`${name} must be an integer from 1 to ${maximum}`)
}

export function encodeToSize<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: SizeTargetOptions & { readonly sink?: never },
): Promise<SizeTargetResult & { readonly data: Uint8Array }>
export function encodeToSize<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: SizeTargetOptions,
): Promise<SizeTargetResult>
export async function encodeToSize<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: SizeTargetOptions,
): Promise<SizeTargetResult> {
  if (!options || typeof options !== 'object') throw invalidInput('A file-size target is required')
  const {
    maxBytes,
    minQuality = 1,
    maxAttempts = 10,
    maxCacheBytes = 8 * 1024 * 1024,
    fallbackWidth,
    sink,
    signal,
  } = options
  positiveInteger(maxBytes, 'maxBytes')
  positiveInteger(maxAttempts, 'maxAttempts', 100)
  if (fallbackWidth !== undefined) positiveInteger(fallbackWidth, 'fallbackWidth')
  if (!Number.isSafeInteger(maxCacheBytes) || maxCacheBytes < 0)
    throw invalidInput('maxCacheBytes must be a non-negative safe integer')
  if (
    sink !== undefined &&
    (!sink ||
      typeof sink.write !== 'function' ||
      typeof sink.close !== 'function' ||
      typeof sink.abort !== 'function')
  )
    throw invalidInput('Invalid output sink')
  throwIfAborted(signal)
  const { context, operations } = image[imageExecutionPlanInput]()
  const encodes = operations.filter((op) => op.type === 'encode')
  const output = encodes[0]
  if (
    context.outputMode !== 'pixels' ||
    encodes.length !== 1 ||
    !output ||
    (output.format !== 'jpeg' && output.format !== 'webp') ||
    (output.format === 'webp' && output.options.lossless)
  )
    throw unsupportedOperation('Size targeting requires one still JPEG or lossy WebP output')
  const { format } = output
  const ceiling = output.options.quality ?? 100
  positiveInteger(minQuality, 'minQuality', ceiling)
  const binding = context.registry.getPixelOutput(format)
  if (!binding?.codec.createEncoder)
    throw unsupportedOperation(`${format} encoding is not implemented`)
  const create = binding.encoder(binding.codec.createEncoder).bind(binding.codec)
  const source = bindImageSourceSignal(context.source, signal)
  const stages: PipelineOperation[] = operations.filter((op) => op.type !== 'encode')
  const cacheLimit = Math.min(maxCacheBytes, context.limits.maxDecodedBytes)
  let attempts = 0
  let width = 0

  const search = async (smallerWidth?: number): Promise<Candidate | undefined> => {
    let cache: CachedRows | undefined
    let height = 0
    const capture = (encoder: ImageEncoder, request: EncodeRequest, decoder: ImageDecoder) => {
      width = request.width
      height = request.height
      const stride = width * pixelBytesPerPixel(request.pixelFormat)
      if (
        attempts === maxAttempts ||
        ceiling === minQuality ||
        width * height >= decoder.width * decoder.height ||
        stride * height > cacheLimit
      )
        return encoder
      const pixels = {
        x: 0,
        y: 0,
        width,
        height,
        format: request.pixelFormat,
        stride,
        data: new Uint8Array(stride * height),
      }
      cache = { request, pixels }
      return captureRows(encoder, pixels)
    }

    const attempt = async (quality: number) => {
      throwIfAborted(signal)
      attempts++
      const file = new TrialSink(maxBytes)
      if (!cache) {
        const operation: PipelineOperation = { ...output, options: { ...output.options, quality } }
        await executePipeline(
          { ...context, source },
          [...stages, operation],
          file,
          signal ? { signal } : {},
          capture,
        )
      } else {
        const { request, pixels } = cache
        const negotiated = request.options
        if (!negotiated || typeof negotiated !== 'object')
          throw invalidInput('Invalid encoder options')
        const encoder = await create(abortableSink(file, signal), {
          ...request,
          options: { ...negotiated, quality },
        })
        try {
          throwIfAborted(signal)
          await encoder.write(pixels)
          throwIfAborted(signal)
          await encoder.finish()
        } catch (error) {
          try {
            await encoder.abort?.(error)
          } catch {}
          throw error
        }
      }
      throwIfAborted(signal)
      return { file, quality, width, height }
    }

    const remaining = maxAttempts - attempts
    // When only one fallback attempt remains, give the smaller image its best chance to fit.
    const upper = remaining === 1 && attempts > 0 ? minQuality : ceiling
    return findQuality(attempt, maxBytes, minQuality, upper, remaining, smallerWidth)
  }

  const winner = await withSourceSession(source, async () => {
    const first = await search(fallbackWidth)
    if (first || !fallbackWidth || fallbackWidth >= width || attempts >= maxAttempts) return first
    stages.push(createResizeOperation({ width: fallbackWidth, withoutEnlargement: true }))
    return search()
  })
  if (!winner) throw limitExceeded(`No output fit maxBytes=${maxBytes} in ${attempts} attempts`)
  const { file, ...selected } = winner
  const data = await deliver(file, sink, signal)
  return { format, ...selected, bytes: file.bytes, attempts, ...(data && { data }) }
}
