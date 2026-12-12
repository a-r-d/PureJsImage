import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])

export async function compressPhoto(file: Blob, maxBytes = 500_000) {
  const image = await images.open(file, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  const photo = image.autoOrient().resize({
    width: 1600,
    height: 1600,
    fit: 'inside',
    withoutEnlargement: true,
  })
  return encodeToSize(photo.jpeg({ quality: 90 }), {
    maxBytes,
    minQuality: 45,
    fallbackWidth: 640,
  })
}
