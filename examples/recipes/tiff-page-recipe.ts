import { type CropOptions, createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec])

export async function saveTiffPageAsPng(input: Uint8Array, page: number): Promise<Uint8Array> {
  const photo = await images.open(input, {
    frame: page - 1,
  })
  return photo.toPng({})
}
