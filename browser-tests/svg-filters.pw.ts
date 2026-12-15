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
    const clipped = filteredSvg.rasterizeSvg(`<svg width="12" height="1">
      <filter id="f" filterUnits="userSpaceOnUse" x="4" y="0" width="8" height="1"><feOffset dx="4"/></filter>
      <rect width="6" height="1" filter="url(#f)"/></svg>`)
    const restored = filteredSvg.rasterizeSvg(
      `<svg viewBox="0 0 100 100">
      <filter id="f" filterUnits="userSpaceOnUse" x="-25" y="0" width="125" height="100">
        <feOffset dx="-25"/><feOffset dx="25"/>
      </filter><rect width="25" height="25" filter="url(#f)"/></svg>`,
      { width: 112 },
    )
    const masked = filteredSvg.rasterizeSvg(`<svg width="8" height="4">
      <mask id="m"><rect width="8" height="4" fill="white"/></mask>
      <rect x="3" y="1" width="2" height="2" mask="url(#m)" stroke="blue" stroke-width="6"/>
      </svg>`)
    const filtered = filteredSvg.rasterizeSvg(`<svg width="8" height="4">
      <filter id="f" x="0" y="0" width="1" height="1"><feOffset/></filter>
      <rect x="3" y="1" width="2" height="2" filter="url(#f)" stroke="blue" stroke-width="6"/>
      </svg>`)
    return [
      [...data.slice(i, i + 4)],
      [...data.slice(i + 32, i + 36)],
      [...clipped.data.filter((_, j) => j % 4 === 3)],
      restored.data.filter(Boolean).length,
      [...masked.data.slice(32, 64).filter((_, j) => j % 4 === 3)],
      [...filtered.data.slice(32, 64).filter((_, j) => j % 4 === 3)],
    ]
  })
  expect(result).toEqual([
    [255, 0, 0, 41],
    [0, 0, 255, 41],
    [0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 0, 0],
    28 * 28,
    [0, 0, 51, 255, 255, 51, 0, 0],
    [0, 0, 0, 255, 255, 0, 0, 0],
  ])
})
