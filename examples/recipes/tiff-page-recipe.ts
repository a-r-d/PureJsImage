import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { tiffCodec } from 'purejsimage/codecs/tiff'

const images = createImageLibrary([tiffCodec, pngCodec])

export async function saveTiffPageAsPng(input: Uint8Array, page: number): Promise<Uint8Array> {
  const photo = await images.open(input, { frame: page - 1 })
  return photo.png({}).toBuffer()
}
