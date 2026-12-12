import { createImageLibrary } from 'purejsimage/browser'
import { pngCodec } from 'purejsimage/codecs/png'
import { variants } from 'purejsimage/variants'

const images = createImageLibrary([pngCodec])

export async function makeLogoVariants(input: Uint8Array) {
  const logo = await images.open(input)
  return variants(logo, {
    wide: { format: 'png', width: 256 },
    square: { format: 'png', width: 256, height: 256, fit: 'contain' },
  })
}
