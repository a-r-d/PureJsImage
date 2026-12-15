import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const styledSvg: typeof import('../src/svg/index.ts')
declare const styledText: typeof import('../src/text/index.ts')

test.beforeEach(async ({ page }) => {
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
})

test('renders child and inline SVG styles without consulting the host page', async ({ page }) => {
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

test('fits a fallback glyph and clips the label without seams between shapes', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/text/index.ts'],
    globalName: 'styledText',
    platform: 'browser',
    bundle: true,
    write: false,
    format: 'iife',
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing text browser bundle')
  await page.addScriptTag({ content })
  const result = await page.evaluate(() => {
    const fontFor = (id: number, size: number, advance: number) =>
      styledText.loadBitmapFont(
        `info size=${size}\ncommon lineHeight=${size} base=${size} pages=1\n` +
          `char id=${id} x=0 y=0 width=${advance} height=${size} xoffset=0 yoffset=0 xadvance=${advance} page=0`,
        [
          {
            width: 24,
            height: 24,
            stride: 24,
            alpha: 'none',
            format: 'gray8',
            data: new Uint8Array(24 * 24).fill(255),
          },
        ],
      )
    const font = styledText.fontStack([fontFor(65, 12, 7), fontFor(66, 24, 22)])
    const { width, lineCount } = styledText.measureText('AB', { font, size: 10, maxWidth: 15 })
    const svg = `<svg width="15" height="10">
      <clipPath id="c"><rect width="3.5" height="10"/><rect x="3.5" width="11.5" height="10"/></clipPath>
      <text y="10" font-size="10" clip-path="url(#c)">AB</text>
    </svg>`
    const { data } = styledSvg.rasterizeSvg(svg, { font })
    return { width, lineCount, opaque: data.filter((v, i) => i % 4 === 3 && v === 255).length }
  })
  expect(result).toEqual({ width: 15, lineCount: 1, opaque: 150 })
})
