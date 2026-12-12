import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const input = process.argv[2]
if (!input) throw new Error('Pass a JPEG path as the first argument')
const images = createImageLibrary([jpegCodec])
const image = await images.open(input, {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
const photo = image.autoOrient().resize({
  width: 1600,
  height: 1600,
  fit: 'inside',
  withoutEnlargement: true,
})
const result = await encodeToSize(photo.jpeg({ quality: 90 }), {
  maxBytes: 500_000,
  minQuality: 45,
  fallbackWidth: 640,
})
await writeFile('upload.jpg', result.data, { flag: 'wx' })
console.log(result.bytes, result.quality, result.attempts)
