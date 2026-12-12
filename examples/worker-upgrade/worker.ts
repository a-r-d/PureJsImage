import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'
import { endpoint, limits, maxBytes, size } from './endpoint.ts'

const images = createImageLibrary([jpegCodec])

export default endpoint(async (input) => {
  const image = await images.open(input, { limits })
  const preview = image.autoOrient().resize(size).jpeg({ quality: 80 })
  return encodeToSize(preview, { maxBytes, minQuality: 45, maxAttempts: 10 })
})
