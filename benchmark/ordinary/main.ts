import { createImageLibrary } from '../../src/browser.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'

const library = createImageLibrary([jpegCodec])
export async function thumbnail(input: ArrayBuffer) {
  return (await library.open(input))
    .resize({ width: 800, kernel: 'lanczos3' })
    .jpeg({ quality: 80 })
    .toBuffer()
}
