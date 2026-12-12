import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const input = process.argv[2]
const maxBytesStr = process.argv[3]

if (!input) throw new Error('Pass a JPEG path as the first argument')
if (!maxBytesStr) throw new Error('Pass a byte limit as the second argument')

const maxBytes = Number(maxBytesStr)
if (!Number.isInteger(maxBytes) || maxBytes < 1) {
  process.stderr.write(`Error: maxBytes must be a positive integer, got "${maxBytesStr}"\n`)
  process.exit(1)
}

;(async () => {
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
  const { data } = result
  process.stdout.write(data instanceof Uint8Array ? Buffer.from(data) : String(data))
})().catch((error) => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})