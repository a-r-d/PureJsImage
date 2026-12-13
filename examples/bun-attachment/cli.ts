import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

try {
  const [, , input, limit] = process.argv
  if (!input || !limit) throw new Error('Usage: jpeg-limit input.jpg maxBytes')
  const maxBytes = Number(limit)
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new Error('The byte limit must be a positive integer')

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
    maxBytes,
    minQuality: 45,
    fallbackWidth: 640,
  })
  process.stdout.write(result.data)
} catch (error) {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
