import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const svgStrokes: typeof import('../src/svg/index.ts')

test('clips dashes to path distances and joins through the closing edge', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/svg/index.ts'],
    globalName: 'svgStrokes',
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing SVG bundle')
  await page.addScriptTag({ content })
  const pixels = await page.evaluate(() => {
    const source = `<svg width="48" height="40" fill="none" stroke="black" stroke-width="4">
      <g stroke-linecap="round" stroke-dasharray="4 8"><path d="M4 6H42"/></g>
      <path stroke-linejoin="bevel" d="M4 16H36V32H4Z"/>
    </svg>`
    const { data } = svgStrokes.rasterizeSvg(source)
    const alpha = (x: number, y: number) => data[(y * 48 + x) * 4 + 3]
    return [
      alpha(3, 6),
      alpha(5, 6),
      alpha(11, 6),
      alpha(15, 6),
      alpha(2, 14),
      alpha(3, 15),
      alpha(2, 26),
    ]
  })
  expect(pixels).toEqual([255, 255, 0, 255, 0, 255, 255])
})
