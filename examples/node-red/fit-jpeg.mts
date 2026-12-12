import { createImageLibrary, ImageError } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const limits = { maxInputBytes: 2_000_000, maxPixels: 4_000_000 }

export async function fitJpeg(payload: unknown, maxBytes: unknown = 100_000) {
  if (!Buffer.isBuffer(payload)) return { error: 'EXPECTED_BUFFER' }
  if (
    typeof maxBytes !== 'number' ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 100_000
  ) {
    return { error: 'INVALID_BUDGET' }
  }
  try {
    const image = await images.open(payload, { limits, tolerantDecoding: false })
    const photo = image.autoOrient().resize({
      width: 1600,
      height: 1600,
      fit: 'inside',
      withoutEnlargement: true,
    })
    const { data, ...info } = await encodeToSize(photo.jpeg({ quality: 90 }), {
      maxBytes,
      minQuality: 45,
      fallbackWidth: 640,
    })
    if (!data || data.length > maxBytes) return { error: 'NO_OUTPUT' }
    return {
      payload: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
      photo: { ...info, inputBytes: payload.length, maxBytes },
    }
  } catch (error) {
    return { error: error instanceof ImageError ? error.code : 'PROCESSING_FAILED' }
  }
}
