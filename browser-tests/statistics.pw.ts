import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const browserImages: typeof import('../src/browser.ts')
declare const statistics: typeof import('../src/statistics.ts')
declare const filters: typeof import('../src/filters.ts')

test('measures and adjusts pixels with separately loaded browser modules', async ({ page }) => {
  for (const [entry, globalName] of [
    ['src/browser.ts', 'browserImages'],
    ['src/filters.ts', 'filters'],
    ['src/statistics.ts', 'statistics'],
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
    const input = images.fromRaw(Uint8Array.of(64, 64, 64, 255, 144, 144, 144, 0), {
      width: 2,
      height: 1,
      format: 'rgba8',
    })
    const corrected = input.filter(filters.adjust({ gamma: 2, opacity: 0.5 }))
    const info = await statistics.stats(corrected)
    const stretched = await statistics.normalize(corrected)
    const binary = await statistics.otsu(corrected)
    return {
      count: info.luma.histogram[128],
      palette: info.palette,
      cutoff: info.otsuThreshold,
      normalized: [...(await stretched.toImageData()).data],
      mask: [...(await binary.toImageData()).data],
    }
  })
  expect(result).toEqual({
    count: 1,
    palette: [{ r: 128, g: 128, b: 128, count: 1 }],
    cutoff: 129,
    normalized: [0, 0, 0, 127, 255, 255, 255, 0],
    mask: [0, 0, 0, 127, 255, 255, 255, 0],
  })
})
