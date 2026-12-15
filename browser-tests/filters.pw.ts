import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const browserImages: typeof import('../src/browser.ts')
declare const filters: typeof import('../src/filters.ts')

test('runs neighborhood and color filters from a separate browser bundle', async ({ page }) => {
  for (const [entry, globalName] of [
    ['src/browser.ts', 'browserImages'],
    ['src/filters.ts', 'filters'],
  ] as const) {
    const result = await build({
      entryPoints: [entry],
      globalName,
      platform: 'browser',
      bundle: true,
      write: false,
      format: 'iife',
    })
    const content = result.outputFiles[0]?.text
    if (!content) throw new Error('Missing browser bundle')
    await page.addScriptTag({ content })
  }
  const result = await page.evaluate(async () => {
    const images = browserImages.createImageLibrary([])
    const pixels = new Uint8Array(5 * 37)
    for (let y = 15; y < 20; y++) pixels.fill(255, y * 5 + 1, y * 5 + 4)
    pixels[17 * 5 + 2] = 0
    const mask = images.fromRaw(pixels, { width: 5, height: 37, format: 'gray8' })
    const closed = await mask
      .filter(filters.dilate())
      .filter(filters.erode())
      .filter(filters.median(5))
      .filter(filters.threshold())
      .toRaw()
    const photo = images.fromRaw(Uint8Array.of(0, 0, 255, 50, 255, 0, 0, 90), {
      width: 2,
      height: 1,
      format: 'rgba8',
    })
    const shifted = await photo
      .filter(filters.convolve({ width: 3, height: 1, kernel: [0, 0, 1] }))
      .filter(
        filters.recomb([
          [0, 1, 0],
          [0, 0, 1],
          [1, 0, 0],
        ]),
      )
      .toImageData()
    const biased = await photo
      .filter(
        filters.recomb([
          [-1, 0, 0, 0, 1],
          [0, 1, 0, 0, 0.1],
          [0, 0, 1, 0, 0],
          [0, 0, 0, 1, 0],
        ]),
      )
      .toRaw()
    const tinted = await photo.filter(filters.sepia()).toImageData()
    return {
      biased: Array.from(biased.data),
      mask: [closed.data[0], closed.data[17 * 5 + 2], closed.data.at(-1)],
      shifted: Array.from(shifted.data),
      tinted: Array.from(tinted.data),
    }
  })
  expect(result).toEqual({
    biased: [255, 26, 255, 50, 0, 26, 0, 90],
    mask: [0, 255, 0],
    shifted: [0, 0, 255, 50, 0, 0, 255, 90],
    tinted: [48, 43, 33, 50, 100, 89, 69, 90],
  })
})
