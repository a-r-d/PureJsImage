import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const browserImages: typeof import('../src/browser.ts')
declare const filters: typeof import('../src/filters.ts')

test('removes a matte, recolors a cutout and inverts HSL lightness and HSV value', async ({
  page,
}) => {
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
  const pixels = await page.evaluate(async () => {
    const images = browserImages.createImageLibrary([])
    const size = { width: 1, height: 2, format: 'rgba8' } as const
    const photo = images.fromRaw(Uint8Array.of(255, 255, 255, 255, 255, 128, 128, 128), size)
    const cutout = photo.filter(filters.colorToAlpha())
    const paint = await images
      .fromRaw(Uint8Array.of(255, 255, 255, 10, 10, 30, 40, 0), size)
      .toRaw()
    const light = await cutout
      .filter(filters.recolor(paint))
      .filter(filters.invertLightness())
      .toRaw()
    const value = await cutout
      .filter(filters.recolor('#0a1e28'))
      .filter(filters.invertValue())
      .toRaw()
    return [[...light.data], [...value.data]]
  })
  expect(pixels).toEqual([
    [0, 0, 0, 0, 215, 235, 245, 64],
    [54, 161, 215, 0, 54, 161, 215, 64],
  ])
})
