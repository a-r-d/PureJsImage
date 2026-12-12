import type { AbortOptions } from './abort.ts'
import type { PixelColorSemantics } from './color.ts'
import { invalidInput, unsupportedFormat, unsupportedOperation } from './errors.ts'
import type { EvidenceContext } from './evidence.ts'
import { recognizeInputFormat } from './input-format.ts'
import type { ImageLimits } from './limits.ts'
import type { PixelBlock, PixelFormat } from './pixel.ts'
import type { ImageRuntime } from './runtime.ts'
import type { ImageSink } from './sink.ts'
import type { ImageSource } from './source.ts'

const baseProbeBytes = 32
const diagnosticProbeBytes = 1024
const maximumFtypProbeBytes = 65_536

const probeByte = (data: Uint8Array, offset: number): number => data[offset] ?? 0
const probeUint32 = (data: Uint8Array, offset: number): number =>
  (probeByte(data, offset) * 16_777_216 +
    probeByte(data, offset + 1) * 65_536 +
    probeByte(data, offset + 2) * 256 +
    probeByte(data, offset + 3)) >>>
  0

const ftypProbeLength = (header: Uint8Array, sourceSize: number): number => {
  if (
    header.byteLength < 8 ||
    probeByte(header, 4) !== 0x66 ||
    probeByte(header, 5) !== 0x74 ||
    probeByte(header, 6) !== 0x79 ||
    probeByte(header, 7) !== 0x70
  ) {
    return header.byteLength
  }

  const size32 = probeUint32(header, 0)
  let declaredSize = size32
  if (size32 === 0) declaredSize = sourceSize
  else if (size32 === 1) {
    if (header.byteLength < 16) return header.byteLength
    const high = probeUint32(header, 8)
    const low = probeUint32(header, 12)
    const extended = BigInt(high) * 0x1_0000_0000n + BigInt(low)
    declaredSize =
      extended > BigInt(Number.MAX_SAFE_INTEGER) ? maximumFtypProbeBytes : Number(extended)
  }
  if (declaredSize < 16) return header.byteLength
  return Math.min(sourceSize, declaredSize, maximumFtypProbeBytes)
}

export type BuiltInFormat =
  | 'avif'
  | 'bmp'
  | 'gif'
  | 'hdr'
  | 'heif'
  | 'ico'
  | 'jpeg'
  | 'jpegxl'
  | 'jp2'
  | 'netpbm'
  | 'png'
  | 'qoi'
  | 'tga'
  | 'tiff'
  | 'webp'
export type ChromaSubsampling = '400' | '411' | '420' | '422' | '440' | '444'

export type ColorProfile =
  | {
      readonly kind: 'icc'
      readonly description?: string
    }
  | {
      readonly kind: 'nclx'
      readonly primaries: number
      readonly transferCharacteristics: number
      readonly matrixCoefficients: number
      readonly fullRange: boolean
    }

export interface ImageMetadata {
  /** Source intrinsic dimensions, before orientation. */
  intrinsicWidth?: number
  intrinsicHeight?: number
  /** Source pixel density. Orientation transforms do not modify preserved metadata bytes. */
  pixelDensity?: Readonly<{ x: number; y: number; unit: 'inch' | 'centimeter' }>
  /** Bounded source Exif timestamps, with no inferred timezone. */
  timestamps?: Readonly<{ modified?: string; original?: string; digitized?: string }>

  width: number
  height: number
  format: string
  mimeType: string
  hasAlpha: boolean
  orientation?: number
  colorSpace?: string
  colorProfile?: ColorProfile
  bitDepth?: number
  sampleFormat?: 'unsigned-integer' | 'signed-integer' | 'floating-point'
  chromaSubsampling?: ChromaSubsampling
  codecProfile?: number
  frames?: number
  components?: number
  channels?: number
  channelBitDepths?: readonly number[]
  lossless?: boolean
  tiles?: number
  resolutionLevels?: number
  /** Codec-specific storage subtype, such as P6 or PF. */
  variant?: string
  /** Header exposure multiplier when the format carries one. */
  exposure?: number
  /** Header gamma value when the format carries one. */
  gamma?: number
  /** Numeric sample scale carried by the format. */
  scale?: number
  /** Storage order or orientation string from the source format. */
  storageOrientation?: string
  /** Short textual image identifier carried by the source format. */
  imageId?: string
  /** Semantics of decoded pixels. This is separate from preserved source metadata. */
  colorSemantics?: PixelColorSemantics
}

export interface DecoderCapabilities {
  sequential: boolean
  regionDecode: boolean
  scaledDecode: boolean
  progressive: boolean
}

export interface DecodeRequest extends AbortOptions {
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
  readonly scaleDenominator?: 1 | 2 | 4 | 8
}

export interface DecoderExecutionDescription {
  readonly nativePixelFormat: PixelFormat
  readonly sourceSampleBitDepths: readonly number[]
  readonly inputColorSemantics: PixelColorSemantics
  readonly precisionLoss: boolean
  readonly orientation: number
  readonly sampleBitDepths: readonly number[]
  readonly decodeDuringOpen: boolean
  readonly fullFrameFallbackReasons: readonly string[]
  /** Conservative working storage estimate, excluding process and runtime overhead. */
  readonly estimatedWorkingBytes: number
  readonly conversions: readonly string[]
  /** Defaults valid only when re-encoding unchanged sample semantics to this format. */
  readonly encodingDefaults?: Readonly<{
    format: string
    options: Readonly<Record<string, unknown>>
  }>
}

export interface ImageDecoder {
  /** All emitted RGBA8 samples have alpha 255, including cropped requests. */
  readonly opaqueRgba8?: boolean
  readonly execution?: DecoderExecutionDescription
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly colorSemantics?: PixelColorSemantics
  readonly capabilities: DecoderCapabilities
  decode(request?: DecodeRequest): AsyncIterable<PixelBlock>
}

export interface ImageEncoder {
  write(block: PixelBlock): Promise<void>
  finish(): Promise<void>
  abort?(reason: unknown): Promise<void>
}

/** One composited animation frame. Decode it before requesting the next frame. */
export interface ImageAnimationFrame {
  readonly index: number
  readonly durationMs: number
  decode(request?: DecodeRequest): AsyncIterable<PixelBlock>
}

export interface ImageAnimationDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly frameCount: number
  /** Use the still pipeline when the input has no animation, even for animation-capable outputs. */
  readonly isStill?: boolean
  /** Zero loops forever. Some formats count the initial play. */
  readonly loop: number
  readonly loopIncludesFirstPlay?: boolean
  frames(signal?: AbortSignal): AsyncIterable<ImageAnimationFrame>
}

export interface AnimationEncodeRequest extends EncodeRequest {
  /** Known before writing the first frame. Required for APNG headers. */
  readonly frameCount?: number
  /** Source loop count, used when the encoder options do not set one. */
  readonly loop?: number
  readonly loopIncludesFirstPlay?: boolean
}

export interface ImageAnimationEncoder {
  /** Starts the next frame. Write its blocks and finish it before starting another. */
  frame(options: { readonly durationMs: number }): Promise<ImageEncoder>
  finish(): Promise<void>
  abort?(reason: unknown): Promise<void>
}

export interface PreservedMetadata {
  readonly exif?: Uint8Array
  readonly icc?: Uint8Array
  readonly xmp?: Uint8Array
  readonly jumbf?: Uint8Array
}

export interface DecoderOptions extends AbortOptions {
  readonly threads?: number
  readonly frame?: number
  readonly resolutionLevel?: number
  /** Zero-based alpha extra-channel selection for formats that can carry more than one alpha. */
  readonly alphaChannel?: number
  /** Preserve associated alpha or explicitly return straight color samples. */
  readonly alphaOutput?: 'preserve' | 'straight'
  /** JPEG XL HDR output is never tone mapped unless this is explicitly requested. */
  readonly hdrOutput?: 'encoded' | 'linear-float' | 'tone-map-srgb'
  /** Preserve structured source samples or explicitly render supported color spaces to sRGB. */
  readonly colorOutput?: 'preserve' | 'srgb'
  readonly preserveIcc?: boolean
  readonly tolerantDecoding?: boolean
  /** Explicit caller-owned evidence context. Omit for the allocation-free default path. */
  readonly evidence?: EvidenceContext
}

export interface MetadataPreservationOptions extends AbortOptions {
  readonly exif: boolean
  readonly icc: boolean
  readonly xmp?: boolean
  readonly jumbf?: boolean
  readonly frame?: number
  readonly resolutionLevel?: number
}

export interface EncodeRequest extends AbortOptions {
  readonly threads?: number
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly colorSemantics?: PixelColorSemantics
  readonly options: unknown
  readonly metadata?: Readonly<PreservedMetadata>
  readonly runtime?: ImageRuntime
  readonly limits?: Readonly<ImageLimits>
}

export interface ImageCodec {
  readonly format: string
  readonly mimeTypes: readonly string[]
  readonly minimumBytes: number
  /**
   * Canonical pixel formats accepted directly by the encoder. Numeric inputs
   * remain native only when no transform requires display normalization.
   */
  readonly encoderPixelFormats?: readonly PixelFormat[]
  readonly acceptsColorSemantics?: (semantics: PixelColorSemantics) => boolean
  readonly selection?: {
    readonly frames: boolean
    readonly resolutionLevels: boolean
  }
  detect(header: Uint8Array): boolean
  metadata(
    source: ImageSource,
    limits: ImageLimits,
    options?: Readonly<DecoderOptions>,
  ): Promise<ImageMetadata>
  preservedMetadata?(
    source: ImageSource,
    limits: ImageLimits,
    options?: Readonly<MetadataPreservationOptions>,
  ): Promise<Readonly<PreservedMetadata>>
  /** Prepare a coefficient transform only when a JPEG output requests one. */
  jpegCoefficients?: (
    ...args: Parameters<typeof import('./codecs/jpeg-lossless-plan.ts').jpegCoefficientPlan>
  ) => Promise<ReturnType<typeof import('./codecs/jpeg-lossless-plan.ts').jpegCoefficientPlan>>
  createDecoder?(
    source: ImageSource,
    limits: ImageLimits,
    options?: Readonly<DecoderOptions>,
  ): Promise<ImageDecoder>
  createEncoder?(sink: ImageSink, request: EncodeRequest): Promise<ImageEncoder>
  createAnimationDecoder?(
    source: ImageSource,
    limits: ImageLimits,
    options?: Readonly<DecoderOptions>,
  ): Promise<ImageAnimationDecoder>
  createAnimationEncoder?(
    sink: ImageSink,
    request: AnimationEncodeRequest,
  ): Promise<ImageAnimationEncoder>
}

type PixelEncoder = NonNullable<ImageCodec['createEncoder']>
type ResolvePixelEncoder = (current: PixelEncoder) => PixelEncoder
export const jpegPixelEncoders = new WeakMap<ImageCodec, ResolvePixelEncoder>()
const useCurrentEncoder: ResolvePixelEncoder = (current) => current

interface PixelOutput {
  readonly codec: ImageCodec
  readonly encoder: ResolvePixelEncoder
}

export class CodecRegistry {
  readonly #codecs: ImageCodec[] = []
  readonly #outputs = new Map<string, PixelOutput>()

  constructor(codecs: Iterable<ImageCodec> = []) {
    for (const codec of codecs) this.register(codec)
  }

  register(codec: ImageCodec): this {
    if (this.#outputs.has(codec.format)) {
      throw new Error(`Codec already registered for format: ${codec.format}`)
    }
    const encoder = jpegPixelEncoders.get(codec) ?? useCurrentEncoder
    this.#outputs.set(codec.format, { codec, encoder })
    this.#codecs.push(codec)
    return this
  }

  /** @internal Pixel pipeline options have already been validated. */
  getPixelOutput(format: string): PixelOutput | undefined {
    return this.#outputs.get(format)
  }

  get(format: string): ImageCodec | undefined {
    return this.#codecs.find((codec) => codec.format === format)
  }

  formats(): readonly string[] {
    return this.#codecs.map((codec) => codec.format)
  }

  async detect(source: ImageSource, options: Readonly<AbortOptions> = {}): Promise<ImageCodec> {
    const initialProbeLength = Math.min(
      source.size,
      this.#codecs.reduce(
        (maximum, codec) => Math.max(maximum, codec.minimumBytes),
        baseProbeBytes,
      ),
    )
    let header = await source.read(0, initialProbeLength, options)
    const expandedProbeLength = ftypProbeLength(header, source.size)
    if (expandedProbeLength > header.byteLength) {
      header = await source.read(0, expandedProbeLength, options)
    }
    const codec = this.#codecs.find(
      (candidate) => header.byteLength >= candidate.minimumBytes && candidate.detect(header),
    )
    if (!codec) {
      const diagnosticLength = Math.min(source.size, diagnosticProbeBytes)
      const diagnostic =
        header.byteLength >= diagnosticLength
          ? header
          : await source.read(0, diagnosticLength, options)
      const recognized = recognizeInputFormat(diagnostic)
      if (!recognized) throw unsupportedFormat('Input format is not recognized')
      if (recognized.malformedMessage) throw invalidInput(recognized.malformedMessage)
      if (!recognized.registeredFormat) {
        throw unsupportedOperation(
          `${recognized.name} input was recognized, but decoding is not implemented`,
        )
      }
      if (!this.get(recognized.registeredFormat)) {
        throw unsupportedFormat(
          `${recognized.name} input was recognized, but its codec is not registered`,
        )
      }
      throw invalidInput(
        `${recognized.name} input was recognized, but the registered codec rejected its header`,
      )
    }
    return codec
  }
}
