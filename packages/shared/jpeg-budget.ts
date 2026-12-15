import { createImageLibrary, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const mpf = Buffer.from('MPF\0')

export interface JpegBudgetOptions {
  /** Maximum bytes per emitted JPEG. Defaults to 150,000. */
  readonly maxBytes?: number
  /** Lowest acceptable JPEG quality, from 1 to 100. Defaults to 45. */
  readonly minQuality?: number
  /** Starting quality for oversized images. Defaults to 90. */
  readonly maxQuality?: number
  /** Maximum number of encodes per image, from 1 to 100. Defaults to 10. */
  readonly maxAttempts?: number
  /** Maximum source pixels. Defaults to 24 million. */
  readonly maxPixels?: number
  /** Maximum source bytes. Defaults to 12 million. */
  readonly maxInputBytes?: number
}

export function createJpegBudget({
  maxBytes = 150_000,
  minQuality = 45,
  maxQuality = 90,
  maxAttempts = 10,
  maxPixels = 24_000_000,
  maxInputBytes = 12_000_000,
}: JpegBudgetOptions = {}) {
  const limits = { maxPixels, maxInputBytes }
  for (const [key, value] of Object.entries({
    maxBytes,
    ...limits,
    minQuality,
    maxQuality,
    maxAttempts,
  })) {
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError(`${key} must be a positive integer`)
  }
  if (maxQuality > 100 || minQuality > maxQuality)
    throw new RangeError('Expected minQuality <= maxQuality <= 100')
  if (maxAttempts > 100) throw new RangeError('maxAttempts must be at most 100')

  async function compress(name: string, input: Uint8Array): Promise<Uint8Array> {
    try {
      const source = new MemorySource(input)
      const image = await images.open(source, { limits, tolerantDecoding: false })
      if (input.byteLength <= maxBytes) {
        await image.metadata()
        return input
      }
      // Re-encoding only the primary image would silently discard gain maps or stereo views.
      const { inspectHdrJpegHeader } = await import('purejsimage/hdr')
      const { applicationSegments } = await inspectHdrJpegHeader(source)
      for (const { marker, payload } of applicationSegments) {
        if (marker === 0xe2 && mpf.equals(payload.subarray(0, mpf.length)))
          throw new Error('Cannot recompress a multi-picture JPEG')
      }
      const photo = image.autoOrient().keepIcc().jpeg({ quality: maxQuality })
      const { data } = await encodeToSize(photo, { maxBytes, minQuality, maxAttempts })
      return data
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      throw new Error(`${name} (maxBytes=${maxBytes}, minQuality=${minQuality}): ${reason}`, {
        cause,
      })
    }
  }

  return { compress, maxBytes, minQuality, maxQuality, maxAttempts }
}
