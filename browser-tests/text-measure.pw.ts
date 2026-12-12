import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { textFontFixture, woffFixture } from '../tests/text-font-fixture.ts'

declare const textApi: typeof import('../src/text/index.ts')

test('measures wrapped WOFF text without a canvas', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/text/index.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'textApi',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing text bundle')
  await page.addScriptTag({ content })
  const bytes = await woffFixture(textFontFixture({ cff: { cid: 3 } }))
  const result = await page.evaluate(async (data) => {
    const font = await textApi.loadFontAsync(Uint8Array.from(data))
    return textApi.measureText('A AB', { font, size: 16, maxWidth: 19 })
  }, Array.from(bytes))
  expect(result).toEqual({ width: 18, boxWidth: 19, height: 34, lineCount: 2 })
})
