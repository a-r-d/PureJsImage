import type { AnimationSelection } from './animation-options.ts'
import type { CompositeBlend } from './blend.ts'
import type { ImageCodec, ImageMetadata } from './codec.ts'
import type { PixelColorSemantics } from './color.ts'
import type { ConvertPixelFormatOptions } from './convert.ts'
import { validateConvertPixelFormatOptions } from './convert.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import type { ImageLimits } from './limits.ts'
import { validateImageDimensions, validateInputSize } from './limits.ts'
import type { LutOptions, LutPixelFormat } from './lut.ts'
import { netpbmMime } from './netpbm-mime.ts'
import type { PixelBlock, PixelFormat, PixelRowFilter } from './pixel.ts'
import type { ImageRuntime } from './runtime.ts'
import type { WorkBudget } from './text/outlines.ts'

export type ResizeFit = 'contain' | 'cover' | 'fill' | 'inside' | 'outside'
export type ResizePosition = CompositeGravity | Readonly<{ x: number; y: number }>
export type ResizeKernel =
  | 'nearest'
  | 'bilinear'
  | 'lanczos3'
  | 'cubic'
  | 'bicubic'
  | 'mitchell'
  | 'lanczos2'
export type Background = 'transparent' | `#${string}`

interface ResizeBase {
  fit?: ResizeFit
  position?: ResizePosition
  background?: Background
  /** 'clamp' also limits cover and fill to the available dimensions. */
  withoutEnlargement?: boolean | 'clamp'
  withoutReduction?: boolean
  kernel?: ResizeKernel
  /** Opt-in transfer-aware resampling. The default keeps historical encoded-sample behavior. */
  colorSpace?: 'encoded' | 'linear-light'
}

export type ResizeOptions = ResizeBase &
  ({ width: number; height?: number } | { height: number; width?: number })

export interface CropOptions {
  x: number
  y: number
  width: number
  height: number
}
export interface WindowOptions {
  readonly center: number
  readonly width: number
}

export type {
  AlphaRemoval,
  ConvertiblePixelFormat,
  ConvertPixelFormatOptions,
  PixelConversionRange,
} from './convert.ts'
export type { LutOptions, LutPixelFormat } from './lut.ts'

export const compositeGravities = [
  'center',
  'north',
  'south',
  'east',
  'west',
  'northeast',
  'northwest',
  'southeast',
  'southwest',
] as const
export type CompositeGravity = (typeof compositeGravities)[number]

export interface CompositeOptions {
  /** Straight-alpha source-over by default. Color modes apply only where both layers overlap. */
  readonly blend?: CompositeBlend
  readonly left?: number
  readonly top?: number
  readonly gravity?: CompositeGravity
  readonly opacity?: number
}

/** A clipped row operation. Only full-height filters may request neighboring rows. */
export interface RowFilterPlan {
  readonly radius?: number
  readonly top: number
  readonly bottom: number
  readonly filter: PixelRowFilter
}

export type RowRenderer = (
  width: number,
  height: number,
  limits: ImageLimits,
  format: PixelFormat,
  color?: PixelColorSemantics,
) => RowFilterPlan | undefined

export const filterTypes = [
  'convolve',
  'median',
  'dilate',
  'erode',
  'threshold',
  'recomb',
  'sepia',
  'normalize',
  'adjust',
] as const
export interface ImageFilter {
  readonly type: (typeof filterTypes)[number]
  /** The filter uses an RGBA canvas and may write nonopaque pixels. */
  readonly requiresAlpha?: boolean
  readonly checkFormat?: (format: PixelFormat) => void
  readonly render: RowRenderer
}

// The statistics entry may be bundled separately from the image pipeline.
export const readPixels = Symbol.for('purejsimage.readPixels')

// The font and image entries can be bundled independently.
export const prepareText = Symbol.for('purejsimage.text')

// Optional layers live in the independently bundled RGBA entry.
export const prepareOverlay = Symbol.for('purejsimage.overlay')
export interface CompositeLayer {
  [prepareOverlay](options: CompositeOptions, limits: ImageLimits): PreparedLayer
}

export interface PreparedLayer {
  readonly type: 'composite'
  readonly render: RowRenderer
  readonly checkFormat?: (format: PixelFormat) => void
}

// The JPEG entry owns the EXIF parser. Other codecs only need the selection hook.
export const selectJpegCredits = Symbol.for('purejsimage.selectJpegCredits')
export interface ExifSelector {
  readonly mask: number
  read(exif: Uint8Array, mask: number): Uint8Array | undefined
}

/** A caller that needs just the clipped coverage mask at a known baseline. */
export interface TextBaseline {
  readonly x: number
  readonly y: number
  readonly budget?: WorkBudget
  paint(left: number, top: number, width: number, height: number, mask: Uint8Array): void
}

/** Logical text layout in pixels before placement, clipping or rasterization. */
export interface TextMeasurement {
  /** Widest line's advance rounded up, including spaces and kerning. */
  readonly width: number
  /** Height of the line boxes with the requested baseline spacing, rounded up. */
  readonly height: number
  /** Number of lines after wrapping, including explicit blank lines. */
  readonly lineCount: number
  /** Width used for gravity and alignment. Reserves maxWidth when supplied, rounded up. */
  readonly boxWidth: number
}

/** Reusable font handle returned by loadFont() from purejsimage/text. */
export interface TextFont {
  [prepareText](
    value: string,
    options: TextOptions,
    baseline?: TextBaseline,
  ): Extract<PipelineOperation, { type: 'text' }> & { readonly measure?: () => TextMeasurement }
}

export interface TextOptions extends CompositeOptions {
  /** Color the glyph mask in canvas coordinates. */
  readonly gradient?: import('./gradient.ts').Gradient
  /** Spacing between glyphs, in output pixels. */
  readonly letterSpacing?: number
  readonly stroke?: Readonly<{ width: number; color: Background }>
  readonly shadow?: Readonly<{ dx: number; dy: number; color: Background }>
  readonly font: TextFont
  /** Em size in pixels. */
  readonly size: number
  readonly color?: Background
  readonly maxWidth?: number
  readonly align?: 'left' | 'center' | 'right'
  /** Distance in pixels between consecutive baselines. */
  readonly lineHeight?: number
}

export interface BlurOptions {
  readonly sigma?: number
}

export interface ModulateOptions {
  readonly brightness?: number
  readonly saturation?: number
  readonly hue?: number
  readonly lightness?: number
}

export interface SharpenOptions extends BlurOptions {
  readonly amount?: number
  readonly threshold?: number
}

export interface RotateOptions {
  background?: Background
}

export interface AvifEncodeOptions {
  /** Encode a still as a grid of square tiles. Use a multiple of 64 from 64 to 2048. */
  tileSize?: number
  /** Total animation plays, from 0 (forever) to 65535. Defaults to the source play count. */
  loop?: number
  /** Frames between animation key frames. The default of 1 makes every frame independent.
   * Set 2 to 65535 to retain one native reference per track. Lossy frames search
   * for motion and lossless frames predict from the same position. */
  keyFrameInterval?: number
  /** Defaults to 8. The encoder scales 8-bit or 16-bit samples to the requested depth. */
  bitDepth?: 8 | 10 | 12
  /** Lossy color defaults to 4:2:0. Use 4:4:4 to keep full chroma resolution. Grayscale stays monochrome. */
  chromaSubsampling?: '420' | '444'
  /** Lossy color quality from 1 (coarsest quantization) to 100 (finest). Defaults to 72. */
  quality?: number
  /** 1 is the default. 2 tries additional prediction modes and coefficient choices. */
  effort?: number
  /** Use true for exact 4:2:0 planes or 'rgb' for exact 4:4:4 RGB at the chosen bit depth. */
  lossless?: boolean | 'rgb'
  /** Optional lossy alpha quality from 1 to 100. Alpha is exact at the chosen depth by default and in lossless mode. */
  alpha?: number
  /** Flatten over an opaque #RRGGBB or #RRGGBBFF color. Omit to preserve alpha. */
  background?: Background
}

export interface JpegEncodeOptions {
  /** Preserve quantized coefficients for MCU-aligned crops and JPEG orientation transforms. */
  preserveCoefficients?: boolean
  /** Drop only partial edge MCUs that would move to the left or top. */
  trimEdges?: boolean
  /** Lossy JPEG quality, from 1 (coarsest) to 100 (finest). Defaults to 80. */
  quality?: number
  progressive?: boolean
  /** Spend more encode time on smaller JPEGs. Baseline samples up to 1 MiB of coefficients
   * for Huffman coding. Uses 4:4:4 at quality 95 and above unless chromaSubsampling is set. */
  optimize?: boolean
  background?: Background
  chromaSubsampling?: '420' | '422' | '444'
  restartInterval?: number
}

interface JpegXlEncodeBaseOptions {
  /** Keep a compatible JPEG XL gain map by default. Set false to strip it, or
   * true to require preservation. Raw codestreams cannot carry gain maps. */
  gainMap?: boolean
  /** Encoder-owned backing-buffer limit; defaults to maxDecodedBytes (1 GiB by default).
   * Includes input staging and temporary/output buffers, excludes caller/sink storage and JS heap. */
  maxWorkingBytes?: number
  /** Maximum encoded bytes, including container and metadata; at most 128 MiB. */
  maxOutputBytes?: number
  /** Lossless defaults to 1. Efforts 1 and 3 skip the extra compression search for
   * 16-bit integer channels. Efforts 5, 7 and 9 try exact residual multipliers,
   * which can reduce file size at the cost of encoding time and temporary memory.
   * In lossy mode, effort 9 adds a full search of alternatives to effort 7. */
  effort?: 1 | 3 | 5 | 7 | 9
  container?: boolean
  /** Select the minimum valid codestream level by default. Level 10 requires container output. */
  codestreamLevel?: 'auto' | 5 | 10
  /** Integer depth through 16 bits, or 32 for lossless Float32 rows. Required for 9 through 15-bit integer data. */
  sampleBitDepth?:
    | 8
    | 9
    | 10
    | 11
    | 12
    | 13
    | 14
    | 15
    | 16
    | 17
    | 18
    | 19
    | 20
    | 21
    | 22
    | 23
    | 24
    | 25
    | 26
    | 27
    | 28
    | 29
    | 30
    | 31
    | 32
  /** Intended alpha depth when it differs from color, including 32 for Float32 alpha. */
  alphaBitDepth?:
    | 8
    | 9
    | 10
    | 11
    | 12
    | 13
    | 14
    | 15
    | 16
    | 17
    | 18
    | 19
    | 20
    | 21
    | 22
    | 23
    | 24
    | 25
    | 26
    | 27
    | 28
    | 29
    | 30
    | 31
    | 32
  /** EXIF-compatible display orientation stored in the JPEG XL image header. */
  orientation?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
  /** Source intrinsic dimensions, independent of stored pixel dimensions. */
  intrinsicSize?: Readonly<{ width: number; height: number }>
  /** Luminance metadata; numeric fields are encoded with finite half precision. */
  toneMapping?: Readonly<{
    intensityTarget: number
    minNits: number
    relativeToMaxDisplay: boolean
    linearBelow: number
  }>
}

export type JpegXlEncodeOptions = JpegXlEncodeBaseOptions &
  (
    | { mode?: 'lossless'; distance?: never; progressive?: never }
    | { mode: 'lossy'; distance?: number; progressive?: boolean }
  )

export interface PngEncodeOptions {
  /** Compare compressed lossless filters before writing a still PNG. */
  optimize?: boolean
  /** Opt in to lossy indexed PNG or a single shared APNG palette. */
  quantize?: Readonly<{
    /** Maximum palette entries, 2 to 256. */
    colors?: number
    /** Error diffusion strength, 0 (default) to 1. */
    dither?: number
    /** Sample storage and quantizer scratch space, defaults to 64 MiB. */
    maxWorkingBytes?: number
  }>
  compressionLevel?: number
  /**
   * Write an indexed still PNG when 8-bit RGB or RGBA output has 256 or fewer colors and the indexed
   * file is smaller. The pixels are unchanged. Defaults to true. Set false to always write
   * grayscale, RGB, or RGBA.
   */
  palette?: boolean
}

export interface WebpEncodeOptions {
  /** Limit lossy YUV storage to 144 rows. Sampling the first band can change encoded pixels and size. */
  lowMemory?: boolean
  /** Lossless VP8L output. Required when nearLossless is set. */
  lossless?: boolean
  /** Lossless search effort 0–6. Lossy effort 6 checks more predictors and adjusts quantization and filtering. */
  effort?: number
  /** VP8L near-lossless preprocessing quality from 0 (strongest) through 100 (off). */
  nearLossless?: number
  quality?: number
  /** Total plays including the first. Zero repeats forever. Defaults to the source play count. */
  loop?: number
}

export interface BmpEncodeOptions {
  alpha?: boolean
}

export interface IcoEncodeOptions {
  /**
   * Square icon sizes from 1 to 256 pixels. The image is fitted inside each square on a
   * transparent background. Defaults to 16, 32 and 48.
   */
  sizes?: readonly number[]
}

export interface GifEncodeOptions {
  /**
   * Floyd-Steinberg dithering strength from 0 (off) to 1 (full). It applies only when a frame has
   * more than 256 colors. Defaults to 1.
   */
  dither?: number
  /** Animation repeat count. 0 repeats forever. Defaults to 0. */
  loop?: number
}

export interface HdrEncodeOptions {
  exposure?: number
  gamma?: number
}

export interface QoiEncodeOptions {
  channels?: 3 | 4
  colorspace?: 'srgb' | 'linear'
}

export interface NetpbmEncodeOptions {
  format?: 'pbm' | 'pgm' | 'ppm' | 'pam' | 'pfm'
  ascii?: boolean
  bitDepth?: 8 | 16
  endian?: 'little' | 'big'
  scale?: number
}

export interface PbmEncodeOptions {
  ascii?: boolean
}

export interface PgmEncodeOptions {
  ascii?: boolean
  bitDepth?: 8 | 16
}

export interface PpmEncodeOptions {
  ascii?: boolean
  bitDepth?: 8 | 16
}

export interface PamEncodeOptions {
  bitDepth?: 8 | 16
}

export interface PfmEncodeOptions {
  endian?: 'little' | 'big'
  scale?: number
}

export interface TgaEncodeOptions {
  alpha?: boolean
  rle?: boolean
}

export interface TiffEncodeOptions {
  compression?: 'deflate'
  predictor?: 'horizontal'
  layout?: 'strips' | 'tiles'
  compressionLevel?: number
  rowsPerStrip?: number
  tileWidth?: number
  tileHeight?: number
  format?: 'classic' | 'bigtiff' | 'auto'
}

export interface ImageWarp {
  readonly ensureAlpha?: boolean
  readonly extraWidth?: number
  readonly extraHeight?: number
  readonly width?: number
  readonly height?: number
  plan(
    width: number,
    height: number,
    format: PixelFormat,
    color?: PixelColorSemantics,
  ): {
    readonly memoryClass: 'streaming-rows' | 'temporary-storage'
    apply(
      blocks: AsyncIterable<PixelBlock>,
      runtime: ImageRuntime,
      signal?: AbortSignal,
    ): AsyncIterable<PixelBlock>
  }
}

export function warpSize(warp: ImageWarp, width: number, height: number) {
  return {
    width: warp.width ?? width + (warp.extraWidth ?? 0),
    height: warp.height ?? height + (warp.extraHeight ?? 0),
  }
}

export const isMetadataOperation = (type: PipelineOperation['type']) =>
  type === 'keepExif' || type === 'keepIcc' || type === 'keepXmp'

export type PipelineOperation =
  | { readonly type: 'warp'; readonly warp: ImageWarp }
  | { readonly type: 'autoOrient' }
  | { readonly type: 'keepExif'; readonly select?: ExifSelector }
  | { readonly type: 'keepIcc' }
  | { readonly type: 'keepXmp' }
  | { readonly type: 'flip' }
  | { readonly type: 'flop' }
  | { readonly type: 'rotate'; readonly degrees: number; readonly options: Readonly<RotateOptions> }
  | ({ readonly type: 'crop' } & Readonly<CropOptions>)
  | ({ readonly type: 'resize' } & Readonly<ResizeOptions>)
  | { readonly type: 'to8Bit' }
  | { readonly type: 'window'; readonly options: Readonly<WindowOptions> }
  | {
      readonly type: 'convertPixelFormat'
      readonly byteAlpha?: boolean
      readonly options: Readonly<ConvertPixelFormatOptions>
    }
  | {
      readonly type: 'composite'
      readonly overlay: Uint8Array
      readonly options: Readonly<CompositeOptions & { gravity: CompositeGravity; opacity: number }>
    }
  | ImageFilter
  | PreparedLayer
  | { readonly type: 'text'; readonly render: RowRenderer }
  | { readonly type: 'grayscale' }
  | { readonly type: 'extractChannel'; readonly channel: number }
  | { readonly type: 'blur'; readonly options: Readonly<Required<BlurOptions>> }
  | { readonly type: 'modulate'; readonly options: Readonly<Required<ModulateOptions>> }
  | { readonly type: 'sharpen'; readonly options: Readonly<Required<SharpenOptions>> }
  | { readonly type: 'lut'; readonly options: Readonly<LutOptions> }
  | {
      readonly type: 'encode'
      readonly format: 'avif'
      readonly options: Readonly<AvifEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'bmp'
      readonly options: Readonly<BmpEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'gif'
      readonly options: Readonly<GifEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'ico'
      readonly options: Readonly<IcoEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'hdr'
      readonly options: Readonly<HdrEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'jpeg'
      readonly options: Readonly<JpegEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'jpegxl'
      readonly options: Readonly<JpegXlEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'png'
      readonly options: Readonly<PngEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'tiff'
      readonly options: Readonly<TiffEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'netpbm'
      readonly options: Readonly<NetpbmEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'qoi'
      readonly options: Readonly<QoiEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'webp'
      readonly options: Readonly<WebpEncodeOptions>
    }
  | {
      readonly type: 'encode'
      readonly format: 'tga'
      readonly options: Readonly<TgaEncodeOptions>
    }

const positiveDimension = (name: string, value: number | undefined): void => {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
    throw invalidInput(`${name} must be a positive safe integer`)
  }
}

export { parseBackground } from './canvas-color.ts'

export function validBackground(background: unknown): asserts background is Background | undefined {
  if (background === undefined || background === 'transparent') return
  if (typeof background !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(background)) {
    throw invalidInput('Background must be transparent, #RRGGBB, or #RRGGBBAA')
  }
}

export const validateCrop = (
  width: number,
  height: number,
  operation: Extract<PipelineOperation, { type: 'crop' }>,
): void => {
  if (operation.x + operation.width > width || operation.y + operation.height > height) {
    throw invalidInput(
      `Crop ${operation.x},${operation.y} ${operation.width}x${operation.height} exceeds ${width}x${height}`,
    )
  }
}

export const createCropOperation = (options: CropOptions): PipelineOperation => {
  const { x, y, width, height } = options
  for (const [name, value] of Object.entries({ x, y, width, height })) {
    if (!Number.isSafeInteger(value) || (name === 'x' || name === 'y' ? value < 0 : value < 1)) {
      throw invalidInput(`Crop ${name} is invalid`)
    }
  }
  return Object.freeze({ type: 'crop', x, y, width, height })
}

export const createRotateOperation = (
  degrees: number,
  options: RotateOptions = {},
): PipelineOperation => {
  if (!Number.isFinite(degrees)) throw invalidInput('Rotate degrees must be a finite number')
  validBackground(options.background)
  return Object.freeze({
    type: 'rotate',
    degrees,
    options: Object.freeze({ ...options }),
  })
}

export const normalizedRotation = (degrees: number): number => ((degrees % 360) + 360) % 360
export const createWindowOperation = (options: WindowOptions): PipelineOperation => {
  if (!Number.isFinite(options.center)) throw invalidInput('Window center must be finite')
  if (!Number.isFinite(options.width) || options.width <= 0) {
    throw invalidInput('Window width must be finite and greater than zero')
  }
  return Object.freeze({ type: 'window', options: Object.freeze({ ...options }) })
}
export const createConvertPixelFormatOperation = (
  options: ConvertPixelFormatOptions,
  byteAlpha = false,
): PipelineOperation => {
  validateConvertPixelFormatOptions(options)
  return Object.freeze({
    type: 'convertPixelFormat',
    ...(byteAlpha && { byteAlpha }),
    options: Object.freeze({
      ...options,
      ...(options.range === undefined ? {} : { range: Object.freeze({ ...options.range }) }),
      ...(options.alphaRemoval === undefined
        ? {}
        : { alphaRemoval: Object.freeze({ ...options.alphaRemoval }) }),
    }),
  })
}

const validateTransformOptions = (value: unknown): void => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidInput('Expected transform options')
  }
}

const finiteInRange = (name: string, value: number, min: number, max: number): number => {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw invalidInput(`${name} must be in [${min}, ${max}]`)
  }
  return value
}

export const createCompositeOperation = (
  overlay: unknown,
  options: CompositeOptions = {},
  limits?: ImageLimits,
): Extract<PipelineOperation, { overlay: Uint8Array }> => {
  if (!(overlay instanceof Uint8Array) || overlay.length === 0) {
    throw invalidInput('Expected overlay bytes or a layer')
  }
  if (limits) validateInputSize(overlay.byteLength, limits)
  return Object.freeze({
    type: 'composite',
    options: compositePlacement(options),
    overlay: new Uint8Array(overlay),
  })
}

export const compositePlacement = (
  options: CompositeOptions,
  defaultGravity: CompositeGravity = 'southeast',
) => {
  validateTransformOptions(options)
  const { left, top, gravity = defaultGravity, opacity = 1, blend } = options
  if (blend !== undefined && typeof blend !== 'function')
    throw invalidInput('Invalid composite blend')
  if ([left, top].some((offset) => offset !== undefined && !Number.isSafeInteger(offset))) {
    throw invalidInput('Invalid composite offset')
  }
  if (!compositeGravities.includes(gravity)) throw invalidInput('Invalid composite gravity')
  return Object.freeze({
    gravity,
    ...(blend && { blend }),
    opacity: finiteInRange('opacity', opacity, 0, 1),
    ...(left !== undefined && { left }),
    ...(top !== undefined && { top }),
  })
}

const validSigma = (sigma: number): number => finiteInRange('sigma', sigma, 0.3, 10)

export const createBlurOperation = (options: BlurOptions = {}): PipelineOperation => {
  validateTransformOptions(options)
  const { sigma = 1 } = options
  return Object.freeze({ type: 'blur', options: Object.freeze({ sigma: validSigma(sigma) }) })
}

export const createModulateOperation = (options: ModulateOptions = {}): PipelineOperation => {
  validateTransformOptions(options)
  const { brightness = 1, saturation = 1, hue = 0, lightness = 0 } = options
  if (!Number.isFinite(hue)) throw invalidInput('hue must be finite')
  return Object.freeze({
    type: 'modulate',
    options: Object.freeze({
      brightness: finiteInRange('brightness', brightness, 0, 10),
      saturation: finiteInRange('saturation', saturation, 0, 10),
      hue,
      lightness: finiteInRange('lightness', lightness, -255, 255),
    }),
  })
}

const rowFilterTypes = [
  'blur',
  'sharpen',
  'modulate',
  'grayscale',
  'extractChannel',
  'composite',
  'text',
] as const
export type RowFilterOperation = Extract<
  PipelineOperation,
  { type: (typeof rowFilterTypes)[number] | ImageFilter['type'] }
>

// Separate lists let codec-only bundles omit both registries.
const builtInFilters: readonly string[] = rowFilterTypes
const optionalFilters: readonly string[] = filterTypes
export const isRowFilter = (operation: PipelineOperation): operation is RowFilterOperation =>
  builtInFilters.includes(operation.type) || optionalFilters.includes(operation.type)

export const createSharpenOperation = (options: SharpenOptions = {}): PipelineOperation => {
  validateTransformOptions(options)
  const { sigma = 1, amount = 1, threshold = 0 } = options
  return Object.freeze({
    type: 'sharpen',
    options: Object.freeze({
      sigma: validSigma(sigma),
      amount: finiteInRange('amount', amount, 0, 10),
      threshold: finiteInRange('threshold', threshold, 0, 255),
    }),
  })
}

export const createLutOperation = (options: LutOptions): PipelineOperation => {
  const channels: Readonly<Record<LutPixelFormat, number>> = {
    gray8: 1,
    rgb8: 3,
    rgba8: 4,
  }
  if (!(options.table instanceof Uint8Array)) {
    throw invalidInput('LUT table must be a Uint8Array')
  }
  const expectedBytes = 256 * channels[options.format]
  if (!Number.isSafeInteger(expectedBytes) || options.table.byteLength !== expectedBytes) {
    throw invalidInput(`LUT ${String(options.format)} table must contain ${expectedBytes} bytes`)
  }
  return Object.freeze({
    type: 'lut',
    options: Object.freeze({ format: options.format, table: Uint8Array.from(options.table) }),
  })
}

export const rotationDimensions = (
  width: number,
  height: number,
  degrees: number,
): { readonly width: number; readonly height: number } => {
  const normalized = normalizedRotation(degrees)
  if (normalized === 0 || normalized === 180) return { width, height }
  if (normalized === 90 || normalized === 270) return { width: height, height: width }
  const radians = (normalized * Math.PI) / 180
  const sin = Math.abs(Math.sin(radians))
  const cos = Math.abs(Math.cos(radians))
  // Trig and angle normalization can push an integral extent a few ulps
  // above its true value. An extra row would move the center by half a pixel.
  const tolerance = 8 * Number.EPSILON * (width + height)
  return {
    width: Math.max(1, Math.ceil(width * cos + height * sin - tolerance)),
    height: Math.max(1, Math.ceil(width * sin + height * cos - tolerance)),
  }
}

export const createResizeOperation = (
  options: ResizeOptions,
): Extract<PipelineOperation, { type: 'resize' }> => {
  const { width, height, kernel, colorSpace, position, background } = options
  if (options.withoutEnlargement !== 'clamp')
    optionalBoolean('withoutEnlargement', options.withoutEnlargement)
  optionalBoolean('withoutReduction', options.withoutReduction)
  positiveDimension('Resize width', width)
  positiveDimension('Resize height', height)
  optionalChoice('Resize kernel', kernel, [
    'nearest',
    'bilinear',
    'lanczos3',
    'cubic',
    'bicubic',
    'mitchell',
    'lanczos2',
  ])
  optionalChoice('Resize fit', options.fit, ['cover', 'contain', 'fill', 'inside', 'outside'])
  optionalChoice('Resize colorSpace', colorSpace, ['encoded', 'linear-light'])
  if (width === undefined && height === undefined) {
    throw invalidInput('Resize requires a width or height')
  }
  if ((options.fit || position || background) && (!width || !height)) {
    throw invalidInput('Resize fit, position, and background require both width and height')
  }
  const { fit = 'cover' } = options
  validBackground(background)
  if (background !== undefined && fit !== 'contain')
    throw invalidInput('Resize background requires contain')
  if (position !== undefined) {
    if (!width || !height || (fit !== 'cover' && fit !== 'contain'))
      throw invalidInput('Position requires cover or contain')
    if (typeof position === 'string') {
      if (!compositeGravities.includes(position)) throw invalidInput('Invalid resize gravity')
    } else {
      if (
        fit !== 'cover' ||
        !position ||
        !Number.isFinite(position.x) ||
        !Number.isFinite(position.y) ||
        position.x < 0 ||
        position.y < 0 ||
        position.x > 1 ||
        position.y > 1
      )
        throw invalidInput('Cover focal coordinates must be between 0 and 1')
      return Object.freeze({
        ...options,
        type: 'resize' as const,
        position: Object.freeze({ x: position.x, y: position.y }),
      })
    }
  }
  return Object.freeze({ ...options, type: 'resize' as const })
}

const encodeOperation = <
  Format extends Extract<PipelineOperation, { type: 'encode' }>['format'],
  Options extends object,
>(
  format: Format,
  options: Options,
) => Object.freeze({ type: 'encode' as const, format, options: Object.freeze({ ...options }) })

const optionalChoice = (
  name: string,
  value: string | number | boolean | undefined,
  choices: readonly (string | number | boolean)[],
) => {
  if (value !== undefined && !choices.includes(value))
    throw invalidInput(`${name} must be one of ${choices.join(', ')}`)
}

const optionalInteger = (
  name: string,
  value: number | undefined,
  min: number,
  max: number,
): void => {
  if (value !== undefined && (!Number.isInteger(value) || value < min || value > max))
    throw invalidInput(`${name} must be an integer from ${min} to ${max}`)
}

export const optionalBoolean = (name: string, value: boolean | undefined): void => {
  if (value !== undefined && typeof value !== 'boolean')
    throw invalidInput(`${name} must be a boolean`)
}

export const validateAvifLossless = ({
  bitDepth,
  chromaSubsampling,
  lossless,
  quality,
  alpha,
  effort,
  background,
}: AvifEncodeOptions): void => {
  optionalChoice('AVIF bitDepth', bitDepth, [8, 10, 12])
  const rgb = lossless === 'rgb'
  optionalChoice(
    'AVIF chromaSubsampling',
    chromaSubsampling,
    rgb ? ['444'] : lossless ? ['420'] : ['420', '444'],
  )
  if (
    (rgb && background !== undefined) ||
    ((rgb || (lossless && (bitDepth ?? 8) > 8)) && (quality ?? alpha ?? effort) !== undefined)
  )
    throw invalidInput('Pixel-lossless AVIF excludes RGB backgrounds, quality, effort and alpha')
}

export const validateAvifTileSize = (size: unknown): number => {
  if (typeof size !== 'number' || !(size >= 64 && size <= 2048 && size % 64 === 0))
    throw invalidInput('AVIF tileSize must be a multiple of 64 from 64 to 2048')
  return size
}

export const createAvifEncodeOperation = (options: AvifEncodeOptions): PipelineOperation => {
  validBackground(options.background)
  optionalInteger('AVIF loop', options.loop, 0, 65_535)
  optionalInteger('AVIF keyFrameInterval', options.keyFrameInterval, 1, 65_535)
  if (options.tileSize !== undefined) validateAvifTileSize(options.tileSize)
  optionalInteger('AVIF quality', options.quality, 1, 100)
  optionalInteger('AVIF alpha quality', options.alpha, 1, 100)
  optionalInteger('AVIF effort', options.effort, 1, 2)
  optionalChoice('AVIF lossless', options.lossless, [false, true, 'rgb'])
  validateAvifLossless(options)
  return encodeOperation('avif', options)
}

export const validateJpegCoefficientOptions = (options: JpegEncodeOptions): void => {
  const { preserveCoefficients, trimEdges } = options
  optionalBoolean('preserveCoefficients', preserveCoefficients)
  if (trimEdges !== undefined && (typeof trimEdges !== 'boolean' || !preserveCoefficients))
    throw invalidInput('trimEdges requires preserveCoefficients and a boolean')
  if (
    preserveCoefficients &&
    Object.keys(options).some((key) => key !== 'trimEdges' && key !== 'preserveCoefficients')
  )
    throw invalidInput('preserveCoefficients excludes re-encode settings')
}

export const createJpegEncodeOperation = (
  options: JpegEncodeOptions,
): Extract<PipelineOperation, { format: 'jpeg' }> => {
  optionalBoolean('JPEG optimize', options.optimize)
  optionalBoolean('JPEG progressive', options.progressive)
  optionalInteger('JPEG quality', options.quality, 1, 100)
  optionalChoice('JPEG chromaSubsampling', options.chromaSubsampling, ['420', '422', '444'])
  optionalInteger('JPEG restartInterval', options.restartInterval, 0, 65_535)
  validBackground(options.background)
  return encodeOperation('jpeg', options)
}

export const createJpegXlEncodeOperation = (options: JpegXlEncodeOptions): PipelineOperation => {
  const { maxWorkingBytes, maxOutputBytes, mode, effort, progressive, distance, codestreamLevel } =
    options
  positiveDimension('JPEG XL maxWorkingBytes', maxWorkingBytes)
  optionalInteger('JPEG XL maxOutputBytes', maxOutputBytes, 1, 134_217_728)
  optionalChoice('JPEG XL mode', mode, ['lossless', 'lossy'])
  if (progressive !== undefined && (typeof progressive !== 'boolean' || mode !== 'lossy'))
    throw invalidInput('JPEG XL progressive requires a boolean and mode: lossy')
  if (distance !== undefined && mode !== 'lossy')
    throw invalidInput('JPEG XL distance requires mode: lossy')
  if (distance !== undefined) finiteInRange('JPEG XL lossy distance', distance, 0.25, 25)
  optionalChoice('JPEG XL effort', effort, [1, 3, 5, 7, 9])
  optionalBoolean('JPEG XL container', options.container)
  optionalBoolean('JPEG XL gainMap', options.gainMap)
  if (options.gainMap && options.container === false)
    throw invalidInput('JPEG XL gain maps require container output')
  optionalChoice('JPEG XL codestreamLevel', codestreamLevel, ['auto', 5, 10])
  optionalInteger('JPEG XL sampleBitDepth', options.sampleBitDepth, 8, 32)
  optionalInteger('JPEG XL alphaBitDepth', options.alphaBitDepth, 8, 32)
  return encodeOperation('jpegxl', {
    ...options,
    ...(options.intrinsicSize && { intrinsicSize: Object.freeze({ ...options.intrinsicSize }) }),
    ...(options.toneMapping && { toneMapping: Object.freeze({ ...options.toneMapping }) }),
  })
}

export const createPngEncodeOperation = (options: PngEncodeOptions): PipelineOperation => {
  optionalInteger('PNG compressionLevel', options.compressionLevel, 0, 9)
  const q = options.quantize
  return encodeOperation(
    'png',
    q && typeof q === 'object' && !Array.isArray(q)
      ? { ...options, quantize: Object.freeze({ ...q }) }
      : options,
  )
}

export const createWebpEncodeOperation = (options: WebpEncodeOptions): PipelineOperation => {
  optionalInteger('WebP quality', options.quality, 1, 100)
  optionalBoolean('WebP lossless', options.lossless)
  optionalBoolean('WebP lowMemory', options.lowMemory)
  if (options.lowMemory && options.lossless)
    throw invalidInput('WebP lowMemory requires lossy output')
  optionalInteger('WebP effort', options.effort, 0, 6)
  optionalInteger('WebP nearLossless', options.nearLossless, 0, 100)
  if (options.nearLossless !== undefined && options.lossless !== true) {
    throw invalidInput('WebP nearLossless requires lossless: true')
  }
  optionalInteger('WebP loop', options.loop, 0, 65_535)
  return encodeOperation('webp', options)
}

export const createBmpEncodeOperation = (options: BmpEncodeOptions): PipelineOperation => {
  optionalBoolean('BMP alpha', options.alpha)
  return encodeOperation('bmp', options)
}

export const createIcoEncodeOperation = (options: IcoEncodeOptions): PipelineOperation => {
  const sizes = options.sizes
  if (
    sizes !== undefined &&
    (sizes.length < 1 ||
      sizes.length > 16 ||
      sizes.some((size) => !Number.isInteger(size) || size < 1 || size > 256))
  ) {
    throw invalidInput('ICO sizes must list 1 to 16 integers from 1 to 256')
  }
  return encodeOperation('ico', sizes === undefined ? {} : { sizes: Object.freeze([...sizes]) })
}

export const createGifEncodeOperation = (options: GifEncodeOptions): PipelineOperation => {
  if (options.dither !== undefined) finiteInRange('GIF dither', options.dither, 0, 1)
  optionalInteger('GIF loop', options.loop, 0, 65_535)
  return encodeOperation('gif', options)
}

const optionalPositive = (name: string, value: number | undefined): void => {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0))
    throw invalidInput(`${name} must be finite and greater than zero`)
}

export const createHdrEncodeOperation = (options: HdrEncodeOptions): PipelineOperation => {
  optionalPositive('Radiance HDR exposure', options.exposure)
  optionalPositive('Radiance HDR gamma', options.gamma)
  return encodeOperation('hdr', options)
}

export const createQoiEncodeOperation = (options: QoiEncodeOptions): PipelineOperation => {
  optionalChoice('QOI channels', options.channels, [3, 4])
  optionalChoice('QOI colorspace', options.colorspace, ['srgb', 'linear'])
  return encodeOperation('qoi', options)
}

export const createNetpbmEncodeOperation = (options: NetpbmEncodeOptions): PipelineOperation => {
  const { format, bitDepth, endian, scale } = options
  optionalChoice('Netpbm format', format, ['pbm', 'pgm', 'ppm', 'pam', 'pfm'])
  optionalBoolean('Netpbm ascii', options.ascii)
  optionalChoice('Netpbm bitDepth', bitDepth, [8, 16])
  optionalChoice('PFM endian', endian, ['little', 'big'])
  optionalPositive('PFM scale', scale)
  if (format === 'pam' && options.ascii === true) {
    throw invalidInput('PAM does not have an ASCII encoding')
  }
  if (format === 'pfm' && (options.ascii !== undefined || bitDepth !== undefined)) {
    throw invalidInput('PFM does not use ascii or bitDepth options')
  }
  return encodeOperation('netpbm', options)
}

export const createTgaEncodeOperation = (options: TgaEncodeOptions): PipelineOperation => {
  optionalBoolean('TGA alpha', options.alpha)
  optionalBoolean('TGA rle', options.rle)
  return encodeOperation('tga', options)
}

export const createTiffEncodeOperation = (options: TiffEncodeOptions): PipelineOperation => {
  const { layout, format, rowsPerStrip, tileWidth, tileHeight } = options
  if (options.compression !== undefined && options.compression !== 'deflate') {
    throw invalidInput('TIFF compression must be deflate')
  }
  if (options.predictor !== undefined && options.predictor !== 'horizontal') {
    throw invalidInput('TIFF predictor must be horizontal')
  }
  optionalChoice('TIFF layout', layout, ['strips', 'tiles'])
  optionalChoice('TIFF format', format, ['classic', 'bigtiff', 'auto'])
  positiveDimension('TIFF rowsPerStrip', rowsPerStrip)
  positiveDimension('TIFF tileWidth', tileWidth)
  positiveDimension('TIFF tileHeight', tileHeight)
  if (layout === 'tiles' && rowsPerStrip !== undefined) {
    throw invalidInput('TIFF rowsPerStrip requires layout: strips')
  }
  if (
    layout === 'tiles' &&
    ((tileWidth !== undefined && tileWidth % 16 !== 0) ||
      (tileHeight !== undefined && tileHeight % 16 !== 0))
  ) {
    throw invalidInput('TIFF tile dimensions must be multiples of 16')
  }
  optionalInteger('TIFF compressionLevel', options.compressionLevel, 0, 9)
  return encodeOperation('tiff', options)
}

// A rounded scale can put a half-pixel tie just below the midpoint, e.g.
// 11 * (15 / 22). Use the same tie rule for the canvas and its content.
export const scaledDimension = (size: number, scale: number): number => {
  const scaled = size * scale
  return Math.max(1, Math.round(scaled + Number.EPSILON * scaled))
}

export const calculateResizeDimensions = (
  width: number,
  height: number,
  options: ResizeOptions,
): { width: number; height: number } => {
  const { width: w, height: h, fit = 'cover', withoutEnlargement, withoutReduction } = options
  const limit = (factor: number) =>
    (withoutEnlargement && factor > 1) || (withoutReduction && factor < 1) ? 1 : factor
  if (w !== undefined && h !== undefined) {
    if (fit === 'cover' || fit === 'fill' || fit === 'contain') {
      const bound = (target: number, source: number) => {
        if (fit !== 'contain' && withoutEnlargement === 'clamp' && target > source) return source
        if (fit !== 'cover' && withoutReduction && target < source) return source
        return target
      }
      return { width: bound(w, width), height: bound(h, height) }
    }
  } else if (w === undefined && h === undefined)
    throw invalidInput('Resize requires a width or height')

  const scale = limit(
    w === undefined
      ? Number(h) / height
      : h === undefined
        ? w / width
        : (fit === 'inside' ? Math.min : Math.max)(w / width, h / height),
  )
  return {
    width: scaledDimension(width, scale),
    height: scaledDimension(height, scale),
  }
}

interface FrameSelection {
  readonly frame: number | undefined
  readonly resolutionLevel: number | undefined
}

export const frameSelection = (
  { frame, resolutionLevel }: FrameSelection,
  signal?: AbortSignal,
) => ({
  ...(signal && { signal }),
  ...(frame !== undefined && { frame }),
  ...(resolutionLevel !== undefined && { resolutionLevel }),
})

export const metadataSelection = (
  context: FrameSelection & {
    readonly outputMode?: 'pixels' | 'animation' | 'coefficients'
    readonly alphaChannel: number | undefined
  },
  signal?: AbortSignal,
) => ({
  ...frameSelection(context, signal),
  ...(context.outputMode === 'animation' && { animated: true }),
  ...(context.alphaChannel !== undefined && { alphaChannel: context.alphaChannel }),
})

export const planJpegCoefficients = (
  codec: ImageCodec,
  source: ImageMetadata,
  operations: readonly PipelineOperation[],
  limits: ImageLimits,
) => {
  if (codec.format !== 'jpeg' || !codec.jpegCoefficients)
    throw unsupportedOperation('preserveCoefficients requires a coefficient-capable JPEG source')
  return codec.jpegCoefficients(source, operations, limits)
}

const translucent = (background?: Background) =>
  background === undefined ||
  background === 'transparent' ||
  (background.length === 9 && background.slice(7).toLowerCase() !== 'ff')

// Arbitrary angles expand grayscale so the background may have its own color.
export const rotationPixelFormat = (format: PixelFormat, background?: Background) =>
  format === 'rgba8' || translucent(background) ? 'rgba8' : 'rgb8'

// These decoders emit RGBA even for opaque inputs. An explicit channel
// conversion takes precedence over the decoder's layout.
const decodesRgba = (format: string, channels?: number) =>
  channels === undefined && ['gif', 'webp', 'avif', 'heif'].includes(format)

const planCanvasChannels = (metadata: ImageMetadata, background?: Background) => {
  metadata.hasAlpha ||= translucent(background) || decodesRgba(metadata.format, metadata.channels)
  metadata.channels = metadata.hasAlpha ? 4 : 3
}

export const planMetadata = (
  source: ImageMetadata,
  operations: readonly PipelineOperation[],
  limits: ImageLimits,
  context?: {
    readonly outputMode: 'animation' | 'pixels' | 'coefficients'
    readonly animation?: AnimationSelection
    readonly colorOutput?: 'preserve' | 'srgb' | undefined
  },
): ImageMetadata => {
  let metadata = { ...source }
  let keepIcc = false
  let output: Extract<PipelineOperation, { type: 'encode' }> | undefined

  for (const operation of operations) {
    const { type } = operation
    // Like planOutput, run all transforms before applying the last encoder.
    if (type === 'encode') output = operation
    if (type === 'keepIcc') keepIcc = true
    if ('requiresAlpha' in operation && operation.requiresAlpha) {
      metadata.hasAlpha = true
      metadata.channels = 4
    }
    if (type === 'window' || type === 'to8Bit') {
      metadata.bitDepth = 8
      metadata.sampleFormat = 'unsigned-integer'
      continue
    }
    if (
      type === 'convertPixelFormat' ||
      type === 'grayscale' ||
      type === 'extractChannel' ||
      type === 'lut'
    ) {
      const format =
        type === 'grayscale' || type === 'extractChannel' ? 'gray8' : operation.options.format
      const gray = format.startsWith('gray')
      const hasAlpha = format.startsWith('rgba')
      const floating = format.endsWith('f32')
      metadata = {
        ...metadata,
        bitDepth: floating ? 32 : format.endsWith('16') ? 16 : 8,
        sampleFormat: floating ? 'floating-point' : 'unsigned-integer',
        channels: gray ? 1 : hasAlpha ? 4 : 3,
        hasAlpha,
        colorSpace: gray ? 'gray' : type === 'lut' ? 'sRGB' : 'rgb',
      }
      continue
    }
    if (type === 'autoOrient' || type === 'flip' || type === 'flop') {
      // A previous turn can reset the output tag. Auto-orient still uses the input tag.
      const { orientation } = source
      if (orientation !== undefined) {
        if (type === 'autoOrient' && orientation >= 5 && orientation <= 8) {
          const { width, height } = metadata
          metadata.width = height
          metadata.height = width
        }
        metadata.orientation = 1
      }
      continue
    }

    if (type === 'crop') {
      validateCrop(metadata.width, metadata.height, operation)
      metadata.width = operation.width
      metadata.height = operation.height
      continue
    }

    if (type === 'warp' || type === 'rotate' || type === 'resize') {
      const { width, height } = metadata
      if (type === 'warp') {
        const { intrinsicWidth: _width, intrinsicHeight: _height, ...canvas } = metadata
        metadata = { ...canvas, ...warpSize(operation.warp, width, height) }
      } else if (type === 'rotate') {
        Object.assign(metadata, rotationDimensions(width, height, operation.degrees))
        if (metadata.orientation !== undefined) metadata.orientation = 1
        if (normalizedRotation(operation.degrees) % 90 !== 0) {
          planCanvasChannels(metadata, operation.options.background)
          metadata.colorSpace = 'rgb'
        }
      } else {
        Object.assign(metadata, calculateResizeDimensions(width, height, operation))
        if (operation.fit === 'contain') {
          if (metadata.channels === 1 || metadata.colorSpace === 'gray') metadata.colorSpace = 'rgb'
          planCanvasChannels(metadata, operation.background)
        }
      }
      validateImageDimensions(metadata.width, metadata.height, metadata.frames ?? 1, limits)
    }
  }

  if (!output) return metadata
  const { format, options } = output
  // Metadata is already a private copy. Apply common output fields once.
  let depth = metadata.bitDepth ?? 8
  // AVIF reports coded depth on the input. Explicit pixel conversions already
  // replaced it with their storage depth, so leave those requests alone.
  if (source.format === 'avif' && (depth === 10 || depth === 12)) {
    const profile = source.colorProfile
    const hdr = profile?.kind === 'nclx' && [16, 18].includes(profile.transferCharacteristics)
    const still = !context?.animation && (source.frames ?? 1) === 1
    depth = context?.colorOutput === 'preserve' && still && !hdr ? 16 : 8
  }
  metadata.format = format
  metadata.mimeType = `image/${format}`
  metadata.bitDepth = 8
  if (format === 'ico') {
    const largest = Math.max(...(options.sizes ?? [16, 32, 48]))
    metadata.width = largest
    metadata.height = largest
    metadata.frames = 1
    metadata.hasAlpha = true
    metadata.mimeType = 'image/x-icon'
    metadata.bitDepth = 32
  } else if (format === 'bmp') {
    metadata.hasAlpha = options.alpha ?? metadata.hasAlpha
    metadata.bitDepth = metadata.hasAlpha ? 32 : 24
  } else if (format === 'avif') {
    const { lossless, background, bitDepth = 8 } = options
    const animated = context?.outputMode === 'animation'
    const fullChroma =
      lossless === 'rgb' ||
      options.chromaSubsampling === '444' ||
      (options.tileSize !== undefined &&
        !options.chromaSubsampling &&
        !lossless &&
        (metadata.width % 2 !== 0 || metadata.height % 2 !== 0))
    // Grayscale PNG decodes to one channel, while grayscale JPEG expands to RGB.
    const gray =
      !lossless &&
      !metadata.hasAlpha &&
      (metadata.channels === 1 || (source.format === 'png' && metadata.colorSpace === 'gray'))
    // Grids and sequences keep a consistent alpha layout even for opaque RGBA cells.
    const hasAlpha =
      background === undefined &&
      (metadata.hasAlpha ||
        (options.tileSize !== undefined && decodesRgba(source.format, metadata.channels)) ||
        (animated && (!!context.animation || (source.frames ?? 1) > 1) && metadata.channels !== 1))
    // Source compression, sample ranges and profile fields describe the input only.
    metadata = {
      format,
      mimeType: metadata.mimeType,
      width: metadata.width,
      height: metadata.height,
      frames: animated ? (metadata.frames ?? 1) : 1,
      bitDepth,
      hasAlpha,
      channels: gray ? 1 : hasAlpha ? 4 : 3,
      chromaSubsampling: gray ? '400' : fullChroma ? '444' : '420',
      codecProfile: bitDepth === 12 ? 2 : fullChroma && !gray ? 1 : 0,
    }
    // Some decoders only inspect ICC bytes at encode time. Leave the profile
    // unspecified if preservation was requested and the header is inconclusive.
    if (!keepIcc) metadata.colorSpace = 'srgb'
    else if (source.colorProfile?.kind === 'icc') {
      metadata.colorSpace = 'icc'
      metadata.colorProfile = source.colorProfile
    }
  } else if (format === 'jpegxl' || format === 'png') {
    if (format === 'jpegxl') {
      metadata.lossless = options.mode !== 'lossy'
      metadata.mimeType = 'image/jxl'
    } else if (source.format === 'avif' && metadata.channels === undefined) metadata.hasAlpha = true
    metadata.bitDepth = depth > 8 ? 16 : 8
  } else if (format === 'jpeg') {
    metadata.hasAlpha = false
    if (metadata.channels === 4) metadata.channels = 3
  } else if (format === 'hdr') metadata.mimeType = 'image/vnd.radiance'
  else if (format === 'netpbm') {
    const kind = options.format
    metadata.mimeType = kind ? netpbmMime[kind] : 'image/x-portable-anymap'
    metadata.bitDepth =
      kind === 'pbm' ? 1 : kind === 'pfm' ? 32 : (options.bitDepth ?? (depth === 16 ? 16 : 8))
  } else if (format === 'tga') metadata.mimeType = 'image/x-tga'
  return metadata
}
