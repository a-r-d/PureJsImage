import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const svgCurves: typeof import('../src/svg/index.ts')

test('rasterizes rounded corners, elliptical arcs and open polylines', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/svg/index.ts'],
    globalName: 'svgCurves',
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing SVG bundle')
  await page.addScriptTag({ content })
  const alpha = await page.evaluate(() => {
    const { data, width } = svgCurves.rasterizeSvg(`<svg width="96" height="32" viewBox="0 0 48 16">
      <rect width="16" height="16" rx="6"/>
      <path d="M18 8a6 5 0 0112 0A6 5 0 0 1 18 8Z"/>
      <polyline points="34,2 46,2 46,14" fill="none" stroke="red" stroke-width="2"/>
    </svg>`)
    const at = (x: number, y: number) => data[(y * width + x) * 4 + 3]
    return [at(0, 0), at(16, 16), at(48, 16), at(48, 3), at(80, 16), at(92, 16)]
  })
  expect(alpha).toEqual([0, 255, 255, 0, 0, 255])
})
