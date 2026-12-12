import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])

export async function resizePhoto(input: Blob) {
  const image = await images.open(input, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  const photo = image.autoOrient()

  // Port of the Jimp cover() example. A small photo grows to fill the square.
  const avatar = await photo
    .resize({ width: 128, height: 128, fit: 'cover', position: 'center' })
    .jpeg({ quality: 82, background: '#ffffff' })
    .toBlob()

  // Port of the Sharp inside example. Start again from the uncropped photo.
  const preview = await photo
    .resize({ width: 480, height: 320, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBlob()

  return { avatar, preview }
}
