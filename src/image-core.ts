import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import {
  type ImageLibraryRegistration,
  type ImageResizeAccelerator,
  resolveLibraryRegistration,
} from './accelerator.ts'
import type { AnimationSelection } from './animation-options.ts'
import { CodecRegistry, type ImageCodec, type ImageMetadata } from './codec.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import type { EvidenceContext } from './evidence.ts'
import { imageExecutionPlanInput } from './execution-plan-contract.ts'
import type { ImageLimitOptions, ImageLimits } from './limits.ts'
import { resolveLimits } from './limits.ts'
import { netpbmMime } from './netpbm-mime.ts'
import type {
  AvifEncodeOptions,
  Background,
  BlurOptions,
  BmpEncodeOptions,
  CompositeLayer,
  CompositeOptions,
  ConvertPixelFormatOptions,
  CropOptions,
  GifEncodeOptions,
  HdrEncodeOptions,
  IcoEncodeOptions,
  ImageFilter,
  ImageWarp,
  JpegEncodeOptions,
  JpegXlEncodeOptions,
  LutOptions,
  ModulateOptions,
  NetpbmEncodeOptions,
  PamEncodeOptions,
  PbmEncodeOptions,
  PfmEncodeOptions,
  PgmEncodeOptions,
  PipelineOperation,
  PngEncodeOptions,
  PpmEncodeOptions,
  QoiEncodeOptions,
  ResizeOptions,
  RotateOptions,
  SharpenOptions,
  TextOptions,
  TgaEncodeOptions,
  TiffEncodeOptions,
  WebpEncodeOptions,
  WindowOptions,
} from './pipeline.ts'
import {
  createAvifEncodeOperation,
  createBlurOperation,
  createBmpEncodeOperation,
  createCompositeOperation,
  createConvertPixelFormatOperation,
  createCropOperation,
  createGifEncodeOperation,
  createHdrEncodeOperation,
  createIcoEncodeOperation,
  createJpegEncodeOperation,
  createJpegXlEncodeOperation,
  createLutOperation,
  createModulateOperation,
  createNetpbmEncodeOperation,
  createPngEncodeOperation,
  createQoiEncodeOperation,
  createResizeOperation,
  createRotateOperation,
  createSharpenOperation,
  createTgaEncodeOperation,
  createTiffEncodeOperation,
  createWebpEncodeOperation,
  createWindowOperation,
  type ExifSelector,
  filterTypes,
  isMetadataOperation,
  metadataSelection,
  optionalBoolean,
  parseBackground,
  planJpegCoefficients,
  planMetadata,
  prepareOverlay,
  prepareText,
  readPixels,
  selectJpegCredits,
  validateJpegCoefficientOptions,
  validBackground,
} from './pipeline.ts'
import { type RawData, type RawInputOptions, rawInput } from './raw-input.ts'
import type { RawOutput, RawPixels } from './raw-output.ts'
import type { CollectedOutput, ImageRuntime } from './runtime.ts'
import { type ImageSink, sinkSignal } from './sink.ts'
import {
  bindImageSourceSignal,
  type ImageSource,
  MemorySource,
  withSourceSession,
} from './source.ts'

export interface ImageExecutionOptions extends AbortOptions {
  /** Explicit caller-owned evidence context. Omit for the allocation-free default path. */
  readonly evidence?: EvidenceContext
}

const isStack = (value: unknown): value is readonly ImageOverlay[] => Array.isArray(value)
type Overlay = Uint8Array | CompositeLayer
export interface ImageOverlay extends CompositeOptions {
  readonly input: Overlay
}
export type ImageWriteInfo = Omit<ImageOutputInfo, 'channels'>
export interface ImageWriteOptions extends ImageExecutionOptions {
  readonly resolveWithObject?: boolean
}
export interface ImageFileOptions extends ImageWriteOptions {
  /** Use the extension when the pipeline has no explicit encoder. */
  readonly inferFormat?: boolean
}
export interface ImageOutputInfo {
  readonly width: number
  readonly height: number
  readonly format: string
  readonly mimeType: string
  readonly channels: number
  /** Encoded length in bytes. */
  readonly size: number
}

type OutputResult<Output> = { data: Output; info: ImageOutputInfo }

export interface ImageOpenOptions extends AbortOptions {
  /** Maximum parallel jobs. Defaults to 1. Node PNG compression uses up to four jobs,
   * at roughly 1.5 MiB per job including input, dictionary, zlib state and compressed output.
   * Node AVIF grids of at least 8 MP can use up to four jobs. Encoding with tiles
   * of 256 pixels or larger stages up to 32 MiB of input. Decoding allows up to
   * 64 MiB of concurrent codec work. Exact alpha on RGBA stills of at least 2 MP
   * can use one extra worker and up to 16 MiB of shared samples. Worker runtimes,
   * output and compressed cells require additional memory.
   * Large JPEG XL stills can use up to two extra VarDCT decode workers
   * (160 MiB per active band including the caller) or three extra Modular
   * decode workers (64 MiB each) within maxDecodedBytes. Effort-1 encoding
   * allows up to three extra workers within maxWorkingBytes, with 16 MiB
   * per lossy worker or 128 MiB per lossless worker. Heaps and code cost extra.
   * Browsers need a same-origin module worker. If unavailable, work runs locally. */
  readonly threads?: number
  readonly limits?: ImageLimitOptions
  /** Zero-based displayed frame or page. For HEIC, omit to prefer the cover photo. */
  readonly frame?: number
  /**
   * Process a supported animation and write APNG, GIF or WebP. Crop, resize, rotate,
   * flip, flop and compatible row operations apply to each frame. Formats without animation support decode as usual.
   */
  readonly animated?: boolean
  /** Zero-based starting frame and optional number of output frames. Requires animated: true. */
  readonly frameRange?: { readonly start: number; readonly count?: number }
  /** Override all delays or supply one delay per selected frame in milliseconds. */
  readonly delayMs?: number | readonly number[]
  /** Stored resolution, starting at zero. HEIC uses linked thumbnails for higher levels. */
  readonly resolutionLevel?: number
  readonly tolerantDecoding?: boolean
  readonly alphaChannel?: number
  readonly alphaOutput?: 'preserve' | 'straight'
  readonly hdrOutput?: 'encoded' | 'linear-float' | 'tone-map-srgb'
  readonly colorOutput?: 'preserve' | 'srgb'
}

// Node consumers can use the core declarations without including DOM types.
type CanvasImageData = typeof globalThis extends { ImageData: { prototype: infer Data } }
  ? Data
  : never

export interface ImagePlatform<Input, Output extends Uint8Array> {
  readonly runtime: ImageRuntime
  createImageSource(
    input: Input,
    limits: ImageLimits,
    options?: Readonly<AbortOptions>,
  ): Promise<ImageSource>
  createImageData?(pixels: RawPixels): CanvasImageData
  createCollectedOutput(): CollectedOutput<Output>
  createFileSink?(path: string, source: ImageSource): ImageSink
}

export type ImageChannel = 0 | 1 | 2 | 3 | 'red' | 'green' | 'blue' | 'alpha'

export interface CreateImageOptions extends AbortOptions {
  readonly width: number
  readonly height: number
  /** Straight RGBA8. Defaults to transparent black. */
  readonly background?: Background
  readonly limits?: ImageLimitOptions
  readonly threads?: number
}

export interface ImageLibrary<Input, Output extends Uint8Array> {
  create(options: CreateImageOptions): Image<Input, Output>
  fromRaw(data: RawData, options: RawInputOptions): Image<Input, Output>
  formats(): readonly string[]
  open(input: Input, options?: ImageOpenOptions): Promise<Image<Input, Output>>
}

interface ImageContext<Input, Output extends Uint8Array> {
  readonly resizeAccelerator?: ImageResizeAccelerator
  readonly threads?: number
  readonly source: ImageSource
  readonly codec: ImageCodec
  readonly registry: CodecRegistry
  readonly limits: Readonly<ImageLimits>
  readonly frame: number | undefined
  readonly animation?: AnimationSelection
  readonly outputMode: 'pixels' | 'animation' | 'coefficients'
  readonly resolutionLevel: number | undefined
  readonly tolerantDecoding: boolean
  readonly alphaChannel: number | undefined
  readonly alphaOutput: 'preserve' | 'straight' | undefined
  readonly hdrOutput: 'encoded' | 'linear-float' | 'tone-map-srgb' | undefined
  readonly colorOutput: 'preserve' | 'srgb' | undefined
  readonly platform: ImagePlatform<Input, Output>
  readonly runtime: ImageRuntime
  metadataPromise: Promise<ImageMetadata> | undefined
}

const metadataPlanners = {
  pixels: planMetadata,
  animation: planMetadata,
  async coefficients(
    source: ImageMetadata,
    operations: readonly PipelineOperation[],
    limits: ImageLimits,
    { codec }: { readonly codec: ImageCodec },
    { signal }: Readonly<AbortOptions>,
  ) {
    const plan = await planJpegCoefficients(codec, source, operations, limits)
    throwIfAborted(signal)
    return plan.metadata
  },
}

const resolveThreads = (requested: number | undefined, runtime: ImageRuntime) => {
  if (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 1)) {
    throw invalidInput('threads must be a positive safe integer')
  }
  return requested !== undefined && requested > 1
    ? Math.min(requested, runtime.availableParallelism?.() ?? 1)
    : 1
}

export interface RawOutputOptions extends AbortOptions {
  /** Omit to retain the pipeline pixel format. */
  readonly format?: 'rgba8'
}

type EncodeOperation = Extract<PipelineOperation, { type: 'encode' }>
type EncodeOptions = { [O in EncodeOperation as O['format']]: O['options'] }
const encodeFormats: readonly (keyof EncodeOptions)[] = [
  'avif',
  'bmp',
  'gif',
  'hdr',
  'ico',
  'jpeg',
  'jpegxl',
  'netpbm',
  'png',
  'qoi',
  'tga',
  'tiff',
  'webp',
]

export class Image<Input, Output extends Uint8Array> {
  readonly #context: ImageContext<Input, Output>
  readonly #operations: readonly PipelineOperation[]

  private constructor(
    context: ImageContext<Input, Output>,
    operations: readonly PipelineOperation[] = [],
  ) {
    this.#context = context
    this.#operations = operations
  }

  static fromRaw<Input, Output extends Uint8Array>(
    data: RawData,
    options: RawInputOptions,
    registry: CodecRegistry,
    platform: ImagePlatform<Input, Output>,
    resizeAccelerator?: ImageResizeAccelerator,
    solid = false,
  ): Image<Input, Output> {
    if (!options) throw invalidInput('Raw input requires dimensions and format')
    throwIfAborted(options.signal)
    const limits = resolveLimits(options.limits)
    const threads = resolveThreads(options.threads, platform.runtime)
    return new Image({
      ...rawInput(data, options, limits, solid),
      ...(resizeAccelerator && { resizeAccelerator }),
      ...(threads > 1 && { threads }),
      registry,
      platform,
      limits,
      runtime: platform.runtime,
      outputMode: 'pixels',
      tolerantDecoding: false,
      frame: undefined,
      resolutionLevel: undefined,
      alphaChannel: undefined,
      alphaOutput: undefined,
      hdrOutput: undefined,
      colorOutput: undefined,
      metadataPromise: undefined,
    })
  }

  static async open<Input, Output extends Uint8Array>(
    input: Input,
    registry: CodecRegistry,
    platform: ImagePlatform<Input, Output>,
    options: ImageOpenOptions = {},
    resizeAccelerator?: ImageResizeAccelerator,
  ): Promise<Image<Input, Output>> {
    const { frame, resolutionLevel, animated, tolerantDecoding } = options
    for (const name of ['frame', 'resolutionLevel'] as const) {
      const value = options[name]
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
        throw invalidInput(`${name} must be a non-negative safe integer`)
    }
    optionalBoolean('animated', animated)
    optionalBoolean('tolerantDecoding', tolerantDecoding)
    if (animated === true && frame !== undefined) {
      throw invalidInput('animated and frame cannot be combined')
    }
    const threads = resolveThreads(options.threads, platform.runtime)
    const limits = resolveLimits(options.limits)
    throwIfAborted(options.signal)
    const source = await platform.createImageSource(input, limits, options)
    const codec = await withSourceSession(source, () => registry.detect(source, options))
    let animation: AnimationSelection | undefined
    if (options.frameRange !== undefined || options.delayMs !== undefined) {
      if (!codec.animationOptions)
        throw unsupportedOperation(`${codec.format} does not support frame controls`)
      animation = codec.animationOptions(options, limits.maxFrames)
    }
    if (frame !== undefined && frame !== 0 && codec.selection?.frames !== true) {
      throw unsupportedOperation(
        'Only frame 0 can be selected; later frame selection is unsupported',
      )
    }
    if (
      resolutionLevel !== undefined &&
      resolutionLevel !== 0 &&
      codec.selection?.resolutionLevels !== true
    ) {
      throw unsupportedOperation(`${codec.format} does not support reduced-resolution selection`)
    }
    return new Image({
      ...(resizeAccelerator && { resizeAccelerator }),
      source,
      codec,
      ...(threads > 1 ? { threads } : {}),
      frame,
      ...(animation && { animation }),
      outputMode:
        animated === true && codec.createAnimationDecoder !== undefined ? 'animation' : 'pixels',
      resolutionLevel,
      tolerantDecoding: tolerantDecoding ?? true,
      alphaChannel: options.alphaChannel,
      alphaOutput: options.alphaOutput,
      hdrOutput: options.hdrOutput,
      colorOutput: options.colorOutput,
      registry,
      limits,
      platform,
      runtime: platform.runtime,
      metadataPromise: undefined,
    })
  }

  async metadata(options: Readonly<AbortOptions> = {}): Promise<ImageMetadata> {
    const context = this.#context
    const { signal } = options
    const load = (): Promise<ImageMetadata> => {
      const source = bindImageSourceSignal(context.source, signal)
      return withSourceSession(source, () =>
        context.codec.metadata(source, context.limits, metadataSelection(context, signal)),
      )
    }
    let metadataPromise = context.metadataPromise
    if (signal || !metadataPromise) {
      metadataPromise = load()
      if (!signal) context.metadataPromise = metadataPromise
    }
    const sourceMetadata = await metadataPromise
    throwIfAborted(signal)
    return metadataPlanners[context.outputMode](
      context.animation
        ? { ...sourceMetadata, frames: context.animation.frames(sourceMetadata.frames ?? 1) }
        : sourceMetadata,
      this.#operations,
      context.limits,
      context,
      options,
    )
  }

  autoOrient(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'autoOrient' }))
  }

  keepExif(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'keepExif' }))
  }

  [selectJpegCredits](select: ExifSelector): Image<Input, Output> {
    if (this.#context.codec.format !== 'jpeg')
      throw unsupportedOperation('Photo credits require a JPEG source')
    return this.#append(Object.freeze({ type: 'keepExif', select }))
  }

  keepIcc(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'keepIcc' }))
  }

  /** Copy a still image's UTF-8 XMP packet unchanged, including private metadata. */
  keepXmp(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'keepXmp' }))
  }

  crop(options: CropOptions): Image<Input, Output> {
    return this.#append(createCropOperation(options))
  }

  resize(options: ResizeOptions): Image<Input, Output> {
    return this.#append(createResizeOperation(options))
  }
  window(options: WindowOptions): Image<Input, Output> {
    return this.#append(createWindowOperation(options))
  }

  /** Explicitly map native samples to display bytes, preserving grayscale, RGB and alpha. */
  to8Bit(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'to8Bit' }))
  }

  convertPixelFormat(options: ConvertPixelFormatOptions): Image<Input, Output> {
    return this.#append(createConvertPixelFormatOperation(options))
  }

  /** Add straight alpha only when missing. Existing RGBA coverage is preserved. */
  ensureAlpha(alpha = 1): Image<Input, Output> {
    return this.#append(createConvertPixelFormatOperation({ format: 'rgba8', alpha }, true))
  }

  /** Discard alpha, retaining the original RGB bytes. */
  removeAlpha(): Image<Input, Output> {
    return this.#append(
      createConvertPixelFormatOperation(
        { format: 'rgb8', alphaRemoval: { mode: 'discard' } },
        true,
      ),
    )
  }

  /** Composite against an opaque background and return RGB8. */
  flatten({ background = '#000000' }: { background?: `#${string}` } = {}): Image<Input, Output> {
    return this.#append(
      createConvertPixelFormatOperation(
        { format: 'rgb8', alphaRemoval: { mode: 'background', background } },
        true,
      ),
    )
  }

  extractChannel(channel: ImageChannel): Image<Input, Output> {
    const index =
      typeof channel === 'string' ? ['red', 'green', 'blue', 'alpha'].indexOf(channel) : channel
    if (!Number.isInteger(index) || index < 0 || index > 3) throw invalidInput('Invalid channel')
    return this.#append(Object.freeze({ type: 'extractChannel', channel: index }))
  }

  lut(options: LutOptions): Image<Input, Output> {
    return this.#append(createLutOperation(options))
  }

  composite(overlays: readonly ImageOverlay[]): Image<Input, Output>
  composite(overlay: Overlay, options?: CompositeOptions): Image<Input, Output>
  composite(
    overlay: Overlay | readonly ImageOverlay[],
    options: CompositeOptions = {},
  ): Image<Input, Output> {
    const { limits } = this.#context
    const prepare = (input: Overlay, position: CompositeOptions) =>
      !(input instanceof Uint8Array) && typeof input?.[prepareOverlay] === 'function'
        ? input[prepareOverlay](position, limits)
        : createCompositeOperation(input, position, limits)
    if (!isStack(overlay)) return this.#append(prepare(overlay, options))
    if (!overlay.length || overlay.length > 64) throw invalidInput('Expected 1 to 64 overlays')
    const operations = Array.from(overlay, (entry) => {
      if (!entry?.input) throw invalidInput('Expected an overlay input')
      const { input, ...placement } = entry
      return prepare(input, placement)
    })
    return new Image(this.#context, Object.freeze([...this.#operations, ...operations]))
  }

  text(value: string, options: TextOptions): Image<Input, Output> {
    const prepare = options?.font?.[prepareText]
    if (typeof prepare !== 'function') throw invalidInput('Expected a loaded font')
    return this.#append(prepare(value, options))
  }

  /** Apply a geometric transform from purejsimage/geometry. */
  warp(warp: ImageWarp): Image<Input, Output> {
    if (typeof warp?.plan !== 'function') throw invalidInput('Expected a geometric transform')
    const base = warp.ensureAlpha ? this.ensureAlpha() : this
    return base.#append(Object.freeze({ type: 'warp', warp }))
  }

  /** Apply a reusable filter from purejsimage/filters. */
  filter(filter: ImageFilter): Image<Input, Output> {
    const operation = Object.freeze({ ...filter })
    if (!filterTypes.includes(operation.type) || typeof operation.render !== 'function')
      throw invalidInput('Expected an image filter')
    return this.#append(operation)
  }

  blur(options?: BlurOptions): Image<Input, Output> {
    return this.#append(createBlurOperation(options))
  }

  grayscale(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'grayscale' }))
  }

  modulate(options?: ModulateOptions): Image<Input, Output> {
    return this.#append(createModulateOperation(options))
  }

  sharpen(options?: SharpenOptions): Image<Input, Output> {
    return this.#append(createSharpenOperation(options))
  }

  rotate(degrees: number, options: RotateOptions = {}): Image<Input, Output> {
    const operation = createRotateOperation(degrees, options)
    return degrees % 360 === 0 ? this : this.#append(operation)
  }

  flip(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'flip' }))
  }

  flop(): Image<Input, Output> {
    return this.#append(Object.freeze({ type: 'flop' }))
  }

  encode(format: 'avif', options?: AvifEncodeOptions): Image<Input, Output>
  encode(format: 'bmp', options?: BmpEncodeOptions): Image<Input, Output>
  encode(format: 'gif', options?: GifEncodeOptions): Image<Input, Output>
  encode(format: 'ico', options?: IcoEncodeOptions): Image<Input, Output>
  encode(format: 'hdr', options?: HdrEncodeOptions): Image<Input, Output>
  encode(format: 'jpeg', options?: JpegEncodeOptions): Image<Input, Output>
  encode(format: 'jpegxl', options?: JpegXlEncodeOptions): Image<Input, Output>
  encode(format: 'netpbm', options?: NetpbmEncodeOptions): Image<Input, Output>
  encode(format: 'png', options?: PngEncodeOptions): Image<Input, Output>
  encode(format: 'qoi', options?: QoiEncodeOptions): Image<Input, Output>
  encode(format: 'tga', options?: TgaEncodeOptions): Image<Input, Output>
  encode(format: 'tiff', options?: TiffEncodeOptions): Image<Input, Output>
  encode(format: 'webp', options?: WebpEncodeOptions): Image<Input, Output>
  encode<F extends keyof EncodeOptions>(
    this: { [K in keyof EncodeOptions]: (options?: EncodeOptions[K]) => Image<Input, Output> },
    format: F,
    options?: EncodeOptions[F],
  ): Image<Input, Output> {
    // Only dispatch to encoder methods, including when called from plain JavaScript.
    if (!encodeFormats.includes(format)) throw unsupportedOperation('Unknown output format')
    return this[format](options)
  }

  avif(options: AvifEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createAvifEncodeOperation(options))
  }

  jpeg(options: JpegEncodeOptions = {}): Image<Input, Output> {
    if ('preserveCoefficients' in options || 'trimEdges' in options)
      return this.#jpegCoefficientOptions(options)
    return this.#append(createJpegEncodeOperation(options))
  }

  jpegxl(options: JpegXlEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createJpegXlEncodeOperation(options))
  }

  png(options: PngEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createPngEncodeOperation(options))
  }

  webp(options: WebpEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createWebpEncodeOperation(options))
  }

  bmp(options: BmpEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createBmpEncodeOperation(options))
  }

  gif(options: GifEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createGifEncodeOperation(options))
  }

  ico(options: IcoEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createIcoEncodeOperation(options))
  }

  hdr(options: HdrEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createHdrEncodeOperation(options))
  }

  qoi(options: QoiEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createQoiEncodeOperation(options))
  }

  netpbm(options: NetpbmEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createNetpbmEncodeOperation(options))
  }

  pbm(options: PbmEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createNetpbmEncodeOperation({ ...options, format: 'pbm' }))
  }

  pgm(options: PgmEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createNetpbmEncodeOperation({ ...options, format: 'pgm' }))
  }

  ppm(options: PpmEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createNetpbmEncodeOperation({ ...options, format: 'ppm' }))
  }

  pam(options: PamEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createNetpbmEncodeOperation({ ...options, format: 'pam' }))
  }

  pfm(options: PfmEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createNetpbmEncodeOperation({ ...options, format: 'pfm' }))
  }

  tga(options: TgaEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createTgaEncodeOperation(options))
  }

  tiff(options: TiffEncodeOptions = {}): Image<Input, Output> {
    return this.#append(createTiffEncodeOperation(options))
  }

  [imageExecutionPlanInput](): {
    readonly context: ImageContext<Input, Output>
    readonly operations: readonly PipelineOperation[]
  } {
    return Object.freeze({ context: this.#context, operations: this.#operations })
  }

  async toRaw(options: Readonly<RawOutputOptions> = {}): Promise<RawPixels> {
    const { result } = await this[readPixels](options)
    if (!result) throw invalidInput('Missing raw output')
    return result
  }

  async [readPixels](
    options: Readonly<RawOutputOptions>,
    consume?: RawOutput['collect'],
  ): Promise<RawOutput> {
    throwIfAborted(options.signal)
    if (options.format !== undefined && options.format !== 'rgba8')
      throw invalidInput('Use convertPixelFormat for other raw formats')
    if (
      this.#context.outputMode !== 'pixels' ||
      this.#operations.some((op) => op.type === 'encode' || isMetadataOperation(op.type))
    )
      throw unsupportedOperation(
        'Raw output requires a single frame before encoding or metadata preservation',
      )
    const { signal, format } = options
    const source = bindImageSourceSignal(this.#context.source, signal)
    return withSourceSession(source, async () => {
      const { executePipeline, RawOutput } = await import('./executor.ts')
      const output = new RawOutput(format, consume)
      await executePipeline(
        { ...this.#context, source },
        this.#operations,
        output,
        signal ? { signal } : {},
      )
      return output
    })
  }

  async toImageData(options: Readonly<AbortOptions> = {}): Promise<CanvasImageData> {
    const create = this.#context.platform.createImageData
    if (!create) throw unsupportedOperation('ImageData requires purejsimage/browser')
    return create(await this.toRaw({ ...options, format: 'rgba8' }))
  }

  #outputCodec() {
    const { codec, registry } = this.#context
    const format = this.#operations.findLast((op) => op.type === 'encode')?.format ?? codec.format
    return registry.get(format)
  }

  /** MIME type of the selected encoder, or the input codec if unchanged. */
  get outputMimeType(): string {
    const output = this.#operations.findLast((op) => op.type === 'encode')
    if (output?.format === 'netpbm' && output.options.format)
      return netpbmMime[output.options.format]
    return this.#outputCodec()?.mimeTypes[0] ?? 'application/octet-stream'
  }

  toBuffer(
    options: Readonly<ImageExecutionOptions & { resolveWithObject: true }>,
  ): Promise<OutputResult<Output>>
  toBuffer(options: Readonly<ImageExecutionOptions & { resolveWithObject: false }>): Promise<Output>
  toBuffer(
    options: Readonly<ImageExecutionOptions & { resolveWithObject: boolean }>,
  ): Promise<Output | OutputResult<Output>>
  toBuffer(
    options?: Readonly<ImageExecutionOptions & { resolveWithObject?: false }>,
  ): Promise<Output>
  async toBuffer(
    options: Readonly<ImageExecutionOptions & { resolveWithObject?: boolean }> = {},
  ): Promise<Output | OutputResult<Output>> {
    const data = await this.#collect(options)
    if (!options.resolveWithObject) return data
    // Read the encoded header in memory. Encoders can change channel count
    // (for example, a palette PNG) or canvas dimensions (ICO).
    const output = this.#outputCodec()
    if (!output) throw unsupportedOperation('Missing output codec')
    const meta = await output.metadata(new MemorySource(data), this.#context.limits, options)
    throwIfAborted(options.signal)
    const { width, height, mimeType, colorSpace, hasAlpha } = meta
    const channels =
      meta.channels ?? meta.components ?? (colorSpace === 'gray' ? 1 : 3) + Number(hasAlpha)
    return {
      data,
      info: { width, height, format: output.format, mimeType, channels, size: data.byteLength },
    }
  }

  async #collect(options: Readonly<ImageExecutionOptions>): Promise<Output> {
    const output = this.#context.platform.createCollectedOutput()
    await this.#write(output.sink, options)
    throwIfAborted(options.signal)
    return output.result()
  }

  async toUint8Array(options: Readonly<ImageExecutionOptions> = {}): Promise<Uint8Array> {
    return this.#collect(options)
  }

  async toBlob(options: Readonly<ImageExecutionOptions> = {}): Promise<Blob> {
    const output = await this.#collect(options)
    return new Blob([Uint8Array.from(output)], { type: this.outputMimeType })
  }

  toSink(
    sink: ImageSink,
    options: ImageWriteOptions & { resolveWithObject: true },
  ): Promise<ImageWriteInfo>
  toSink(
    sink: ImageSink,
    options?: ImageWriteOptions & { resolveWithObject?: false },
  ): Promise<undefined>
  toSink(sink: ImageSink, options: ImageWriteOptions): Promise<ImageWriteInfo | undefined>
  toSink(sink: ImageSink, options?: ImageExecutionOptions): Promise<undefined>
  async toSink(
    sink: ImageSink,
    options: ImageWriteOptions = {},
  ): Promise<ImageWriteInfo | undefined> {
    if (options.signal) sink[sinkSignal]?.(options.signal)
    if (!options.resolveWithObject) {
      await this.#write(sink, options)
      return undefined
    }
    const { width, height } = await this.metadata(options).catch(async (error: unknown) => {
      await sink.abort(error).catch(() => {})
      throw error
    })
    let size = 0
    await this.#write(
      {
        write(chunk) {
          size += chunk.byteLength
          return sink.write(chunk)
        },
        close: () => sink.close(),
        abort: (reason) => sink.abort(reason),
      },
      options,
    )
    return {
      width,
      height,
      size,
      format: this.#outputCodec()?.format ?? this.#context.codec.format,
      mimeType: this.outputMimeType,
    }
  }

  async #write(sink: ImageSink, options: ImageExecutionOptions) {
    const source = bindImageSourceSignal(this.#context.source, options.signal)
    await withSourceSession(source, async () => {
      const { pipelineOutputs } = await import('./executor.ts')
      await pipelineOutputs[this.#context.outputMode](
        { ...this.#context, source },
        this.#operations,
        sink,
        options,
      )
    })
  }

  toFile(
    path: string,
    options: ImageFileOptions & { resolveWithObject: true },
  ): Promise<ImageWriteInfo>
  toFile(
    path: string,
    options?: ImageFileOptions & { resolveWithObject?: false },
  ): Promise<undefined>
  toFile(path: string, options: ImageFileOptions): Promise<ImageWriteInfo | undefined>
  toFile(path: string, options?: ImageExecutionOptions): Promise<undefined>
  async toFile(path: string, options: ImageFileOptions = {}): Promise<ImageWriteInfo | undefined> {
    const createFileSink = this.#context.platform.createFileSink
    if (!createFileSink) {
      throw unsupportedOperation('File path output is not available in this runtime')
    }
    let image: Image<Input, Output> = this
    if (options.inferFormat && !this.#operations.some((op) => op.type === 'encode')) {
      const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
      const format = (
        [
          'jpeg',
          'tiff',
          'png',
          'webp',
          'avif',
          'bmp',
          'gif',
          'ico',
          'qoi',
          'tga',
          'hdr',
          'ppm',
          'pgm',
          'pam',
          'pfm',
          'pbm',
        ] as const
      ).find((name) => name === ext)
      if (format) image = this[format]()
      else if (ext === 'jpg' || ext === 'jpe') image = this.jpeg()
      else if (ext === 'tif') image = this.tiff()
      else if (ext === 'jxl') image = this.jpegxl()
      else throw invalidInput('Unknown output extension')
    }
    return image.toSink(createFileSink(path, this.#context.source), options)
  }

  #jpegCoefficientOptions(options: JpegEncodeOptions): Image<Input, Output> {
    validateJpegCoefficientOptions(options)
    const operation = createJpegEncodeOperation(options)
    if (!operation.options.preserveCoefficients || this.#context.outputMode === 'coefficients')
      return this.#append(operation)
    const context = this.#context
    return new Image(
      {
        ...context,
        outputMode: 'coefficients',
        get metadataPromise() {
          return context.metadataPromise
        },
        set metadataPromise(value) {
          context.metadataPromise = value
        },
      },
      Object.freeze([...this.#operations, operation]),
    )
  }

  #append(operation: PipelineOperation): Image<Input, Output> {
    return new Image(this.#context, Object.freeze([...this.#operations, operation]))
  }
}

export const createImageLibraryForPlatform = <Input, Output extends Uint8Array>(
  registration: ImageLibraryRegistration,
  platform: ImagePlatform<Input, Output>,
): ImageLibrary<Input, Output> => {
  const { codecs, resize } = resolveLibraryRegistration(registration)
  const registry = new CodecRegistry(codecs)
  return Object.freeze({
    create({ width, height, background, ...options }: CreateImageOptions) {
      validBackground(background)
      const color = Uint8Array.from(parseBackground(background))
      return Image.fromRaw(
        color,
        { ...options, width, height, format: 'rgba8' },
        registry,
        platform,
        resize,
        true,
      )
    },
    fromRaw: (data: RawData, options: RawInputOptions) =>
      Image.fromRaw(data, options, registry, platform, resize),
    formats: (): readonly string[] => registry.formats(),
    open: (input: Input, options?: ImageOpenOptions): Promise<Image<Input, Output>> =>
      Image.open(input, registry, platform, options, resize),
  })
}
