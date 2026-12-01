import type {
  DecodeRequest,
  DecoderOptions,
  EncodeRequest,
  ImageCodec,
  ImageDecoder,
  ImageEncoder,
  ImageMetadata,
  PreservedMetadata,
} from '../codec.ts'
import { invalidInput, truncatedInput, unsupportedOperation } from '../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import type { PixelBlock } from '../pixel.ts'
import type { ImageSink } from '../sink.ts'
import { type ImageSource, readExactly } from '../source.ts'
import type { RgbIccTransform } from './icc.ts'
import type { WebpAcceleration, WebpAccelerationRequest, WebpKernel } from './webp-acceleration.ts'

export type {
  WebpAcceleration,
  WebpAccelerationRequest,
  WebpKernel,
} from './webp-acceleration.ts'

export interface WebpChunk {
  readonly type: string
  readonly offset: number
  readonly length: number
}

export interface ParsedWebp {
  readonly width: number
  readonly height: number
  readonly hasAlpha: boolean
  readonly animated: boolean
  readonly frames: number
  /** ANIM repeat count; 0 repeats forever. */
  readonly loop: number
  readonly frameChunks: readonly WebpChunk[]
  readonly image: WebpChunk | undefined
  readonly alpha: WebpChunk | undefined
  readonly icc: WebpChunk | undefined
  readonly exif: WebpChunk | undefined
  readonly colorTransform: RgbIccTransform | undefined
}

const byte = (data: Uint8Array, offset: number): number => data[offset] ?? 0
const ascii = (data: Uint8Array, offset: number): string =>
  String.fromCharCode(
    byte(data, offset),
    byte(data, offset + 1),
    byte(data, offset + 2),
    byte(data, offset + 3),
  )

const uint24 = (data: Uint8Array, offset: number): number =>
  byte(data, offset) + byte(data, offset + 1) * 256 + byte(data, offset + 2) * 65_536

const uint32 = (data: Uint8Array, offset: number): number =>
  (uint24(data, offset) + byte(data, offset + 3) * 16_777_216) >>> 0

const isWebp = (header: Uint8Array): boolean =>
  header.byteLength >= 12 && ascii(header, 0) === 'RIFF' && ascii(header, 8) === 'WEBP'

const losslessDimensions = (
  data: Uint8Array,
  chunk: WebpChunk,
): { width: number; height: number; hasAlpha: boolean } => {
  if (chunk.length < 5) throw truncatedInput('WebP lossless header is truncated')
  if (byte(data, chunk.offset) !== 0x2f) throw invalidInput('WebP lossless signature is invalid')
  const bits = uint32(data, chunk.offset + 1)
  if (bits >>> 29 !== 0) throw invalidInput('WebP lossless version is unsupported')
  return {
    width: (bits & 0x3fff) + 1,
    height: ((bits >>> 14) & 0x3fff) + 1,
    hasAlpha: ((bits >>> 28) & 1) === 1,
  }
}

const lossyDimensions = (data: Uint8Array, chunk: WebpChunk): { width: number; height: number } => {
  if (chunk.length < 10) throw truncatedInput('WebP VP8 frame header is truncated')
  if (
    byte(data, chunk.offset + 3) !== 0x9d ||
    byte(data, chunk.offset + 4) !== 0x01 ||
    byte(data, chunk.offset + 5) !== 0x2a
  ) {
    throw invalidInput('WebP VP8 key-frame signature is invalid')
  }
  return {
    width: (byte(data, chunk.offset + 6) + byte(data, chunk.offset + 7) * 256) & 0x3fff,
    height: (byte(data, chunk.offset + 8) + byte(data, chunk.offset + 9) * 256) & 0x3fff,
  }
}

export const parseWebp = async (data: Uint8Array): Promise<ParsedWebp> => {
  if (!isWebp(data)) throw invalidInput('WebP RIFF header is invalid')
  const riffLength = uint32(data, 4)
  const end = riffLength + 8
  if (riffLength < 4 || (riffLength & 1) !== 0) throw invalidInput('WebP RIFF size is invalid')
  if (end > data.byteLength) throw truncatedInput('WebP RIFF payload is truncated')

  let canvasWidth: number | undefined
  let canvasHeight: number | undefined
  let extended = false
  let extendedAlpha = false
  let extendedIcc = false
  let extendedExif = false
  let animated = false
  let frames = 0
  let loop = 0
  const frameChunks: WebpChunk[] = []
  let image: WebpChunk | undefined
  let alpha: WebpChunk | undefined
  let icc: WebpChunk | undefined
  let exif: WebpChunk | undefined
  let imageDataStarted = false
  let offset = 12
  while (offset < end) {
    if (offset + 8 > end) throw truncatedInput('WebP chunk header is truncated')
    const type = ascii(data, offset)
    const length = uint32(data, offset + 4)
    const payload = offset + 8
    const next = payload + length + (length & 1)
    if (next > end) throw truncatedInput(`WebP ${type} chunk is truncated`)
    if ((length & 1) !== 0 && byte(data, payload + length) !== 0) {
      throw invalidInput(`WebP ${type} chunk padding is invalid`)
    }
    const chunk = { type, offset: payload, length }
    if (type === 'VP8X') {
      if (extended || offset !== 12)
        throw invalidInput('WebP extended header is duplicated or late')
      if (length !== 10) throw invalidInput('WebP extended header size is invalid')
      const flags = byte(data, payload)
      if (
        (flags & 0xc1) !== 0 ||
        byte(data, payload + 1) !== 0 ||
        byte(data, payload + 2) !== 0 ||
        byte(data, payload + 3) !== 0
      ) {
        throw invalidInput('WebP extended header reserved bits are set')
      }
      extended = true
      extendedIcc = (flags & 0x20) !== 0
      extendedAlpha = (flags & 0x10) !== 0
      extendedExif = (flags & 0x08) !== 0
      animated = (flags & 0x02) !== 0
      canvasWidth = uint24(data, payload + 4) + 1
      canvasHeight = uint24(data, payload + 7) + 1
    } else if (type === 'ICCP') {
      if (!extended || imageDataStarted)
        throw invalidInput('WebP ICCP chunk is missing VP8X or appears late')
      if (icc) throw invalidInput('WebP contains multiple ICCP chunks')
      icc = chunk
    } else if (type === 'EXIF') {
      if (!extended) throw invalidInput('WebP EXIF chunk is missing VP8X')
      if (exif) throw invalidInput('WebP contains multiple EXIF chunks')
      exif = chunk
    } else if (type === 'ANIM') {
      imageDataStarted = true
      if (length < 6) throw truncatedInput('WebP ANIM chunk is truncated')
      loop = byte(data, payload + 4) | (byte(data, payload + 5) << 8)
    } else if (type === 'ANMF') {
      imageDataStarted = true
      frames += 1
      frameChunks.push(chunk)
    } else if (type === 'ALPH') {
      imageDataStarted = true
      if (alpha || image) throw invalidInput('WebP alpha chunk is duplicated or late')
      alpha = chunk
    } else if (type === 'VP8 ' || type === 'VP8L') {
      imageDataStarted = true
      if (image) throw invalidInput('WebP contains multiple image bitstreams')
      image = chunk
    }
    offset = next
  }
  if (!image && (canvasWidth === undefined || canvasHeight === undefined))
    throw invalidInput('WebP image bitstream is missing')

  const dimensions = image
    ? image.type === 'VP8L'
      ? losslessDimensions(data, image)
      : lossyDimensions(data, image)
    : undefined
  const width = canvasWidth ?? dimensions?.width
  const height = canvasHeight ?? dimensions?.height
  if (width === undefined || height === undefined) throw invalidInput('WebP dimensions are missing')
  if (width < 1 || height < 1) throw invalidInput('WebP dimensions are invalid')
  if (width * height > 0xffff_ffff) throw invalidInput('WebP canvas area is invalid')
  if (dimensions && (dimensions.width !== width || dimensions.height !== height)) {
    throw invalidInput('WebP canvas and image bitstream dimensions do not match')
  }
  if (alpha && (!extended || !extendedAlpha || image?.type !== 'VP8 ')) {
    throw invalidInput('WebP alpha chunk is inconsistent with the extended header')
  }
  if (extendedAlpha && image?.type === 'VP8 ' && !alpha) {
    throw invalidInput('WebP extended alpha chunk is missing')
  }
  if (extendedIcc !== (icc !== undefined)) {
    throw invalidInput('WebP ICCP chunk is inconsistent with the extended header')
  }
  if (extendedExif !== (exif !== undefined)) {
    throw invalidInput('WebP EXIF chunk is inconsistent with the extended header')
  }
  return {
    width,
    height,
    hasAlpha:
      extendedAlpha ||
      (image?.type === 'VP8L' && losslessDimensions(data, image).hasAlpha === true),
    animated,
    frames: animated ? Math.max(1, frames) : 1,
    loop,
    frameChunks,
    image,
    alpha,
    icc,
    exif,
    colorTransform: icc
      ? (await import('./webp-icc.ts')).parseRgbIccTransform(
          data.subarray(icc.offset, icc.offset + icc.length),
        )
      : undefined,
  }
}

type AlphaRow = Uint8Array | Uint32Array

interface AlphaRows {
  rows(): Iterable<AlphaRow>
}

const nextAlphaRow = (rows: Iterator<AlphaRow>, width: number): AlphaRow => {
  const row = rows.next()
  if (row.done || row.value.length !== width) throw truncatedInput('WebP alpha rows are truncated')
  return row.value
}

const decodeAlpha = async (
  data: Uint8Array,
  chunk: WebpChunk,
  width: number,
  height: number,
  kernel?: WebpKernel,
): Promise<AlphaRows> => {
  if (chunk.length < 1) throw truncatedInput('WebP alpha chunk is truncated')
  const flags = byte(data, chunk.offset)
  if ((flags & 0xc0) !== 0) throw invalidInput('WebP alpha reserved bits are set')
  const compression = flags & 3
  const filter = (flags >>> 2) & 3
  if (compression > 1)
    throw unsupportedOperation(`WebP alpha compression method ${compression} is unsupported`)
  const pixelCount = width * height
  if (compression === 0 && chunk.length - 1 < pixelCount) {
    throw truncatedInput('WebP raw alpha payload is truncated')
  }
  const compressed =
    compression === 1
      ? (await import('./webp-lossless.ts')).decodeLosslessWebpAlpha(
          data,
          chunk.offset + 1,
          chunk.length - 1,
          width,
          height,
          kernel,
        )
      : undefined
  return {
    *rows(): IterableIterator<AlphaRow> {
      if (filter === 0 && compressed) {
        for (const block of compressed.rows()) yield block.pixels
        return
      }
      const sourceRows = compressed?.rows()[Symbol.iterator]()
      let previous: Uint8Array | undefined
      for (let y = 0; y < height; y += 1) {
        const source =
          compression === 0
            ? data.subarray(chunk.offset + 1 + y * width, chunk.offset + 1 + (y + 1) * width)
            : sourceRows?.next().value?.pixels
        if (!source || source.length !== width)
          throw truncatedInput('WebP alpha rows are truncated')
        const alpha = new Uint8Array(width)
        for (let x = 0; x < width; x += 1) {
          const left = x > 0 ? (alpha[x - 1] ?? 0) : 0
          const above = previous?.[x] ?? 0
          const upperLeft = x > 0 ? (previous?.[x - 1] ?? 0) : 0
          const predictor =
            filter === 0
              ? 0
              : filter === 1
                ? x > 0
                  ? left
                  : above
                : filter === 2
                  ? y > 0
                    ? above
                    : left
                  : x === 0
                    ? above
                    : y === 0
                      ? left
                      : Math.max(0, Math.min(255, left + above - upperLeft))
          const residual = compression === 0 ? (source[x] ?? 0) : ((source[x] ?? 0) >>> 8) & 255
          alpha[x] = (residual + predictor) & 255
        }
        yield alpha
        previous = alpha
      }
    },
  }
}

const decodeRegion = (
  width: number,
  height: number,
  request: DecodeRequest,
): Required<Pick<DecodeRequest, 'x' | 'y' | 'width' | 'height'>> => {
  const x = request.x ?? 0
  const y = request.y ?? 0
  const outputWidth = request.width ?? width - x
  const outputHeight = request.height ?? height - y
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(outputWidth) ||
    !Number.isSafeInteger(outputHeight) ||
    x < 0 ||
    y < 0 ||
    outputWidth < 1 ||
    outputHeight < 1 ||
    x + outputWidth > width ||
    y + outputHeight > height
  ) {
    throw invalidInput('WebP decode region is invalid')
  }
  return { x, y, width: outputWidth, height: outputHeight }
}

interface WebpPixelRows {
  readonly y: number
  readonly height: number
  // VP8 produces RGBA bytes. VP8L produces packed ARGB words.
  readonly pixels: Uint32Array | Uint8Array
  readonly release?: () => void
}

interface WebpPixelSource {
  readonly width: number
  readonly height: number
  rows(): Iterable<WebpPixelRows>
}

const unpackArgbRow = (
  pixels: Uint32Array,
  start: number,
  data: Uint8Array,
  target: number,
  width: number,
): void => {
  const end = start + width
  for (let index = start; index < end; index += 1) {
    const color = pixels[index] ?? 0
    data[target++] = color >>> 16
    data[target++] = color >>> 8
    data[target++] = color
    data[target++] = color >>> 24
  }
}

class WebpPixelDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat = 'rgba8' as const
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: false,
    scaledDecode: false,
    progressive: false,
  })
  readonly #source: WebpPixelSource
  readonly #alpha: AlphaRows | undefined

  constructor(source: WebpPixelSource, alpha?: AlphaRows) {
    this.width = source.width
    this.height = source.height
    this.#source = source
    this.#alpha = alpha
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const region = decodeRegion(this.width, this.height, request)
    const alphaRows = this.#alpha?.rows()[Symbol.iterator]()
    for (const block of this.#source.rows()) {
      const sourceStart = Math.max(block.y, region.y)
      const sourceEnd = Math.min(block.y + block.height, region.y + region.height)
      if (sourceStart >= sourceEnd) {
        if (alphaRows) {
          for (let row = 0; row < block.height; row += 1) nextAlphaRow(alphaRows, this.width)
        }
        block.release?.()
        continue
      }
      const blockHeight = sourceEnd - sourceStart
      const stride = region.width * 4
      const pixels = block.pixels
      let data: Uint8Array
      if (pixels instanceof Uint8Array) {
        const firstRow = sourceStart - block.y
        if (region.width === this.width) {
          data = pixels.subarray(firstRow * stride, (firstRow + blockHeight) * stride)
        } else {
          data = new Uint8Array(stride * blockHeight)
          for (let row = 0; row < blockHeight; row += 1) {
            const start = ((firstRow + row) * this.width + region.x) * 4
            data.set(pixels.subarray(start, start + stride), row * stride)
          }
        }
      } else {
        data = new Uint8Array(stride * blockHeight)
        for (let row = 0; row < blockHeight; row += 1) {
          const sourceIndex = (sourceStart + row - block.y) * this.width + region.x
          unpackArgbRow(pixels, sourceIndex, data, row * stride, region.width)
        }
      }
      if (alphaRows) {
        // VP8L recycles its row storage. Copy each green byte directly into the
        // corresponding output alpha before requesting the next row.
        for (let row = 0; row < block.height; row += 1) {
          const alpha = nextAlphaRow(alphaRows, this.width)
          const y = block.y + row
          if (y < sourceStart || y >= sourceEnd) continue
          let target = (y - sourceStart) * stride + 3
          const end = region.x + region.width
          if (alpha instanceof Uint32Array) {
            for (let x = region.x; x < end; x += 1, target += 4)
              data[target] = (alpha[x] ?? 0) >>> 8
          } else {
            for (let x = region.x; x < end; x += 1, target += 4) data[target] = alpha[x] ?? 0
          }
        }
      }
      yield {
        x: 0,
        y: sourceStart - region.y,
        width: region.width,
        height: blockHeight,
        stride,
        format: 'rgba8',
        data,
        ...(block.release ? { release: block.release } : {}),
      }
    }
  }
}

/**
 * Decodes one VP8 or VP8L bitstream, with its optional ALPH chunk, as RGBA8 blocks. Animated
 * frames use this for each frame's bitstream.
 */
export const createWebpBitstreamDecoder = async (
  data: Uint8Array,
  image: WebpChunk,
  alphaChunk: WebpChunk | undefined,
  limits: ImageLimits,
  accelerations?: readonly WebpAcceleration[],
): Promise<ImageDecoder> => {
  let kernel: WebpKernel | undefined
  if (accelerations?.length) {
    const dimensions =
      image.type === 'VP8L' ? losslessDimensions(data, image) : lossyDimensions(data, image)
    validateImageDimensions(dimensions.width, dimensions.height, 1, limits)
    kernel = await prepareWebpKernel(accelerations, {
      operation: 'decode',
      width: dimensions.width,
      height: dimensions.height,
    })
  }
  let decoded: WebpPixelSource
  if (image.type === 'VP8L') {
    const { decodeLosslessWebp } = await import('./webp-lossless.ts')
    decoded = decodeLosslessWebp(
      data,
      image.offset,
      image.length,
      (width, height) => validateImageDimensions(width, height, 1, limits),
      kernel,
    )
  } else {
    const { decodeVp8 } = await import('./vp8.ts')
    decoded = decodeVp8(
      data,
      image.offset,
      image.length,
      (width, height) => validateImageDimensions(width, height, 1, limits),
      kernel,
    )
  }
  const alpha =
    image.type === 'VP8 ' && alphaChunk
      ? await decodeAlpha(data, alphaChunk, decoded.width, decoded.height, kernel)
      : undefined
  return new WebpPixelDecoder(decoded, alpha)
}

const input = async (source: ImageSource): Promise<Uint8Array> =>
  readExactly(source, 0, source.size)

export const createWebpEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
  accelerations: readonly WebpAcceleration[] = [],
): Promise<ImageEncoder> => {
  const lossless =
    typeof request.options === 'object' &&
    request.options !== null &&
    'lossless' in request.options &&
    request.options.lossless === true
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
  )
}

const prepareWebpKernel = async (
  accelerations: readonly WebpAcceleration[],
  request: WebpAccelerationRequest,
): Promise<WebpKernel | undefined> => {
  for (const acceleration of accelerations) {
    try {
      const kernel = await acceleration.prepare(request)
      if (kernel) return kernel
    } catch {}
  }
  return undefined
}

const decodeWebp = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> = {},
  accelerations: readonly WebpAcceleration[] = [],
): Promise<ImageDecoder> => {
  const data = await input(source)
  const parsed = await parseWebp(data)
  validateImageDimensions(parsed.width, parsed.height, parsed.frames, limits)
  if (parsed.animated) {
    if (options.frame === undefined && parsed.frames > 1) {
      throw unsupportedOperation(
        `Animated WebP has ${parsed.frames} frames; pass { animated: true } to open() for every frame or { frame: 0 } for one`,
      )
    }
    const { decodeWebpAnimationFrame } = await import('./webp-animation.ts')
    return decodeWebpAnimationFrame(data, parsed, options.frame ?? 0, limits, accelerations)
  }
  if (!parsed.image) throw invalidInput('WebP image bitstream is missing')
  if (parsed.image.type === 'VP8 ' && parsed.hasAlpha && !parsed.alpha) {
    throw invalidInput('WebP extended alpha chunk is missing')
  }
  const decoder = await createWebpBitstreamDecoder(
    data,
    parsed.image,
    parsed.image.type === 'VP8 ' && parsed.hasAlpha ? parsed.alpha : undefined,
    limits,
    accelerations,
  )
  if (decoder.width !== parsed.width || decoder.height !== parsed.height) {
    throw invalidInput('WebP canvas and image bitstream dimensions do not match')
  }
  if (parsed.colorTransform && options.preserveIcc !== true) {
    const { ColorManagedDecoder } = await import('./webp-icc.ts')
    return new ColorManagedDecoder(decoder, parsed.colorTransform)
  }
  return decoder
}

export const webpCodec: ImageCodec = {
  format: 'webp',
  mimeTypes: ['image/webp'],
  minimumBytes: 12,
  detect: isWebp,
  selection: { frames: true, resolutionLevels: false },
  async metadata(source: ImageSource, limits: ImageLimits): Promise<ImageMetadata> {
    const parsed = await parseWebp(await input(source))
    validateImageDimensions(parsed.width, parsed.height, parsed.frames, limits)
    return {
      width: parsed.width,
      height: parsed.height,
      format: 'webp',
      mimeType: 'image/webp',
      hasAlpha: parsed.hasAlpha,
      colorSpace: 'srgb',
      bitDepth: 8,
      frames: parsed.frames,
    }
  },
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
  createDecoder: decodeWebp,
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
