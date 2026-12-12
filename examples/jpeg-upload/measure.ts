import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const input = await readFile('photo.jpg')
const photo = (
  await images.open(input, { limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 } })
)
  .autoOrient()
  .resize({
    width: 1600,
    height: 1600,
    fit: 'inside',
    withoutEnlargement: true,
  })
console.log('Original', input.length)

for (const quality of [45, 60, 75, 80, 85, 90, 95]) {
  const output = await photo.jpeg({ quality }).toBuffer()
  console.log(quality, output.length)
}
for (const maxBytes of [500_000, 200_000, 100_000, 50_000]) {
  const file = await encodeToSize(photo.jpeg({ quality: 90 }), {
    maxBytes,
    minQuality: 45,
    fallbackWidth: 640,
  })
  console.log(maxBytes, file.width, file.height, file.quality, file.bytes, file.attempts)
}
