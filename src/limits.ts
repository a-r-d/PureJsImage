import { invalidInput, limitExceeded } from './errors.ts'

export interface ImageLimits {
  maxWidth: number
  maxHeight: number
  maxPixels: number
  maxInputBytes: number
  maxFrames: number
  /** Optional limit on total canvas pixels when decoding a whole animation. */
  maxAnimationPixels?: number
  /** WebP lossless and compressed alpha Huffman tables per frame. Defaults to 8 MiB. */
  maxWebpHuffmanBytes?: number
  maxDecodedBytes: number
}

export type ImageLimitOptions = Partial<ImageLimits>

const defaults = Object.freeze({
  maxWidth: 100_000,
  maxHeight: 100_000,
  maxPixels: 268_435_456,
  maxInputBytes: 134_217_728,
  maxFrames: 1_000,
  maxWebpHuffmanBytes: 8 * 1024 * 1024,
  maxDecodedBytes: 1_073_741_824,
})
export const defaultImageLimits: Readonly<ImageLimits> = defaults

const positiveInteger = (name: keyof ImageLimits, value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${name} must be a positive safe integer`)
  }
  return value
}

// A direct codec call can omit newer limits even when it supplies ImageLimits.
export const resolveImageLimit = (
  options: ImageLimitOptions,
  name: keyof typeof defaults,
): number => positiveInteger(name, options[name] ?? defaults[name])

export const resolveLimits = (options?: ImageLimitOptions): Readonly<ImageLimits> => {
  if (options === undefined) return defaults
  const limits: ImageLimits = { ...defaults }
  for (const name of [
    'maxWidth',
    'maxHeight',
    'maxPixels',
    'maxInputBytes',
    'maxFrames',
    'maxWebpHuffmanBytes',
    'maxDecodedBytes',
  ] as const) {
    limits[name] = resolveImageLimit(options, name)
  }
  const { maxAnimationPixels } = options
  if (maxAnimationPixels !== undefined)
    limits.maxAnimationPixels = positiveInteger('maxAnimationPixels', maxAnimationPixels)
  return Object.freeze(limits)
}

// Called on known frame counts before allocating a compositor. Small frame rectangles
// still produce a full canvas. Playback loops do not add work to the transcode.
export const validateAnimationPixels = (
  width: number,
  height: number,
  frames: number,
  { maxAnimationPixels }: ImageLimits,
): void => {
  if (maxAnimationPixels === undefined) return
  const pixels = BigInt(width) * BigInt(height) * BigInt(frames)
  if (pixels > BigInt(maxAnimationPixels))
    throw limitExceeded(
      `Animation has ${pixels} pixels; maxAnimationPixels is ${maxAnimationPixels}`,
    )
}

export const validateInputSize = (size: number, limits: ImageLimits): void => {
  if (!Number.isSafeInteger(size) || size < 0) throw invalidInput('Input size is invalid')
  if (size > limits.maxInputBytes) {
    throw limitExceeded(`Input is ${size} bytes; maxInputBytes is ${limits.maxInputBytes}`)
  }
}

export const validateImageDimensions = (
  width: number,
  height: number,
  frames: number,
  limits: ImageLimits,
  decodedBytesPerPixel = 4,
): void => {
  if (!Number.isSafeInteger(decodedBytesPerPixel) || decodedBytesPerPixel < 1) {
    throw invalidInput('Decoded bytes per pixel must be a positive safe integer')
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw invalidInput(`Invalid image dimensions: ${width}x${height}`)
  }
  if (width > limits.maxWidth) {
    throw limitExceeded(`Image width ${width} exceeds maxWidth ${limits.maxWidth}`)
  }
  if (height > limits.maxHeight) {
    throw limitExceeded(`Image height ${height} exceeds maxHeight ${limits.maxHeight}`)
  }
  if (!Number.isInteger(frames) || frames < 1) throw invalidInput(`Invalid frame count: ${frames}`)
  if (frames > limits.maxFrames) {
    throw limitExceeded(`Image frame count ${frames} exceeds maxFrames ${limits.maxFrames}`)
  }

  const pixels = BigInt(width) * BigInt(height)
  if (pixels > BigInt(limits.maxPixels)) {
    throw limitExceeded(`Image has ${pixels} pixels; maxPixels is ${limits.maxPixels}`)
  }

  const decodedBytes = pixels * BigInt(decodedBytesPerPixel)
  if (decodedBytes > BigInt(limits.maxDecodedBytes)) {
    throw limitExceeded(
      `Worst-case decoded size is ${decodedBytes} bytes; maxDecodedBytes is ${limits.maxDecodedBytes}`,
    )
  }
}
