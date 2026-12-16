import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')

test('Lanczos resizing keeps a single color across a transparent edge', async ({ page }) => {
  await loadBundles(page, { library: 'src/browser.ts' })
  const pixels = await page.evaluate(async () => {
    const source = library
      .createImageLibrary([])
      .fromRaw(Uint8Array.of(231, 22, 77, 0, 100, 150, 200, 255), {
        width: 2,
        height: 1,
        format: 'rgba8',
      })
    const output = await source
      .resize({ width: 8, height: 1, fit: 'fill' })
      .flatten({ background: '#6496c8' })
      .toRaw()
    return Array.from(output.data)
  })
  expect(pixels).toEqual(Array.from({ length: 8 }, () => [100, 150, 200]).flat())
})
