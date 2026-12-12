import { readFile, writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { loadFont, type TextFont } from 'purejsimage/text'

const images = createImageLibrary([jpegCodec, pngCodec])
const box = { width: 112, height: 40 }
const margin = 16

export async function watermark(input: string | Uint8Array, font: TextFont) {
  const source = await images.open(input, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  const photo = source
    .autoOrient()
    .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
  const { width, height } = await photo.metadata()
  if (width < box.width + 2 * margin || height < box.height + 2 * margin) {
    throw new RangeError('Photo too small for the watermark and margins')
  }

  const label = await images
    .fromRaw(new Uint8Array(box.width * box.height), { ...box, format: 'gray8' })
    .text('DRAFT', { font, size: 22, color: '#ffffff', gravity: 'center' })
    .png()
    .toUint8Array()

  return photo
    .composite(label, {
      left: width - box.width - margin,
      top: height - box.height - margin,
      opacity: 0.85,
    })
    .jpeg({ quality: 85 })
    .toBuffer()
}

if (import.meta.main) {
  const [, , input, fontFile] = process.argv
  if (!input || !fontFile) throw new Error('Pass a photo and a font file')
  const font = loadFont(await readFile(fontFile))
  await writeFile('watermarked.jpg', await watermark(input, font), { flag: 'wx' })
}
