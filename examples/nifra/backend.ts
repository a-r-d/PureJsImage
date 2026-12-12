import { CONTENT_TYPE, type ImageBackend, ImageProcessingError } from '@nifrajs/image/backends'
import { createImageLibrary, ImageError } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([jpegCodec, pngCodec, webpCodec])
export const limits = { maxInputBytes: 2_000_000, maxPixels: 4_000_000, maxFrames: 1 }

async function openPhoto(bytes: Uint8Array) {
  const image = await images.open(bytes, { limits, tolerantDecoding: false })
  const photo = image.autoOrient()
  const info = await photo.metadata()
  if ((info.format !== 'jpeg' && info.format !== 'png') || (info.frames ?? 1) > 1)
    throw new ImageProcessingError('unsupported', 'Expected a single JPEG or PNG')
  return { photo, info }
}

function processingError(error: unknown): never {
  if (!(error instanceof ImageError)) throw error
  if (error.code === 'LIMIT_EXCEEDED')
    throw new ImageProcessingError('too_large', 'Image exceeds configured limits')
  if (error.code === 'UNSUPPORTED_FORMAT' || error.code === 'UNSUPPORTED_OPERATION')
    throw new ImageProcessingError('unsupported', 'Unsupported image')
  throw new ImageProcessingError('decode', 'Invalid image')
}

export const photoBackend: ImageBackend = {
  async probe(bytes) {
    try {
      // Nifra clamps the requested width to these upright dimensions.
      const { info } = await openPhoto(bytes)
      return { width: info.width, height: info.height, format: info.format }
    } catch (error) {
      processingError(error)
    }
  },

  async transform({ bytes, width, format, quality }) {
    try {
      const { photo } = await openPhoto(bytes)
      const resized = photo.resize({ width, withoutEnlargement: true })
      const output =
        format === 'webp'
          ? resized.webp({ quality })
          : format === 'jpeg'
            ? resized.jpeg({ quality })
            : resized.png()
      return { bytes: await output.toUint8Array(), format, contentType: CONTENT_TYPE[format] }
    } catch (error) {
      processingError(error)
    }
  },
}
