import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const portable: typeof import('../src/browser.ts')
declare const qoi: typeof import('../src/codec-entries/qoi.ts')

test('encodes borrowed rows without trailing padding', async ({ page }) => {
  await loadBundles(page, { portable: 'src/browser.ts', qoi: 'src/codec-entries/qoi.ts' })
  const pixels = await page.evaluate(async () => {
    const images = portable.createImageLibrary([qoi.qoiCodec])
    const data = Uint8Array.of(1, 2, 3, 0, 99, 99, 4, 5, 6, 127)
    const bytes = await images
      .fromRaw(data, { width: 1, height: 2, format: 'rgba8', stride: 6, ownership: 'borrow' })
      .qoi({ channels: 4 })
      .toUint8Array()
    return [...(await (await images.open(bytes)).toRaw()).data]
  })
  expect(pixels).toEqual([1, 2, 3, 0, 4, 5, 6, 127])
})
