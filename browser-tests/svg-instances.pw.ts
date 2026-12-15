import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const svgInstances: typeof import('../src/svg/index.ts')

test.beforeEach(async ({ page }) => {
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
})

test('scales root translations and translucent lines without allocating a layer', async ({
  page,
}) => {
  const result = await page.evaluate(() => {
    const svg = `<svg width="5" viewBox="0 0 3 2" transform="translate(1 0)">
      <rect width="3" height="2" fill="NONE"/>
      <line x2="1" y1="1" y2="1" stroke="red" stroke-width=".4" opacity=".5"/>
    </svg>`
    const { data, width, height, stride } = svgInstances.rasterizeSvg(svg, {
      width: 15,
      limits: { maxDecodedBytes: 15 * 10 * 4 },
    })
    const row = data.subarray(5 * stride, 6 * stride)
    return { width, height, alpha: [...row.filter((_, i) => i % 4 === 3)] }
  })
  expect(result).toEqual({
    width: 15,
    height: 10,
    alpha: [0, 0, 0, 128, 128, 128, 128, 128, 0, 0, 0, 0, 0, 0, 0],
  })
})

test('composes a local symbol with group opacity, clipping and a luminance mask', async ({
  page,
}) => {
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
    const symbols = `<svg width="6" height="2">
      <defs fill="white"><mask id="m"><rect width="6" height="2"/></mask></defs>
      <symbol id="s"><rect width="6" height="2"/></symbol>
      <use href="#s" width="2" x="2" mask="url(#m)"/>
    </svg>`
    const outline = `<svg width="24" height="24" stroke="black" fill="none" stroke-width="2">
      <rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="5 3"/>
      <path d="M12 12Z" stroke-linecap="round" stroke-width="4"/>
    </svg>`
    const drawn = svgInstances.rasterizeSvg(outline).data
    return {
      colors: [...svgInstances.rasterizeSvg(svg, { width: 4 }).data],
      mask: [...svgInstances.rasterizeSvg(symbols).data.filter((_, i) => i % 4 === 3)],
      dash: drawn[(2 * 24 + 6) * 4 + 3],
      dot: drawn[(11 * 24 + 11) * 4 + 3],
    }
  })
  expect(result.mask).toEqual([0, 0, 255, 255, 0, 0, 0, 0, 255, 255, 0, 0])
  expect(result.dash).toBeGreaterThan(245)
  expect(result.dot).toBe(255)
  expect(result.colors).toEqual([0, 0, 255, 68, 255, 0, 0, 68, 255, 0, 0, 68, 0, 0, 0, 0])
})
