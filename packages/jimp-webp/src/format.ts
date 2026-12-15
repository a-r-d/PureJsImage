import { createJimp } from '@jimp/core'
import { createImageLibrary, ImageError, type WebpEncodeOptions } from 'purejsimage'
import { webpCodec } from 'purejsimage/codecs/webp'

// Jimp 2 attaches the original ICC profile after decode. Converting its pixels
// to sRGB here would label them with the wrong profile. Jimp 1 needs sRGB.
const preserveIcc = 'colorSpace' in createJimp().prototype
const images = createImageLibrary([
  {
    ...webpCodec,
    createDecoder(source, limits, options) {
      if (!webpCodec.createDecoder) throw new Error('WebP decoder unavailable')
      return webpCodec.createDecoder(source, limits, { ...options, preserveIcc })
    },
  },
])

type Bitmap = { data: Buffer; width: number; height: number }
export type WebpOptions = Pick<
  WebpEncodeOptions,
  'quality' | 'lossless' | 'effort' | 'nearLossless' | 'lowMemory'
>
export interface WebpLimits {
  /** Compressed WebP input bytes. Defaults to 16,000,000. */
  maxInputBytes?: number
  /** Applies to both decoding and encoding. Defaults to 20,000,000. */
  maxPixels?: number
}

/** Return a format factory to pass to createJimp({ formats: [...] }). */
export function createWebpFormat({
  maxInputBytes = 16_000_000,
  maxPixels = 20_000_000,
}: WebpLimits = {}) {
  for (const [name, value] of Object.entries({ maxInputBytes, maxPixels })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new ImageError('INVALID_INPUT', `${name} must be a positive safe integer`)
    }
  }
  const limits = { maxInputBytes, maxPixels, maxFrames: 1 }
  return function webp() {
    return {
      mime: 'image/webp' as const,
      hasAlpha: true,
      async decode(input: Uint8Array): Promise<Bitmap> {
        const image = await images.open(input, { limits })
        // A one-frame animation passes maxFrames. VP8X must be the first chunk.
        if (
          input[12] === 0x56 &&
          input[13] === 0x50 &&
          input[14] === 0x38 &&
          input[15] === 0x58 &&
          ((input[20] ?? 0) & 0x02) !== 0
        ) {
          throw new ImageError('UNSUPPORTED_OPERATION', 'Jimp WebP supports still images only')
        }
        const raw = await image.toRaw({ format: 'rgba8' })
        if (raw.format !== 'rgba8' || raw.stride !== raw.width * 4)
          throw new Error('Expected packed RGBA8 pixels')
        const data = Buffer.from(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength)
        return { data, width: raw.width, height: raw.height }
      },
      async encode({ data, width, height }: Bitmap, options: WebpOptions = {}): Promise<Buffer> {
        // maxInputBytes caps compressed files, not the borrowed RGBA bitmap.
        const image = images.fromRaw(data, {
          width,
          height,
          format: 'rgba8',
          alpha: 'straight',
          ownership: 'borrow',
          limits: { maxPixels },
        })
        const bytes = await image.webp(options).toBuffer()
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      },
    }
  }
}

const webp = createWebpFormat()
export default webp
