import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import {
  type ImageLibraryRegistration,
  type ImageResizeAccelerator,
  resolveLibraryRegistration,
} from './accelerator.ts'
import { CodecRegistry, type ImageCodec, type ImageMetadata } from './codec.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import type { EvidenceContext } from './evidence.ts'
import { imageExecutionPlanInput } from './execution-plan-contract.ts'
import type { ImageLimitOptions, ImageLimits } from './limits.ts'
import { resolveLimits } from './limits.ts'
import type {
  AvifEncodeOptions,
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
  metadataSelection,
  planJpegCoefficients,
  planMetadata,
  prepareOverlay,
  prepareText,
  readPixels,
  selectJpegCredits,
  validateJpegCoefficientOptions,
} from './pipeline.ts'
import { type RawData, type RawInputOptions, rawInput } from './raw-input.ts'
import type { RawOutput, RawPixels } from './raw-output.ts'
import type { CollectedOutput, ImageRuntime } from './runtime.ts'
import type { ImageSink } from './sink.ts'
import { bindImageSourceSignal, type ImageSource, withSourceSession } from './source.ts'

export interface ImageExecutionOptions extends AbortOptions {
  /** Explicit caller-owned evidence context. Omit for the allocation-free default path. */
  readonly evidence?: EvidenceContext
}

export interface ImageOpenOptions extends AbortOptions {
  /** Maximum parallel jobs. Defaults to 1. Node PNG compression uses up to four jobs,
   * at roughly 1.5 MiB per job including input, dictionary, zlib state and compressed output. */
  readonly threads?: number
  readonly limits?: ImageLimitOptions
  readonly frame?: number
  /**
   * Process every frame of an APNG, GIF or WebP and write an APNG, GIF or WebP. Crop, resize, rotate,
   * flip and flop apply to each frame. Formats without animation support decode as usual.
   */
  readonly animated?: boolean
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
  createFileSink?(path: string): ImageSink
}

export interface ImageLibrary<Input, Output extends Uint8Array> {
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
  ): Image<Input, Output> {
    if (!options) throw invalidInput('Raw input requires dimensions and format')
    throwIfAborted(options.signal)
    const limits = resolveLimits(options.limits)
    const threads = resolveThreads(options.threads, platform.runtime)
    return new Image({
      ...rawInput(data, options, limits),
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
    if (frame !== undefined && (!Number.isSafeInteger(frame) || frame < 0)) {
      throw invalidInput('frame must be a non-negative safe integer')
    }
    if (
      resolutionLevel !== undefined &&
      (!Number.isSafeInteger(resolutionLevel) || resolutionLevel < 0)
    ) {
      throw invalidInput('resolutionLevel must be a non-negative safe integer')
    }
    if (animated !== undefined && typeof animated !== 'boolean') {
      throw invalidInput('animated must be a boolean')
    }
    if (animated === true && frame !== undefined) {
      throw invalidInput('animated and frame cannot be combined')
    }
    if (tolerantDecoding !== undefined && typeof tolerantDecoding !== 'boolean') {
      throw invalidInput('tolerantDecoding must be a boolean')
    }
    const threads = resolveThreads(options.threads, platform.runtime)
    const limits = resolveLimits(options.limits)
    throwIfAborted(options.signal)
    const source = await platform.createImageSource(input, limits, options)
    const codec = await withSourceSession(source, () => registry.detect(source, options))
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
      sourceMetadata,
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

  crop(options: CropOptions): Image<Input, Output> {
    return this.#append(createCropOperation(options))
  }

  resize(options: ResizeOptions): Image<Input, Output> {
    return this.#append(createResizeOperation(options))
  }
  window(options: WindowOptions): Image<Input, Output> {
    return this.#append(createWindowOperation(options))
  }

  convertPixelFormat(options: ConvertPixelFormatOptions): Image<Input, Output> {
    return this.#append(createConvertPixelFormatOperation(options))
  }

  lut(options: LutOptions): Image<Input, Output> {
    return this.#append(createLutOperation(options))
  }

  composite(
    overlay: Uint8Array | CompositeLayer,
    options: CompositeOptions = {},
  ): Image<Input, Output> {
    const { limits } = this.#context
    if (!(overlay instanceof Uint8Array) && typeof overlay?.[prepareOverlay] === 'function')
      return this.#append(overlay[prepareOverlay](options, limits))
    return this.#append(createCompositeOperation(overlay, options, limits))
  }

  text(value: string, options: TextOptions): Image<Input, Output> {
    const prepare = options?.font?.[prepareText]
    if (typeof prepare !== 'function') throw invalidInput('Expected a loaded font')
    return this.#append(prepare(value, options))
  }

  /** Apply a geometric transform from purejsimage/geometry. */
  warp(warp: ImageWarp): Image<Input, Output> {
    if (typeof warp?.plan !== 'function') throw invalidInput('Expected a geometric transform')
    return this.#append(Object.freeze({ type: 'warp', warp }))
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
    return this.#append(createRotateOperation(degrees, options))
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
  encode(
    ...args:
      | [format: 'avif', options?: AvifEncodeOptions | undefined]
      | [format: 'bmp', options?: BmpEncodeOptions | undefined]
      | [format: 'gif', options?: GifEncodeOptions | undefined]
      | [format: 'hdr', options?: HdrEncodeOptions | undefined]
      | [format: 'ico', options?: IcoEncodeOptions | undefined]
      | [format: 'jpeg', options?: JpegEncodeOptions | undefined]
      | [format: 'jpegxl', options?: JpegXlEncodeOptions | undefined]
      | [format: 'netpbm', options?: NetpbmEncodeOptions | undefined]
      | [format: 'png', options?: PngEncodeOptions | undefined]
      | [format: 'qoi', options?: QoiEncodeOptions | undefined]
      | [format: 'tga', options?: TgaEncodeOptions | undefined]
      | [format: 'tiff', options?: TiffEncodeOptions | undefined]
      | [format: 'webp', options?: WebpEncodeOptions | undefined]
  ): Image<Input, Output> {
    if (args[0] === 'png') return this.png(args[1])
    if (args[0] === 'avif') return this.avif(args[1])
    if (args[0] === 'tga') {
      const { alpha, rle } = args[1] ?? {}
      return this.tga({
        ...(alpha === undefined ? {} : { alpha }),
        ...(rle === undefined ? {} : { rle }),
      })
    }
    const [format, options = {}] = args
    if (format === 'hdr') {
      return this.#append(
        createHdrEncodeOperation({
          ...('exposure' in options && options.exposure !== undefined
            ? { exposure: options.exposure }
            : {}),
          ...('gamma' in options && options.gamma !== undefined ? { gamma: options.gamma } : {}),
        }),
      )
    }
    if (format === 'jpeg') {
      if ('preserveCoefficients' in options || 'trimEdges' in options)
        return this.#jpegCoefficientOptions(options)
      return this.#append(
        createJpegEncodeOperation({
          ...('quality' in options &&
            options.quality !== undefined && { quality: options.quality }),
          ...('optimize' in options &&
            options.optimize !== undefined && { optimize: options.optimize }),
          ...('progressive' in options &&
            options.progressive !== undefined && { progressive: options.progressive }),
          ...('background' in options &&
            options.background !== undefined && { background: options.background }),
          ...('chromaSubsampling' in options &&
            options.chromaSubsampling !== undefined && {
              chromaSubsampling: options.chromaSubsampling,
            }),
          ...('restartInterval' in options &&
            options.restartInterval !== undefined && { restartInterval: options.restartInterval }),
        }),
      )
    }
    if (format === 'jpegxl') {
      return this.#append(
        createJpegXlEncodeOperation({
          ...('mode' in options && options.mode !== undefined ? { mode: options.mode } : {}),
          ...('effort' in options && options.effort === 1 ? { effort: options.effort } : {}),
          ...('container' in options && options.container !== undefined
            ? { container: options.container }
            : {}),
        }),
      )
    }
    if (format === 'gif') {
      return this.#append(
        createGifEncodeOperation({
          ...('dither' in options && options.dither !== undefined
            ? { dither: options.dither }
            : {}),
          ...('loop' in options && options.loop !== undefined ? { loop: options.loop } : {}),
        }),
      )
    }
    if (format === 'ico') {
      return this.#append(
        createIcoEncodeOperation(
          'sizes' in options && options.sizes !== undefined ? { sizes: options.sizes } : {},
        ),
      )
    }
    if (format === 'bmp') {
      return this.#append(
        createBmpEncodeOperation({
          ...('alpha' in options && options.alpha !== undefined ? { alpha: options.alpha } : {}),
        }),
      )
    }
    if (format === 'netpbm') {
      return this.#append(
        createNetpbmEncodeOperation({
          ...('format' in options &&
          (options.format === 'pbm' ||
            options.format === 'pgm' ||
            options.format === 'ppm' ||
            options.format === 'pam' ||
            options.format === 'pfm')
            ? { format: options.format }
            : {}),
          ...('ascii' in options && options.ascii !== undefined ? { ascii: options.ascii } : {}),
          ...('bitDepth' in options && options.bitDepth !== undefined
            ? { bitDepth: options.bitDepth }
            : {}),
          ...('endian' in options && options.endian !== undefined
            ? { endian: options.endian }
            : {}),
          ...('scale' in options && options.scale !== undefined ? { scale: options.scale } : {}),
        }),
      )
    }
    if (format === 'qoi') {
      return this.#append(
        createQoiEncodeOperation({
          ...('channels' in options && options.channels !== undefined
            ? { channels: options.channels }
            : {}),
          ...('colorspace' in options && options.colorspace !== undefined
            ? { colorspace: options.colorspace }
            : {}),
        }),
      )
    }

    if (format === 'tiff') {
      return this.#append(
        createTiffEncodeOperation({
          ...('compression' in options && options.compression !== undefined
            ? { compression: options.compression }
            : {}),
          ...('predictor' in options && options.predictor !== undefined
            ? { predictor: options.predictor }
            : {}),
          ...('layout' in options && options.layout !== undefined
            ? { layout: options.layout }
            : {}),
          ...('compressionLevel' in options && options.compressionLevel !== undefined
            ? { compressionLevel: options.compressionLevel }
            : {}),
          ...('rowsPerStrip' in options && options.rowsPerStrip !== undefined
            ? { rowsPerStrip: options.rowsPerStrip }
            : {}),
          ...('tileWidth' in options && options.tileWidth !== undefined
            ? { tileWidth: options.tileWidth }
            : {}),
          ...('tileHeight' in options && options.tileHeight !== undefined
            ? { tileHeight: options.tileHeight }
            : {}),
          ...('format' in options &&
          (options.format === 'auto' ||
            options.format === 'classic' ||
            options.format === 'bigtiff')
            ? { format: options.format }
            : {}),
        }),
      )
    }
    if (args[0] === 'webp') return this.webp(args[1])
    throw unsupportedOperation('Unknown output format')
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
      this.#operations.some(
        (op) => op.type === 'encode' || op.type === 'keepExif' || op.type === 'keepIcc',
      )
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

  async toBuffer(options: Readonly<ImageExecutionOptions> = {}): Promise<Output> {
    const output = this.#context.platform.createCollectedOutput()
    await this.toSink(output.sink, options)
    throwIfAborted(options.signal)
    return output.result()
  }

  async toUint8Array(options: Readonly<ImageExecutionOptions> = {}): Promise<Uint8Array> {
    return this.toBuffer(options)
  }

  async toBlob(options: Readonly<ImageExecutionOptions> = {}): Promise<Blob> {
    const metadata = await this.metadata(options)
    const mimeType = this.#context.registry.get(metadata.format)?.mimeTypes[0]
    const output = await this.toBuffer(options)
    throwIfAborted(options.signal)
    return new Blob([Uint8Array.from(output)], {
      type: mimeType ?? 'application/octet-stream',
    })
  }

  async toSink(sink: ImageSink, options: Readonly<ImageExecutionOptions> = {}): Promise<void> {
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

  async toFile(path: string, options: Readonly<ImageExecutionOptions> = {}): Promise<void> {
    const createFileSink = this.#context.platform.createFileSink
    if (!createFileSink) {
      throw unsupportedOperation('File path output is not available in this runtime')
    }
    await this.toSink(createFileSink(path), options)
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
    fromRaw: (data: RawData, options: RawInputOptions) =>
      Image.fromRaw(data, options, registry, platform, resize),
    formats: (): readonly string[] => registry.formats(),
    open: (input: Input, options?: ImageOpenOptions): Promise<Image<Input, Output>> =>
      Image.open(input, registry, platform, options, resize),
  })
}
