import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])

export async function preview(input: string | Uint8Array) {
  const source = await images.open(input, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  const output = source
    .autoOrient()
    .resize({ width: 480, height: 320, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })

  const { width, height, format } = await output.metadata()
  const data = await output.toBuffer()
  return { data, info: { width, height, format, size: data.byteLength } }
}

if (import.meta.main) {
  const input = process.argv[2]
  if (!input) throw new Error('Pass a JPEG file path')
  const { data, info } = await preview(input)
  await writeFile('preview.jpg', data, { flag: 'wx' })
  console.log(info)
}
