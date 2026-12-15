import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const styledSvg: typeof import('../src/svg/index.ts')

test('renders child and inline SVG styles without consulting the host page', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/svg/index.ts'],
    globalName: 'styledSvg',
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing SVG browser bundle')
  await page.addScriptTag({ content })
  await page.addStyleTag({ content: '.cards rect { fill: red !important }' })
  const result = await page.evaluate(() => {
    const svg = `<svg width="2" height="1">
      <style>g.cards > rect:first-child {fill: blue !important}</style>
      <g class="cards">
        <rect width="1" height="1" style="fill: red"/>
        <rect x="1" width="1" height="1" style="color: lime; fill: currentColor"/>
      </g>
    </svg>`
    return [...styledSvg.rasterizeSvg(svg).data]
  })
  expect(result).toEqual([0, 0, 255, 255, 0, 255, 0, 255])
})
