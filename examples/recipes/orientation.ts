import { type CropOptions, createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])

export async function makeThumbnail(input: Uint8Array, crop?: CropOptions) {
  const photo = await images.open(input, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  const upright = photo.autoOrient()
  const region = crop ? upright.crop(crop) : upright
  return region
    .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toUint8Array()
}
