import { createImageLibrary } from 'purejsimage'
import { avifCodec } from 'purejsimage/codecs/avif'
import { pngCodec } from 'purejsimage/codecs/png'
import { recomb } from 'purejsimage/filters'
import { blendMode } from 'purejsimage/rgba'

const images = createImageLibrary([pngCodec, avifCodec])

// Match ImageScript's grayscale weights and keep straight alpha.
const gray = [0.299, 0.587, 0.114]
const grayscale = recomb([gray, gray, gray])

export async function watermark(input: Uint8Array, overlay: Uint8Array) {
  const photo = await images.open(input)
  return photo
    .autoOrient()
    .to8Bit()
    .ensureAlpha()
    .filter(grayscale)
    .composite(overlay, { left: 0, top: 0, blend: blendMode('add') })
    .avif({ lossless: 'rgb' })
    .toUint8Array()
}
