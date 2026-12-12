import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])

export async function avatar(input: string | Uint8Array) {
  const photo = await images.open(input, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  return photo
    .autoOrient()
    .resize({ width: 128, height: 128, fit: 'cover', position: 'center' })
    .jpeg({ quality: 82, background: '#ffffff' })
    .toBuffer()
}

if (import.meta.main) {
  const input = process.argv[2]
  if (!input) throw new Error('Pass a JPEG or PNG path')
  await writeFile('avatar.jpg', await avatar(input), { flag: 'wx' })
}
