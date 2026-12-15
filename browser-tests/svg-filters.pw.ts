import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const filteredSvg: typeof import('../src/svg/index.ts')

test('filters an isolated SVG in the browser without canvas or a DOM parser', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/svg/index.ts'],
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'filteredSvg',
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing browser bundle')
  await page.addScriptTag({ content })
  const result = await page.evaluate(() => {
    const { data } = filteredSvg.rasterizeSvg(`<svg width="32" height="16">
      <defs><filter id="shadow" filterUnits="userSpaceOnUse" x="0" y="0" width="32" height="16">
        <feGaussianBlur stdDeviation="1"/><feOffset dx="3" dy="-1"/>
        <feDropShadow dx="8" dy="0" stdDeviation="0" flood-color="blue"/>
      </filter></defs>
      <rect x="6" y="8" width="1" height="1" fill="red" filter="url(#shadow)"/>
      </svg>`)
    const i = (7 * 32 + 9) * 4
    return [[...data.slice(i, i + 4)], [...data.slice(i + 32, i + 36)]]
  })
  expect(result).toEqual([
    [255, 0, 0, 41],
    [0, 0, 255, 41],
  ])
})
