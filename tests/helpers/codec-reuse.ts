import { icoCodec } from '../../src/codec-entries/ico.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { tiffCodec } from '../../src/codec-entries/tiff.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import type { ImageSource } from '../../src/source.ts'

export { openGifAnimation } from '../../src/codec-entries/gif.ts'
export { reusedSource } from '../hostile-source.ts'

// ImageSource promises each view only until the next read. Bypass library read-ahead
// so every codec read invalidates the previous one.
export async function decode(format: 'jpeg' | 'png' | 'ico' | 'tiff', source: ImageSource) {
  const codec = { jpeg: jpegCodec, png: pngCodec, ico: icoCodec, tiff: tiffCodec }[format]
  const decoder = await codec.createDecoder?.(source, defaultImageLimits)
  if (!decoder) throw new Error('Missing decoder')
  const pixels: number[] = []
  for await (const block of decoder.decode()) {
    pixels.push(...block.data.subarray(0, block.height * block.stride))
    block.release?.()
  }
  return pixels
}
