import { createImageLibrary } from '../../src/browser.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { smartCrop, trimTransparent } from '../../src/smart-crop.ts'

export const run = async ({ photo, frames }: { photo: number[]; frames: number[] }) => {
  const images = createImageLibrary([jpegCodec, pngCodec])
  const image = await images.open(new Blob([Uint8Array.from(photo)]))
  const crop = await smartCrop(image, { width: 48, height: 48 })
  const focal = image.resize({ width: 48, height: 48, position: { x: 0.2, y: 1 } })
  const optimized = await focal.png({ optimize: true }).toUint8Array()
  const indexed = await crop.image.png({ quantize: { colors: 32, dither: 0.45 } }).toUint8Array()
  const animation = await images.open(Uint8Array.from(frames), { animated: true })
  const apng = await animation.png({ quantize: { colors: 8 } }).toUint8Array()
  const selected = await images.open(apng, { frame: 5 })
  const trimmed = await trimTransparent(selected)
  const arrays = []
  for (const input of [optimized, indexed, apng]) {
    const decoded = await images.open(input)
    arrays.push(Array.from(await decoded.jpeg().toUint8Array()))
  }
  return {
    region: crop.region,
    trim: trimmed.region,
    arrays,
    selected: Array.from(await selected.jpeg().toUint8Array()),
    types: [indexed[25], apng[25]],
  }
}
