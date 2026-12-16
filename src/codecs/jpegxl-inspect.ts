import type { AbortOptions } from '../abort.ts'
import type { PixelRenderingIntent } from '../color.ts'
import type { ImageLimitOptions } from '../limits.ts'
import { resolveLimits } from '../limits.ts'
import { pixelBytesPerPixel } from '../pixel.ts'
import { createImageSource, type ImageInput, readExactly } from '../source.ts'
import {
  inspectJpegXlSource,
  type JpegXlBoxSummary,
  type JpegXlCodestreamSegment,
  JpegXlCodestreamSource,
} from './jpegxl-container.ts'
import {
  type JpegXlAnimationHeader,
  type JpegXlExtraChannel,
  type JpegXlFrameStructure,
  jpegXlDecodedPixelFormat,
  jpegXlHasNativeModularColor,
  jpegXlXybOutputIsLinear,
  readJpegXlSourceInspectionMetadata,
} from './jpegxl-decode.ts'
import { invalidJpegXlInput } from './jpegxl-errors.ts'
import { parseJpegXlJpegReconstructionHeader } from './jpegxl-jpeg-reconstruction.ts'
import type { JpegXlLimitOptions } from './jpegxl-limits.ts'
import { resolveJpegXlLimits } from './jpegxl-limits.ts'

export interface InspectJpegXlOptions extends AbortOptions {
  readonly limits?: Readonly<ImageLimitOptions & JpegXlLimitOptions>
}

export interface JpegXlResourceEstimates {
  readonly codestreamBytes: number
  readonly metadataBytes: number
  /** Packed bytes for one frame in expectedPixelFormat, excluding decoder working storage. */
  readonly nativeSampleBytes: number
}

export interface JpegXlInspection {
  readonly kind: 'raw-codestream' | 'container'
  readonly organization: 'raw' | 'jxlc' | 'jxlp'
  readonly containerVersion: 0 | 1 | undefined
  readonly codestreamBytes: number
  readonly codestreamSegments: readonly JpegXlCodestreamSegment[]
  readonly boxes: readonly JpegXlBoxSummary[]
  readonly metadataBoxes: readonly JpegXlBoxSummary[]
  readonly width: number
  readonly height: number
  readonly displayWidth: number
  readonly displayHeight: number
  readonly orientation: number
  readonly bitDepth: number
  readonly exponentBits: number
  readonly colorChannels: 1 | 3
  readonly extraChannels: number
  /** In codestream order, including any alpha channels. */
  readonly extraChannelInfo: readonly JpegXlExtraChannel[]
  readonly alpha: 'none' | 'straight' | 'premultiplied'
  readonly alphaChannels: number
  readonly encodedColor: string
  readonly renderingIntent: PixelRenderingIntent
  readonly toneMapping: Readonly<{
    readonly intensityTarget: number
    readonly minNits: number
    readonly relativeToMaxDisplay: boolean
    readonly linearBelow: number
  }>
  readonly intrinsicWidth: number | undefined
  readonly intrinsicHeight: number | undefined
  readonly icc: Readonly<{ readonly present: boolean; readonly decodedBytes: number | undefined }>
  readonly encoding: 'modular' | 'vardct'
  readonly imageKind: 'static' | 'animation'
  readonly animation: JpegXlAnimationHeader | undefined
  readonly preview: boolean
  readonly previewSize: Readonly<{ width: number; height: number }> | undefined
  readonly frameCount: number
  readonly level: 5 | 10 | undefined
  readonly progressivePasses: number
  readonly jpegReconstruction: 'unavailable' | 'metadata-valid'
  readonly exactReconstructionEligibility: 'unavailable' | 'requires-coefficient-validation'
  readonly expectedPixelFormat:
    | 'gray8'
    | 'gray16'
    | 'gray32'
    | 'grayf32'
    | 'rgb8'
    | 'rgb16'
    | 'rgb32'
    | 'rgba8'
    | 'rgba16'
    | 'rgbf32'
    | 'rgbaf32'
  readonly resourceEstimates: JpegXlResourceEstimates
  readonly unsupportedFeatures: readonly string[]
}

const expectedPixelFormat = (
  frame: Readonly<JpegXlFrameStructure>,
  black: JpegXlExtraChannel | undefined,
): JpegXlInspection['expectedPixelFormat'] => {
  const alpha = frame.alphaBitDepth !== undefined
  const gray = frame.colorChannels === 1
  const depth = Math.max(frame.bitDepth, frame.alphaBitDepth ?? 0)
  if (black) {
    const high = Math.max(depth, black.bitDepth.bits) > 8
    if (alpha) return high ? 'rgba16' : 'rgba8'
    return high ? 'rgb16' : 'rgb8'
  }
  const floatColor = frame.sampleFormat === 'floating-point'
  const floatAlpha =
    frame.selectedAlphaChannel !== undefined &&
    frame.extraChannels[frame.selectedAlphaChannel]?.bitDepth.sampleFormat === 'floating-point'
  if (frame.encoding === 'modular' && !floatColor && (depth > 16 || floatAlpha)) {
    // Integer color with a profile defaults to 16-bit sRGB conversion.
    if (frame.iccProfile) return alpha ? 'rgba16' : gray ? 'gray16' : 'rgb16'
    return alpha ? 'rgbaf32' : gray ? 'gray32' : 'rgb32'
  }
  if (floatColor || floatAlpha) {
    if (alpha) return 'rgbaf32'
    return gray && !jpegXlXybOutputIsLinear(frame) ? 'grayf32' : 'rgbf32'
  }
  return jpegXlDecodedPixelFormat(frame)
}

export const inspectJpegXl = async (
  input: ImageInput,
  options: Readonly<InspectJpegXlOptions> = {},
): Promise<JpegXlInspection> => {
  const imageLimits = resolveLimits(options.limits)
  const jpegXlLimits = resolveJpegXlLimits(options.limits)
  const source = await createImageSource(input, imageLimits, options)
  const structure = await inspectJpegXlSource(source, jpegXlLimits, options)
  const logical = new JpegXlCodestreamSource(source, structure)
  const header = await readJpegXlSourceInspectionMetadata(
    logical,
    imageLimits,
    options,
    jpegXlLimits.maxHeaderBytes,
    jpegXlLimits,
  )
  const metadata = header.metadata
  const frame = header.frame
  const colorChannels = frame.colorChannels
  const metadataBytes = structure.metadataBoxes.reduce((sum, box) => sum + box.payloadBytes, 0)
  const native = jpegXlHasNativeModularColor(frame)
  const black =
    native && frame.iccProfile && colorChannels === 3
      ? frame.extraChannels.find((channel) => channel.type === 4)
      : undefined
  const outputPixelFormat = expectedPixelFormat(frame, black)
  const nativeSampleBytes = metadata.width * metadata.height * pixelBytesPerPixel(outputPixelFormat)
  const reconstructionBox = structure.metadataBoxes.find(({ type }) => type === 'jbrd')
  if (reconstructionBox) {
    const contentStart =
      reconstructionBox.offset + reconstructionBox.length - reconstructionBox.payloadBytes
    const payload = await readExactly(source, contentStart, reconstructionBox.payloadBytes, options)
    const reconstruction = parseJpegXlJpegReconstructionHeader(payload, jpegXlLimits)
    const exifMarkers = reconstruction.appMarkers.filter(({ type }) => type === 'exif')
    const xmpMarkers = reconstruction.appMarkers.filter(({ type }) => type === 'xmp')
    if (exifMarkers.length > 1 || xmpMarkers.length > 1) {
      throw invalidJpegXlInput('reconstruction metadata repeats Exif or XMP references')
    }
    const exifBox = structure.metadataBoxes.find(({ type }) => type === 'Exif')
    const xmpBox = structure.metadataBoxes.find(({ type }) => type === 'xml ')
    const exifMarker = exifMarkers[0]
    const xmpMarker = xmpMarkers[0]
    if ((exifMarker === undefined) !== (exifBox === undefined)) {
      throw invalidJpegXlInput('reconstruction Exif reference does not match the container')
    }
    if (exifMarker && exifBox && exifBox.payloadBytes !== exifMarker.byteLength - 5) {
      throw invalidJpegXlInput('reconstruction Exif size does not match the container')
    }
    if ((xmpMarker === undefined) !== (xmpBox === undefined)) {
      throw invalidJpegXlInput('reconstruction XMP reference does not match the container')
    }
    if (xmpMarker && xmpBox && xmpBox.payloadBytes !== xmpMarker.byteLength - 32) {
      throw invalidJpegXlInput('reconstruction XMP size does not match the container')
    }
  }
  const renderingIntent = metadata.colorSemantics?.renderingIntent
  if (!renderingIntent) throw invalidJpegXlInput('rendering intent metadata is missing')
  return Object.freeze({
    kind: structure.kind,
    organization: structure.organization,
    containerVersion: structure.containerVersion,
    codestreamBytes: structure.codestreamBytes,
    codestreamSegments: structure.codestreamSegments,
    boxes: structure.boxes,
    metadataBoxes: structure.metadataBoxes,
    width: metadata.width,
    height: metadata.height,
    displayWidth: (metadata.orientation ?? 1) >= 5 ? metadata.height : metadata.width,
    displayHeight: (metadata.orientation ?? 1) >= 5 ? metadata.width : metadata.height,
    orientation: metadata.orientation ?? 1,
    bitDepth: metadata.bitDepth ?? 8,
    exponentBits: frame.exponentBits,
    colorChannels,
    extraChannels: frame.extraChannels.length,
    extraChannelInfo: frame.extraChannels,
    alpha: metadata.hasAlpha ? (frame.alphaAssociated ? 'premultiplied' : 'straight') : 'none',
    alphaChannels: frame.extraChannels.filter(({ type }) => type === 0).length,
    encodedColor: metadata.colorSpace ?? 'unspecified',
    renderingIntent,
    toneMapping: frame.toneMapping,
    intrinsicWidth: frame.intrinsicWidth,
    intrinsicHeight: frame.intrinsicHeight,
    icc: Object.freeze({
      present: metadata.colorProfile?.kind === 'icc',
      decodedBytes: frame.iccProfile?.byteLength,
    }),
    encoding: header.encoding,
    imageKind: frame.animation === undefined ? 'static' : 'animation',
    animation: frame.animation,
    preview: frame.previewSize !== undefined,
    previewSize: frame.previewSize,
    frameCount: metadata.frames ?? 1,
    level: structure.level,
    progressivePasses: header.progressivePasses,
    jpegReconstruction: reconstructionBox ? 'metadata-valid' : 'unavailable',
    exactReconstructionEligibility: reconstructionBox
      ? 'requires-coefficient-validation'
      : 'unavailable',
    expectedPixelFormat: outputPixelFormat,
    resourceEstimates: Object.freeze({
      codestreamBytes: structure.codestreamBytes,
      metadataBytes,
      nativeSampleBytes,
    }),
    unsupportedFeatures: Object.freeze([
      ...(!native &&
      frame.encoding === 'modular' &&
      (frame.sampleFormat === 'floating-point' ||
        frame.extraChannels.some((channel) => channel.bitDepth.sampleFormat === 'floating-point'))
        ? ['floating-point pixels require native channel extraction']
        : []),
      ...(!native &&
      ((frame.bitDepth > 16 && frame.sampleFormat === 'unsigned-integer') ||
        frame.extraChannels.some(
          (channel) =>
            channel.bitDepth.bits > 16 && channel.bitDepth.sampleFormat === 'unsigned-integer',
        ))
        ? ['integer pixels above 16 bits require native channel extraction']
        : []),
      ...(frame.extraChannels.some((channel) => channel.type !== 0 && channel !== black)
        ? ['non-alpha extra channels require native channel extraction']
        : []),
      ...(reconstructionBox ? [] : ['exact JPEG reconstruction']),
    ]),
  })
}
