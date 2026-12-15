import type { Request, RequestHandler } from 'express'
import {
  type CropOptions,
  createImageLibrary,
  type Image,
  ImageError,
  type ImageLimits,
  type ImageSource,
  MemorySource,
  type ResizeOptions,
} from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'
import { encodeToSize } from 'purejsimage/encode-to-size'
import { streamSource } from 'purejsimage/streams'

const codecs = [jpegCodec, pngCodec, webpCodec]
const images = createImageLibrary(codecs)
const mpf = Buffer.from('MPF\0')
const defaultResize: ResizeOptions = {
  width: 1600,
  height: 1600,
  fit: 'inside',
  withoutEnlargement: true,
}

export interface UploadOptions {
  readonly input?: 'auto' | 'file' | 'body'
  readonly maxInputBytes?: number
  readonly maxPixels?: number
  readonly maxWidth?: number
  readonly maxHeight?: number
  readonly maxDecodedBytes?: number
}

export interface ValidateImageOptions extends UploadOptions {
  readonly mode?: 'header' | 'pixels'
}

export interface ProcessImageOptions extends UploadOptions {
  /** Apply JPEG EXIF orientation before cropping. Defaults to true. */
  readonly autoOrient?: boolean
  readonly crop?: CropOptions
  /** Fit inside 1600 × 1600 without enlargement. Set false to skip resizing. */
  readonly resize?: ResizeOptions | false
  /** Defaults to WebP at quality 80 with no output byte limit. */
  readonly output?:
    | { readonly format: 'png' }
    | {
        readonly format?: 'jpeg' | 'webp'
        readonly quality?: number
        readonly maxBytes?: number
        readonly minQuality?: number
      }
}

interface ImageInfo {
  readonly format: string
  readonly mimeType: string
  readonly width: number
  readonly height: number
  readonly bytes: number
}

export interface ValidatedImage extends ImageInfo {
  readonly mode: 'header' | 'pixels'
  readonly source: ImageSource
}

export interface ProcessedImage extends ImageInfo {
  readonly data: Buffer
  readonly quality?: number
}

export class ImageUploadError extends Error {
  readonly status: 400 | 413 | 415 | 422

  constructor(status: ImageUploadError['status'], message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ImageUploadError'
    this.status = status
  }
}

// An optional validation step can consume the request before a transform.
const rawUploads = new WeakMap<Request, ImageSource>()

async function rawSource(request: Request, maxInputBytes: number): Promise<ImageSource> {
  const previous = rawUploads.get(request)
  if (previous) return previous
  const length = request.get('content-length')
  if (length !== undefined && Number(length) > maxInputBytes)
    throw new ImageUploadError(413, 'Upload exceeds maxInputBytes')
  if (request.readableEnded || request.readableEncoding)
    throw new ImageUploadError(400, 'Expected an unread binary request body')

  // Cancelling the paged reader must leave the socket open to send a 413.
  const chunks = request.iterator({ destroyOnReturn: false })
  try {
    const source = await streamSource(
      {
        getReader: () => ({
          read: () => chunks.next(),
          async cancel() {
            await chunks.return?.()
          },
          releaseLock() {},
        }),
      },
      { maxInputBytes },
    )
    if (!request.complete || (length !== undefined && Number(length) !== source.size))
      throw new ImageUploadError(400, 'Incomplete upload')
    rawUploads.set(request, source)
    return source
  } catch (cause) {
    if (cause instanceof ImageError || cause instanceof ImageUploadError) throw cause
    throw new ImageUploadError(400, 'Upload interrupted', { cause })
  }
}

async function upload(request: Request, input: UploadOptions['input'], maxInputBytes: number) {
  const file: unknown = 'file' in request ? request.file : undefined
  if (input === 'file' || (input !== 'body' && file !== undefined)) {
    if (!file || typeof file !== 'object' || !('buffer' in file) || !Buffer.isBuffer(file.buffer))
      throw new ImageUploadError(400, 'Expected a single in-memory file')
    return {
      source: new MemorySource(file.buffer),
      type: 'mimetype' in file && typeof file.mimetype === 'string' ? file.mimetype : undefined,
    }
  }

  const type = request.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (type?.startsWith('multipart/'))
    throw new ImageUploadError(400, 'Use Multer single-file memory storage before this handler')
  if (
    type &&
    type !== 'application/octet-stream' &&
    !codecs.some((c) => c.mimeTypes.includes(type))
  )
    throw new ImageUploadError(415, 'Expected JPEG, PNG or WebP')
  const body: unknown = request.body
  if (body instanceof Uint8Array) return { source: new MemorySource(body), type }
  if (body !== undefined) throw new ImageUploadError(400, 'Expected a binary body')
  return { source: await rawSource(request, maxInputBytes), type }
}

async function inspect(request: Request, input: UploadOptions['input'], limits: ImageLimits) {
  const { source, type } = await upload(request, input, limits.maxInputBytes)
  if (!source.size) throw new ImageUploadError(400, 'Empty upload')
  if (source.size > limits.maxInputBytes)
    throw new ImageUploadError(413, 'Upload exceeds maxInputBytes')
  const header = await source.read(0, 32)
  const codec = codecs.find((c) => header.length >= c.minimumBytes && c.detect(header))
  if (!codec || (type && type !== 'application/octet-stream' && !codec.mimeTypes.includes(type)))
    throw new ImageUploadError(415, 'Unsupported or mismatched image type')

  const metadata = await codec.metadata(source, limits, { tolerantDecoding: false })
  if ((metadata.frames ?? 1) > limits.maxFrames)
    throw new ImageUploadError(413, 'Expected one image frame')
  if (codec === jpegCodec) {
    // MPF counts can be missing or outside the range reported by metadata().
    const { inspectHdrJpegHeader } = await import('purejsimage/hdr')
    const { applicationSegments } = await inspectHdrJpegHeader(source)
    for (const { marker, payload } of applicationSegments) {
      if (marker === 0xe2 && mpf.equals(payload.subarray(0, mpf.length)))
        throw new ImageUploadError(415, 'Multi-picture JPEG files are unsupported')
    }
  }
  return { source, codec, metadata }
}

async function validate(
  { source, codec, metadata }: Awaited<ReturnType<typeof inspect>>,
  limits: ImageLimits,
  mode: ValidatedImage['mode'],
): Promise<ValidatedImage> {
  const { width, height, format, mimeType } = metadata
  if (mode === 'pixels') {
    if (!codec.createDecoder) throw new ImageUploadError(415, 'No decoder available')
    const decoder = await codec.createDecoder(source, limits, { tolerantDecoding: false })
    let y = 0
    for await (const block of decoder.decode()) {
      try {
        if (block.y !== y || block.width !== width)
          throw new ImageUploadError(422, 'Invalid image rows')
        y += block.height
      } finally {
        block.release?.()
      }
    }
    if (y !== height) throw new ImageUploadError(422, 'Incomplete image')
  }
  return { format, mimeType, width, height, bytes: source.size, mode, source }
}

async function transform(image: Image, options: ProcessImageOptions): Promise<ProcessedImage> {
  const { resize = defaultResize, output = {} } = options
  if (options.autoOrient !== false) image = image.autoOrient()
  if (options.crop) image = image.crop(options.crop)
  if (resize) image = image.resize(resize)
  const { format = 'webp' } = output
  const mimeType = `image/${format}`
  let quality: number | undefined
  if (output.format === 'png') image = image.png()
  else {
    quality = output.quality ?? 80
    image = format === 'jpeg' ? image.jpeg({ quality }) : image.webp({ quality })
  }

  if (output.format !== 'png' && output.maxBytes !== undefined) {
    const { data, bytes, width, height, quality } = await encodeToSize(image, {
      maxBytes: output.maxBytes,
      minQuality: output.minQuality ?? 1,
    })
    return {
      format,
      mimeType,
      width,
      height,
      quality,
      bytes,
      data: Buffer.from(data.buffer, data.byteOffset, data.length),
    }
  }
  const { data, info } = await image.toBuffer({ resolveWithObject: true })
  return {
    format,
    mimeType,
    width: info.width,
    height: info.height,
    bytes: data.length,
    data: Buffer.from(data.buffer, data.byteOffset, data.length),
    ...(quality !== undefined && { quality }),
  }
}

type Operation =
  | { kind: 'validate'; options: ValidateImageOptions }
  | { kind: 'process' | 'endpoint'; options: ProcessImageOptions }

function middleware(operation: Operation): RequestHandler {
  const { options } = operation
  const limits = {
    maxInputBytes: options.maxInputBytes ?? 10_000_000,
    maxPixels: options.maxPixels ?? 20_000_000,
    maxWidth: options.maxWidth ?? 16_384,
    maxHeight: options.maxHeight ?? 16_384,
    maxDecodedBytes: options.maxDecodedBytes ?? 128_000_000,
    maxFrames: 1,
  }
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`Invalid ${key}`)
  }
  if (options.input !== undefined && !['auto', 'body', 'file'].includes(options.input))
    throw new TypeError('Invalid input')
  if (operation.kind === 'validate') {
    const { mode = 'pixels' } = operation.options
    if (mode !== 'header' && mode !== 'pixels') throw new TypeError('Invalid validation mode')
  } else {
    const { autoOrient = true, crop, resize, output = {} } = operation.options
    if (typeof autoOrient !== 'boolean') throw new TypeError('Invalid autoOrient')
    // The public pipeline validates options immediately, without decoding pixels.
    const probe = images.create({ width: 1, height: 1, background: 'transparent' })
    if (crop !== undefined) probe.crop(crop)
    if (resize !== undefined && resize !== false) probe.resize(resize)
    if (
      !output ||
      typeof output !== 'object' ||
      Array.isArray(output) ||
      (output.format !== undefined && !['jpeg', 'webp', 'png'].includes(output.format))
    )
      throw new TypeError('Invalid output')
    if (
      output.format === 'png' &&
      ('maxBytes' in output || 'quality' in output || 'minQuality' in output)
    )
      throw new TypeError('PNG has no quality or byte target')
    if (output.format !== 'png') {
      const { quality = 80, minQuality = 1, maxBytes } = output
      if (!Number.isInteger(quality) || quality < 1 || quality > 100)
        throw new TypeError('Invalid quality')
      if (!Number.isInteger(minQuality) || minQuality < 1 || minQuality > quality)
        throw new TypeError('Invalid minQuality')
      if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1))
        throw new TypeError('Invalid maxBytes')
    }
  }

  return async (request, response, next) => {
    try {
      const upload = await inspect(request, options.input, limits)
      if (operation.kind === 'validate') {
        response.locals.image = await validate(upload, limits, operation.options.mode ?? 'pixels')
      } else {
        const image = await images.open(upload.source, { limits, tolerantDecoding: false })
        const result = await transform(image, operation.options)
        if (operation.kind === 'endpoint') {
          response.set('Cache-Control', 'no-store').type(result.mimeType).send(result.data)
          return
        }
        response.locals.image = result
      }
    } catch (cause) {
      if (!request.complete && !response.headersSent) response.set('Connection', 'close')
      if (!(cause instanceof ImageError)) return next(cause)
      return next(
        cause.code === 'LIMIT_EXCEEDED'
          ? new ImageUploadError(413, 'Image exceeds a configured limit', { cause })
          : new ImageUploadError(422, 'Cannot decode or transform this image', { cause }),
      )
    }
    next()
  }
}

export function validateImage(options: ValidateImageOptions = {}): RequestHandler {
  return middleware({ kind: 'validate', options })
}

export function processImage(options: ProcessImageOptions = {}): RequestHandler {
  return middleware({ kind: 'process', options })
}

export function imageEndpoint(options: ProcessImageOptions = {}): RequestHandler {
  return middleware({ kind: 'endpoint', options })
}
