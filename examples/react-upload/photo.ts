import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])

export async function preparePhoto(file: File, maxBytes: number) {
  const image = await images.open(file, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  const resized = image.autoOrient().resize({
    width: 1280,
    height: 1280,
    fit: 'inside',
    withoutEnlargement: true,
  })
  const result = await encodeToSize(resized.jpeg({ quality: 90 }), {
    maxBytes,
    minQuality: 45,
    fallbackWidth: 640,
  })
  return new File([Uint8Array.from(result.data)], 'photo.jpg', { type: 'image/jpeg' })
}
