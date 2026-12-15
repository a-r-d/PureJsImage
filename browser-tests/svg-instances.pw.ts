import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const svgInstances: typeof import('../src/svg/index.ts')

test('composes a local symbol with group opacity, clipping and a luminance mask', async ({
  page,
}) => {
  const bundle = await build({
    entryPoints: ['src/svg/index.ts'],
    globalName: 'svgInstances',
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing SVG browser bundle')
  await page.addScriptTag({ content })
  const result = await page.evaluate(() => {
    const svg = `<svg width="8" height="2" viewBox="0 0 4 1">
      <g opacity=".5" clip-path="url(#clip)" mask="url(#shade)">
        <rect width="4" height="1" fill="blue"/>
        <use href="#tile" width="2" height="1" x="1" fill="red"/>
      </g>
      <symbol id="tile" viewBox="0 0 2 1"><rect width="2" height="1"/></symbol>
      <clipPath id="clip"><rect width="3" height="1"/></clipPath>
      <mask id="shade"><rect width="4" height="1" fill="#888"/></mask>
    </svg>`
    return [...svgInstances.rasterizeSvg(svg, { width: 4 }).data]
  })
  expect(result).toEqual([0, 0, 255, 68, 255, 0, 0, 68, 255, 0, 0, 68, 0, 0, 0, 0])
})
