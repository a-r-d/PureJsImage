import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec, jpegCodec])

export async function flatten(input = 'logo.png') {
  const logo = await images.open(input)
  return logo.jpeg({ background: '#ffffff', quality: 90 }).toBuffer()
}

if (import.meta.main) {
  await writeFile('logo.jpg', await flatten(process.argv[2]), { flag: 'wx' })
}
