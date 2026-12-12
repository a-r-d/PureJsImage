// The npm alias lets us compare two published versions in one folder.
import { createImageLibrary } from 'purejsimage-old/browser'
import { jpegCodec } from 'purejsimage-old/codecs/jpeg'
import { endpoint, limits, size } from './endpoint.ts'

const images = createImageLibrary([jpegCodec])

export default endpoint(async (input) => {
  const image = await images.open(input, { limits })
  const preview = image.autoOrient().resize(size).jpeg({ quality: 80 })
  return { data: await preview.toUint8Array(), quality: 80, attempts: 1 }
})
