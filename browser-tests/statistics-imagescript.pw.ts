import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const imagesApi: typeof import('../src/browser.ts')
declare const colorStatistics: typeof import('../src/statistics.ts')

test('measures opacity-weighted color and excludes a white background in a browser', async ({
  page,
}) => {
  for (const [entry, globalName] of [
    ['src/browser.ts', 'imagesApi'],
    ['src/statistics.ts', 'colorStatistics'],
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
    const image = imagesApi
      .createImageLibrary([])
      .fromRaw(
        Uint8Array.of(255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 128, 0, 0, 255, 0),
        { width: 2, height: 2, format: 'rgba8' },
      )
    return {
      average: await colorStatistics.averageColor(image),
      dominant: await colorStatistics.dominantColor(image, { ignoreWhite: true, minAlpha: 128 }),
    }
  })
  expect(result).toEqual({
    average: { r: 255, g: 204, b: 204 },
    dominant: { r: 255, g: 0, b: 0, count: 1 },
  })
})
