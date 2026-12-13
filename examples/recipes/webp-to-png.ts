import { type CropOptions, createImageLibrary } from 'purejsimage'
import { webpCodec } from 'purejsimage/codecs/webp'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([webpCodec, pngCodec])

export async function webpToPng(
  input: Uint8Array,
  crop?: CropOptions,
  limits?: { maxInputBytes?: number; maxPixels?: number },
) {
  const logo = await images.open(input, {
    limits: {
      maxInputBytes: limits?.maxInputBytes ?? 1_000_000,
      maxPixels: limits?.maxPixels ?? 100_000,
      maxFrames: 1,
    },
  })

  const png = await logo.png({})
  return png.toBuffer()
}
