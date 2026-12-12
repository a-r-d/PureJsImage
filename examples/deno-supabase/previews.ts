import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { variants } from 'purejsimage/variants'

const images = createImageLibrary([jpegCodec])
export const limits = { maxInputBytes: 2_000_000, maxPixels: 4_000_000 }

function jpeg(size: number) {
  return {
    width: size,
    height: size,
    fit: 'inside',
    withoutEnlargement: true,
    format: 'jpeg',
    options: { quality: 82 },
  } as const
}

export async function previews(bytes: Uint8Array) {
  const image = await images.open(bytes, { limits })
  const { width, height } = await image.metadata()
  const thumb = jpeg(256)
  if (Math.max(width, height) <= 1280) {
    return variants(image.autoOrient(), { thumb })
  }
  return variants(image.autoOrient(), { thumb, web: jpeg(1280) })
}
