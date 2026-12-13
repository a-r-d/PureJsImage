import type { EncodeRequest } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../limits.ts'
import { bytesPerPixel, scanlineBlockRows } from './png-common.ts'

const quantizeOptions = (value: unknown) => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalidInput('PNG quantize requires an options object')
  const colors = 'colors' in value ? value.colors : 256
  const dither = 'dither' in value ? value.dither : 0
  const maxWorkingBytes = 'maxWorkingBytes' in value ? value.maxWorkingBytes : 64 * 1024 * 1024
  if (typeof colors !== 'number' || !Number.isInteger(colors) || colors < 2 || colors > 256)
    throw invalidInput('PNG quantize colors must be an integer from 2 to 256')
  if (typeof dither !== 'number' || !(dither >= 0 && dither <= 1))
    throw invalidInput('PNG dither must be between 0 and 1')
  if (
    typeof maxWorkingBytes !== 'number' ||
    !Number.isSafeInteger(maxWorkingBytes) ||
    maxWorkingBytes < 1
  )
    throw invalidInput('Invalid PNG quantizer maxWorkingBytes')
  return { colors, dither, maxWorkingBytes }
}

export type QuantizeOptions = ReturnType<typeof quantizeOptions>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

interface PngEncoderOptions {
  readonly optimize: boolean
  readonly quantize: QuantizeOptions | undefined
  readonly level: number
  readonly palette: boolean
}

export const encoderOptions = (options: unknown): PngEncoderOptions => {
  if (!isRecord(options)) throw invalidInput('PNG encoder options must be an object')
  const level = options.compressionLevel ?? 6
  if (!Number.isInteger(level) || typeof level !== 'number' || level < 0 || level > 9) {
    throw invalidInput('PNG compressionLevel must be an integer from 0 to 9')
  }
  const palette = options.palette ?? true
  if (typeof palette !== 'boolean') throw invalidInput('PNG palette must be a boolean')
  const { optimize = false, quantize } = options
  if (typeof optimize !== 'boolean') throw invalidInput('PNG optimize must be a boolean')
  if (quantize !== undefined && (optimize || !palette))
    throw invalidInput('PNG quantize conflicts with optimize or palette: false')
  return {
    level,
    palette,
    optimize,
    quantize: quantize === undefined ? undefined : quantizeOptions(quantize),
  }
}

// Validate the complete allocation before opening any destination in a variant set.
export const quantizeLayout = (
  request: Pick<EncodeRequest, 'width' | 'height' | 'pixelFormat' | 'limits'>,
  options: QuantizeOptions,
  frames: number,
  animated: boolean,
) => {
  const { width, height, pixelFormat } = request
  if (pixelFormat !== 'gray8' && pixelFormat !== 'rgb8' && pixelFormat !== 'rgba8')
    throw unsupportedOperation('PNG quantization requires 8-bit input')
  const channels = bytesPerPixel(pixelFormat),
    stride = width * channels
  const limits = request.limits ?? defaultImageLimits
  validateImageDimensions(width, height, frames, limits, channels)
  const bytes = stride * height * frames
  // Reserve the full histogram, palette tables and scratch even for exact images.
  const required =
    bytes +
    frames * 8 +
    4 * 1024 * 1024 +
    width * Math.min(height, scanlineBlockRows) +
    (animated ? width * height : 0) +
    (options.dither ? (width + 2) * 32 : 0)
  if (
    !Number.isSafeInteger(required) ||
    required > options.maxWorkingBytes ||
    bytes > limits.maxDecodedBytes ||
    bytes > 0xffffffff
  )
    throw limitExceeded(
      `PNG quantization requires ${required} working bytes including ${bytes} decoded bytes`,
    )
  return { channels, stride, bytes, required }
}
