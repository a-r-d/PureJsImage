import { fromMask, Image } from 'image-js'
import { createImageLibrary } from 'purejsimage/browser'
import { tiffCodec } from 'purejsimage/codecs/tiff'

const images = createImageLibrary([tiffCodec])

export async function readPage(file: Blob, pageNumber: number): Promise<Image> {
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 1) {
    throw new RangeError('Page numbers start at 1')
  }
  const page = await images.open(file, {
    frame: pageNumber - 1,
    limits: {
      maxInputBytes: 1_000_000,
      maxPixels: 1_000_000,
      maxWidth: 4096,
      maxHeight: 4096,
      maxFrames: 32,
    },
  })
  const raw = await page.toRaw()
  if (raw.format !== 'gray8' || raw.stride !== raw.width) {
    throw new Error('Expected packed gray8 pixels')
  }
  return new Image(raw.width, raw.height, { colorModel: 'GREY', data: raw.data })
}

export function inkRegions(image: Image) {
  const mask = image.threshold({ threshold: 0.5 })
  return fromMask(mask).getRois({ kind: 'black' })
}
