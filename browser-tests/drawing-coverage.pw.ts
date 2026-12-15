import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const drawing: typeof import('../src/drawing.ts')
declare const rgba: typeof import('../src/rgba.ts')

test('preserves translucent paint and casts shadows from earlier layers', async ({ page }) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    drawing: 'src/drawing.ts',
    rgba: 'src/rgba.ts',
  })
  const pixels = await page.evaluate(async () => {
    const canvas = library.createImageLibrary([]).create({ width: 6, height: 3 })
    const overlay = rgba.layers([
      { input: drawing.path('M0 0H1V1H0Z', '#ff000001') },
      { input: drawing.ellipse({ x: 0, y: 0, width: 3, height: 3 }, '#00ff0081'), left: 1 },
      { input: drawing.dropShadow({ dx: 3, dy: 0, radius: 0, color: 'blue' }) },
    ])
    const result = await canvas.composite(overlay).toRaw()
    return [
      rgba.getPixelColor(result, 0, 0),
      rgba.getPixelColor(result, 2, 1),
      rgba.getPixelColor(result, 5, 1),
    ]
  })
  expect(pixels).toEqual([0xff000001, 0x00ff0081, 0x0000ff81])
})
