import { Buffer } from 'node:buffer'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const limits = { maxInputBytes: 3_000_000, maxPixels: 12_000_000 }

export async function handler(event: unknown) {
  if (
    !event ||
    typeof event !== 'object' ||
    !('jpegBase64' in event) ||
    typeof event.jpegBase64 !== 'string'
  ) {
    throw new TypeError('Expected a jpegBase64 string')
  }
  const encoded = event.jpegBase64
  if (encoded.length > 4_000_000) throw new RangeError('JPEG exceeds 3 MB')
  const input = Buffer.from(encoded, 'base64')
  if (!input.length || input.toString('base64') !== encoded) {
    throw new TypeError('Expected standard base64')
  }

  const image = await images.open(input, { limits })
  const bytes = await image
    .autoOrient()
    .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer()

  const thumbnail = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { jpegBase64: thumbnail.toString('base64') }
}
