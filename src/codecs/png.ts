import { animationOptions } from '../animation-options.ts'
import type {
  DecoderOptions,
  EncodeRequest,
  ImageAnimationDecoder,
  ImageCodec,
  ImageEncoder,
} from '../codec.ts'
import { invalidInput } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import { exifOrientation } from '../metadata.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageSource, readExactly } from '../source.ts'
import { xmpOrientation } from '../xmp-orientation.ts'
import { decodePng, defaultDecoding, type PngDecoding, pngRasterInput } from './png-input.ts'

export type PngColorType = 0 | 2 | 3 | 4 | 6

export interface PngCodecOptions {
  /** Recover missing palette entries as opaque black unless tolerantDecoding is false. Defaults to error. */
  readonly invalidPaletteIndex?: 'error' | 'opaque-black'
  /** Allow up to 65,536 extra decompressed bytes after each image or frame. Defaults to 0.
   * The bytes count toward maxDecodedBytes. Strict decoding always rejects them. */
  readonly maxExtraInflatedBytes?: number
}

export interface PngRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PngAccelerationRequest {
  readonly width: number
  readonly height: number
  readonly bitDepth: number
  readonly colorType: PngColorType
  readonly interlace: 0 | 1
  readonly frames: number
  readonly transparency: boolean
  readonly pixelFormat: PixelFormat
  readonly region: PngRegion
  readonly inflated: AsyncIterable<Uint8Array>
}

export interface PngRowFilter {
  /** Each result has independent storage that the compressor can retain. */
  readonly transfersOutput?: boolean
  /** An owned filter may fill and return the supplied, exact-length destination. */
  filter(data: Uint8Array, stride: number, rows: number, destination?: Uint8Array): Uint8Array
  release(): void
}

export interface PngEncodeAccelerationRequest {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly adaptiveFiltering: boolean
}

/** Consume each compressed view before requesting the next one. */
export type PngInflater = (
  compressed: AsyncIterable<Uint8Array<ArrayBuffer>>,
  maximumDecodedBytes: number,
) => AsyncIterable<Uint8Array>

export interface PngAcceleration {
  decode?(request: PngAccelerationRequest): Promise<AsyncIterable<PixelBlock> | undefined>
  encode?(request: PngEncodeAccelerationRequest): Promise<PngRowFilter | undefined>
}

export interface PngDecodeAcceleration extends PngAcceleration {
  decode(request: PngAccelerationRequest): Promise<AsyncIterable<PixelBlock> | undefined>
}

export interface PngEncodeAcceleration extends PngAcceleration {
  encode(request: PngEncodeAccelerationRequest): Promise<PngRowFilter | undefined>
}

const pngDecoders = (decoding: PngDecoding, inflate?: PngInflater) => ({
  createDecoder: (source: ImageSource, limits: ImageLimits, options?: Readonly<DecoderOptions>) =>
    decodePng(source, limits, options, decoding, inflate),
  async createAnimationDecoder(
    source: ImageSource,
    limits: ImageLimits,
    options?: Readonly<DecoderOptions>,
  ): Promise<ImageAnimationDecoder> {
    const { createPngAnimationDecoder } = await import('./png-decode.ts')
    return createPngAnimationDecoder(source, limits, options, decoding, inflate)
  },
})

const encodePng = async (
  sink: ImageSink,
  request: EncodeRequest,
  accelerations?: readonly PngAcceleration[],
): Promise<ImageEncoder> => {
  const { createPngEncoder } = await import('./png-encode.ts')
  return createPngEncoder(sink, request, accelerations)
}

// Bind after application accelerators are resolved so their reference-codec identity is preserved.
const pngRuntimeBinding = {
  withPngInflater(this: ImageCodec, inflate: PngInflater): ImageCodec {
    const decoding = registeredDecoding(this)
    // A custom codec can spread pngCodec and supply its own decoder.
    if (!decoding) return this
    return Object.freeze({
      ...this,
      ...pngDecoders(decoding, inflate),
    })
  },
}

export const pngCodec: ImageCodec = {
  animationOptions,
  ...pngRasterInput,
  // Scientific raster reads use storage coordinates and need no XML parser.
  async metadata(source, limits, options) {
    const { readPngMetadata } = await import('./png-metadata.ts')
    return readPngMetadata(source, limits, options?.frame, async ({ exif, xmp }) => {
      const orientation = exif && exifOrientation(exif)
      if (orientation !== undefined || !xmp) return orientation
      return xmpOrientation(await readExactly(source, xmp.offset, xmp.length))
    })
  },
  ...pngRuntimeBinding,
  selection: { frames: true, resolutionLevels: false },
  encoderPixelFormats: ['gray8', 'rgb8', 'rgba8', 'gray16', 'rgb16', 'rgba16'],
  acceptsColorSemantics: (semantics) =>
    (semantics.family === 'gray' || semantics.family === 'rgb') &&
    semantics.matrix === 'identity' &&
    semantics.range === 'full' &&
    (semantics.alpha === 'none' || semantics.alpha === 'straight'),
  async preservedMetadata(source, limits) {
    const { preservePngMetadata } = await import('./png-metadata.ts')
    return preservePngMetadata(source, limits)
  },
  ...pngDecoders(defaultDecoding),
  createEncoder: encodePng,
  async createAnimationEncoder(sink, request) {
    const { createPngAnimationEncoder } = await import('./png-animation-encode.ts')
    return createPngAnimationEncoder(sink, request)
  },
}

const configuredCodecs = new WeakMap<ImageCodec, PngDecoding>()

const registeredDecoding = (codec: ImageCodec): PngDecoding | undefined =>
  codec === pngCodec ? defaultDecoding : configuredCodecs.get(codec)

export const createPngCodec = (options: Readonly<PngCodecOptions> = {}): ImageCodec => {
  if (typeof options !== 'object' || options === null || Array.isArray(options))
    throw invalidInput('PNG codec options must be an object')
  const { invalidPaletteIndex = 'error', maxExtraInflatedBytes = 0 } = options
  if (invalidPaletteIndex !== 'error' && invalidPaletteIndex !== 'opaque-black')
    throw invalidInput('PNG invalidPaletteIndex must be error or opaque-black')
  if (
    !Number.isSafeInteger(maxExtraInflatedBytes) ||
    maxExtraInflatedBytes < 0 ||
    maxExtraInflatedBytes > 65_536
  )
    throw invalidInput('PNG maxExtraInflatedBytes must be an integer from 0 through 65536')
  if (invalidPaletteIndex === 'error' && maxExtraInflatedBytes === 0) return pngCodec
  const decoding = {
    ...defaultDecoding,
    recoverPalette: invalidPaletteIndex === 'opaque-black',
    maxExtraInflatedBytes,
  }
  const codec = Object.freeze({ ...pngCodec, ...pngDecoders(decoding) })
  configuredCodecs.set(codec, decoding)
  return codec
}

export const acceleratePngCodec = (
  reference: ImageCodec,
  acceleration: PngAcceleration,
): ImageCodec => {
  const registered = registeredDecoding(reference)
  if (!registered) {
    throw new Error('PNG acceleration requires the PureJsImage reference PNG codec')
  }
  const accelerations = Object.freeze([...registered.accelerations, acceleration])
  const decoding = { ...registered, accelerations }
  const accelerated: ImageCodec = Object.freeze({
    ...reference,
    ...pngDecoders(decoding),
    createEncoder: (sink: ImageSink, request: EncodeRequest): Promise<ImageEncoder> =>
      encodePng(sink, request, accelerations),
  })
  configuredCodecs.set(accelerated, decoding)
  return accelerated
}
