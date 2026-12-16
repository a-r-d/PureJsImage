import { expect, test } from '@playwright/test'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createImageLibrary } from '../src/index.ts'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const jpeg: typeof import('../src/codec-entries/jpeg.ts')

test('encodes a transparent graphic with identical JPEG bytes in Node and the browser', async ({
  page,
}) => {
  await loadBundles(page, { library: 'src/browser.ts', jpeg: 'src/codec-entries/jpeg.ts' })
  const layout = { width: 97, height: 69, format: 'rgba8' } as const
  const pixels = new Uint8Array(layout.width * layout.height * 4)
  for (let y = 32; y < 53; y++) {
    for (let x = 20; x < 77; x++) pixels.set([255, 89, 0, 191], (y * layout.width + x) * 4)
  }
  const options = { quality: 91, restartInterval: 5, background: '#193349' } as const
  const expected = await createImageLibrary([jpegCodec])
    .fromRaw(pixels, layout)
    .jpeg(options)
    .toBuffer()
  const result = await page.evaluate(
    async ({ input, layout, options }) => {
      const images = library.createImageLibrary([jpeg.jpegCodec])
      const bytes = await images
        .fromRaw(Uint8Array.from(input), layout)
        .jpeg(options)
        .toUint8Array()
      const decoded = await (await images.open(bytes)).toRaw()
      return { bytes: [...bytes], width: decoded.width, height: decoded.height }
    },
    { input: [...pixels], layout, options },
  )
  expect([result.width, result.height]).toEqual([layout.width, layout.height])
  expect(result.bytes).toEqual([...expected])
})
