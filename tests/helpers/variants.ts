import { createImageLibrary, Uint8ArraySink } from '../../src/browser.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { variants } from '../../src/variants.ts'

export const run = async (data: number[]) => {
  const image = await createImageLibrary([jpegCodec, webpCodec]).open(
    new Blob([Uint8Array.from(data)]),
  )
  const sink = new Uint8ArraySink()
  const files = await variants(image, {
    thumb: { width: 16, format: 'webp', sink },
    small: { width: 16, format: 'jpeg' },
    main: { width: 49, format: 'jpeg' },
  })
  return [Array.from(sink.toUint8Array()), Array.from(files.small), Array.from(files.main)]
}
