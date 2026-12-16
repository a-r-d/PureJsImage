import type {
  DecoderOptions,
  EncodeRequest,
  ImageCodec,
  ImageDecoder,
  ImageEncoder,
  MetadataPreservationOptions,
  PreservedMetadata,
} from '../codec.ts'
import { jpegPixelEncoders } from '../codec.ts'
import { referenceJpegCodecs } from '../decode-scale.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import type { PixelBlock } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageSource, SourceReader } from '../source.ts'
import { uint16BigEndian } from './helpers.ts'
import type { BaselineJpeg, JpegCoefficientRenderImage, JpegRegion } from './jpeg-baseline.ts'
import { decodeJpeg } from './jpeg-decoder-entry.ts'
import { jpegRasterInput, standaloneMarkers } from './jpeg-input.ts'
import { isJpegExif } from './jpeg-metadata.ts'

export interface JpegAccelerationRequest {
  readonly jpeg: BaselineJpeg
  readonly region: JpegRegion
  readonly scaleDenominator: 1 | 2 | 4 | 8
  readonly tolerantDecoding: boolean
}

export interface JpegCoefficientAccelerationRequest {
  readonly jpeg: JpegCoefficientRenderImage
  readonly region: JpegRegion
  readonly scaleDenominator: 1 | 2 | 4 | 8
}

export interface JpegAcceleration {
  renderCoefficients?(
    request: JpegCoefficientAccelerationRequest,
  ): Promise<AsyncIterable<PixelBlock> | undefined>
  /** Decode progressive scans into compact planes before row reconstruction. */
  progressiveCoefficients?(
    source: ImageSource,
    limits: ImageLimits,
    options: Readonly<DecoderOptions>,
  ): Promise<JpegCoefficientRenderImage | undefined>
  decode?(request: JpegAccelerationRequest): Promise<AsyncIterable<PixelBlock> | undefined>
  encode?(sink: ImageSink, request: EncodeRequest): Promise<ImageEncoder | undefined>
}

export interface JpegDecodeAcceleration extends JpegAcceleration {
  decode(request: JpegAccelerationRequest): Promise<AsyncIterable<PixelBlock> | undefined>
}

export interface JpegEncodeAcceleration extends JpegAcceleration {
  encode(sink: ImageSink, request: EncodeRequest): Promise<ImageEncoder | undefined>
}

const acceleratedJpegCodecs = new WeakMap<ImageCodec, readonly JpegAcceleration[]>()

const registeredJpegAccelerations = (
  codec: ImageCodec,
): readonly JpegAcceleration[] | undefined => {
  if (codec === jpegCodec) return []
  return acceleratedJpegCodecs.get(codec)
}

const guardPixelEncoder = (encode: NonNullable<ImageCodec['createEncoder']>) => {
  const guarded = async (sink: ImageSink, request: EncodeRequest): Promise<ImageEncoder> => {
    if (
      typeof request.options === 'object' &&
      request.options !== null &&
      'preserveCoefficients' in request.options &&
      request.options.preserveCoefficients === true
    )
      throw unsupportedOperation('JPEG preserveCoefficients requires an encoded JPEG source')
    return encode(sink, request)
  }
  return {
    guarded,
    register(codec: ImageCodec) {
      jpegPixelEncoders.set(codec, (current) => (current === guarded ? encode : current))
    },
  }
}

const encodeJpeg = async (
  sink: ImageSink,
  request: EncodeRequest,
  accelerations: readonly JpegAcceleration[],
): Promise<ImageEncoder> => {
  for (const acceleration of accelerations) {
    if (!acceleration.encode) continue
    const encoder = await acceleration.encode(sink, request)
    if (encoder) return encoder
  }
  const { createBaselineJpegEncoder } = await import('./jpeg-codec-encoder.ts')
  return createBaselineJpegEncoder(sink, request)
}

interface JpegIccChunk {
  readonly sequence: number
  readonly count: number
  readonly data: Uint8Array
}

const jpegPreservedMetadata = async (
  source: ImageSource,
  _limits: ImageLimits,
  options?: Readonly<MetadataPreservationOptions>,
): Promise<PreservedMetadata> => {
  const reader = new SourceReader(source, 2)
  let exif: Uint8Array | undefined
  const iccChunks: JpegIccChunk[] = []
  while (reader.position < source.size) {
    let marker = await reader.readByte()
    while (marker === 0xff) marker = await reader.readByte()
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x00 || standaloneMarkers.has(marker)) continue
    const length = uint16BigEndian(await reader.read(2), 0)
    if (length < 2) throw invalidInput('JPEG segment length is invalid')
    if (marker === 0xe1 && !exif && options?.exif !== false) {
      const segment = await reader.read(length - 2)
      if (isJpegExif(segment)) {
        exif = Uint8Array.from(segment.subarray(6))
        if (options?.icc === false) break
      }
    } else if (marker === 0xe2 && length >= 16 && options?.icc !== false) {
      const segment = await reader.read(length - 2)
      if (String.fromCharCode(...segment.subarray(0, 12)) !== 'ICC_PROFILE\0') continue
      const sequence = segment[12] ?? 0
      const count = segment[13] ?? 0
      if (sequence < 1 || count < 1 || sequence > count || iccChunks.length >= count)
        throw invalidInput('JPEG ICC chunk numbering is invalid')
      iccChunks.push({ sequence, count, data: Uint8Array.from(segment.subarray(14)) })
    } else reader.skip(length - 2)
  }
  let icc: Uint8Array | undefined
  if (iccChunks.length > 0) {
    const count = iccChunks[0]?.count ?? 0
    if (count !== iccChunks.length || iccChunks.some((chunk) => chunk.count !== count))
      throw invalidInput('JPEG ICC profile chunks are incomplete')
    const ordered = new Array<Uint8Array | undefined>(count)
    let size = 0
    for (const chunk of iccChunks) {
      if (ordered[chunk.sequence - 1]) throw invalidInput('JPEG ICC profile repeats a chunk')
      ordered[chunk.sequence - 1] = chunk.data
      size += chunk.data.byteLength
      if (size > 16 * 1024 * 1024) throw invalidInput('JPEG ICC profile exceeds 16 MiB')
    }
    icc = new Uint8Array(size)
    let position = 0
    for (const chunk of ordered) {
      if (!chunk) throw invalidInput('JPEG ICC profile chunks are incomplete')
      icc.set(chunk, position)
      position += chunk.byteLength
    }
  }
  return {
    ...(exif ? { exif } : {}),
    ...(icc ? { icc } : {}),
  }
}

const referenceEncoder = guardPixelEncoder(async (sink, request) => {
  const { createBaselineJpegEncoder } = await import('./jpeg-codec-encoder.ts')
  return createBaselineJpegEncoder(sink, request)
})

export const jpegCodec: ImageCodec = {
  ...jpegRasterInput,
  preservedMetadata: jpegPreservedMetadata,
  async jpegCoefficients(...args) {
    const { jpegCoefficientPlan } = await import('./jpeg-lossless-plan.ts')
    return jpegCoefficientPlan(...args)
  },
  createEncoder: referenceEncoder.guarded,
}
referenceEncoder.register(jpegCodec)
referenceJpegCodecs.set(jpegCodec, { ...jpegCodec })

export { inspectJpegCodestream, type JpegCodestreamInspection } from './jpeg-codestream.ts'

export const accelerateJpegCodec = (
  reference: ImageCodec,
  acceleration: JpegAcceleration,
): ImageCodec => {
  const registered = registeredJpegAccelerations(reference)
  if (!registered) {
    throw new Error('JPEG acceleration requires the PureJsImage reference JPEG codec')
  }
  const accelerations = Object.freeze([...registered, acceleration])
  const encoder = guardPixelEncoder((sink, request) => encodeJpeg(sink, request, accelerations))
  const accelerated: ImageCodec = Object.freeze({
    ...reference,
    createDecoder: (
      source: ImageSource,
      limits: ImageLimits,
      options?: Readonly<DecoderOptions>,
    ): Promise<ImageDecoder> => decodeJpeg(source, limits, options, accelerations),
    createEncoder: encoder.guarded,
  })
  encoder.register(accelerated)
  acceleratedJpegCodecs.set(accelerated, accelerations)
  return accelerated
}
