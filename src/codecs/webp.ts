import { animationOptions } from '../animation-options.ts'
import type {
  DecoderOptions,
  EncodeRequest,
  ImageCodec,
  ImageDecoder,
  ImageEncoder,
  PreservedMetadata,
} from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import type { ImageSink } from '../sink.ts'
import type { ImageSource } from '../source.ts'
import type { WebpAcceleration } from './webp-acceleration.ts'

import { decodeWebp, input, parseWebp, prepareWebpKernel, webpRasterInput } from './webp-input.ts'

export type {
  WebpAcceleration,
  WebpAccelerationRequest,
  WebpKernel,
} from './webp-acceleration.ts'
export {
  createWebpBitstreamDecoder,
  type ParsedWebp,
  parseWebp,
  type WebpChunk,
} from './webp-input.ts'

export const createWebpEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
  accelerations: readonly WebpAcceleration[] = [],
): Promise<ImageEncoder> => {
  const options = request.options
  const lossless =
    typeof options === 'object' &&
    options !== null &&
    'lossless' in options &&
    options.lossless === true
  const lowMemory =
    typeof options === 'object' && options !== null && 'lowMemory' in options
      ? options.lowMemory
      : undefined
  if (lowMemory !== undefined && typeof lowMemory !== 'boolean')
    throw invalidInput('WebP lowMemory must be a boolean')
  if (lowMemory && lossless) throw invalidInput('WebP lowMemory requires lossy output')
  const effort =
    typeof options === 'object' && options !== null && 'effort' in options
      ? options.effort
      : undefined
  if (
    effort !== undefined &&
    (typeof effort !== 'number' || !Number.isInteger(effort) || effort < 0 || effort > 6)
  )
    throw invalidInput('WebP effort must be an integer from 0 to 6')
  const kernel =
    lossless || request.pixelFormat !== 'rgb8'
      ? await prepareWebpKernel(accelerations, {
          width: request.width,
          height: request.height,
          operation: 'encode',
        })
      : undefined
  if (lossless) {
    const { createLosslessWebpEncoder } = await import('./webp-lossless-encode.ts')
    return createLosslessWebpEncoder(sink, request, kernel)
  }
  if (
    !Number.isSafeInteger(request.width) ||
    !Number.isSafeInteger(request.height) ||
    request.width < 1 ||
    request.height < 1 ||
    request.width > 16_384 ||
    request.height > 16_384
  ) {
    throw invalidInput(`Invalid lossy WebP output dimensions: ${request.width}x${request.height}`)
  }
  const quality =
    typeof request.options === 'object' &&
    request.options !== null &&
    'quality' in request.options &&
    typeof request.options.quality === 'number'
      ? request.options.quality
      : 80
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw invalidInput('WebP quality must be an integer from 1 to 100')
  }
  const { LossyWebpEncoder } = await import('./webp-lossy-encode.ts')
  return new LossyWebpEncoder(
    sink,
    request.width,
    request.height,
    request.pixelFormat,
    quality,
    request.metadata,
    kernel,
    lowMemory,
    effort === 6,
  )
}

export const webpCodec: ImageCodec = {
  animationOptions,
  ...webpRasterInput,
  async preservedMetadata(source: ImageSource, limits: ImageLimits): Promise<PreservedMetadata> {
    const data = await input(source)
    const parsed = await parseWebp(data)
    validateImageDimensions(parsed.width, parsed.height, parsed.frames, limits)
    return {
      ...(parsed.exif
        ? {
            exif: Uint8Array.from(
              data.subarray(parsed.exif.offset, parsed.exif.offset + parsed.exif.length),
            ),
          }
        : {}),
      ...(parsed.icc
        ? {
            icc: Uint8Array.from(
              data.subarray(parsed.icc.offset, parsed.icc.offset + parsed.icc.length),
            ),
          }
        : {}),
    }
  },
  createEncoder: createWebpEncoder,
  async createAnimationDecoder(source, limits) {
    const { decodeWebpAnimation } = await import('./webp-animation.ts')
    return decodeWebpAnimation(await input(source), limits)
  },
  async createAnimationEncoder(sink, request) {
    const { createWebpAnimationEncoder } = await import('./webp-animation.ts')
    return createWebpAnimationEncoder(sink, request)
  },
}

const acceleratedWebpCodecs = new WeakMap<ImageCodec, readonly WebpAcceleration[]>()

const registeredWebpAccelerations = (
  codec: ImageCodec,
): readonly WebpAcceleration[] | undefined => {
  if (codec === webpCodec) return []
  return acceleratedWebpCodecs.get(codec)
}

export const accelerateWebpCodec = (
  reference: ImageCodec,
  acceleration: WebpAcceleration,
): ImageCodec => {
  const registered = registeredWebpAccelerations(reference)
  if (!registered) {
    throw new Error('WebP acceleration requires the PureJsImage reference WebP codec')
  }
  const accelerations = Object.freeze([...registered, acceleration])
  const accelerated: ImageCodec = Object.freeze({
    ...reference,
    createDecoder: (
      source: ImageSource,
      limits: ImageLimits,
      options?: Readonly<DecoderOptions>,
    ): Promise<ImageDecoder> => decodeWebp(source, limits, options, accelerations),
    async createAnimationDecoder(source: ImageSource, limits: ImageLimits) {
      const { decodeWebpAnimation } = await import('./webp-animation.ts')
      return decodeWebpAnimation(await input(source), limits, accelerations)
    },
    createEncoder: (sink: ImageSink, request: EncodeRequest): Promise<ImageEncoder> =>
      createWebpEncoder(sink, request, accelerations),
  })
  acceleratedWebpCodecs.set(accelerated, accelerations)
  return accelerated
}
