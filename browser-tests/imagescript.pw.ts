import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { ycgco } from '../tests/avif-ycgco-fixtures.ts'
import { textFontFixture } from '../tests/text-font-fixture.ts'

declare const portable: typeof import('../src/browser.ts')
declare const avif: typeof import('../src/codec-entries/avif.ts')
declare const ico: typeof import('../src/codec-entries/ico.ts')
declare const svg: typeof import('../src/svg/index.ts')
declare const fonts: typeof import('../src/text/index.ts')

test('preserves RGB, YCgCo and partial icon alpha in browser codecs', async ({ page }) => {
  for (const [entry, globalName] of [
    ['src/browser.ts', 'portable'],
    ['src/codec-entries/avif.ts', 'avif'],
    ['src/codec-entries/ico.ts', 'ico'],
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
  const result = await page.evaluate(async (file) => {
    const images = portable.createImageLibrary([avif.avifCodec, ico.icoCodec])
    const data = Uint8Array.from({ length: 67 * 3 * 4 }, (_, i) => (i * 47) & 255)
    const encoded = await images
      .fromRaw(data, { width: 3, height: 67, format: 'rgba8' })
      .avif({ lossless: 'rgb' })
      .toUint8Array()
    const decoded = await (await images.open(encoded)).toRaw()
    const color = await (await images.open(Uint8Array.from(file))).toRaw()
    // A 1x1 32-bit DIB with alpha 40 and an AND mask that marks it transparent.
    const icon = new Uint8Array(70)
    icon.set([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 48, 0, 0, 0, 22])
    icon.set([40, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 32], 22)
    icon.set([30, 20, 10, 40, 128], 62)
    const pixel = await (await images.open(icon)).toRaw()
    return [
      decoded.data.length === data.length && decoded.data.every((v, i) => v === data[i]),
      [...color.data.slice(0, 4)],
      [...pixel.data],
    ]
  }, Array.from(ycgco))
  expect(result).toEqual([true, [112, 16, 112, 255], [10, 20, 30, 40]])
})

test('renders a fallback glyph inside an SVG clip', async ({ page }) => {
  for (const [entry, globalName] of [
    ['src/svg/index.ts', 'svg'],
    ['src/text/index.ts', 'fonts'],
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
  const result = await page.evaluate((file) => {
    const primary = fonts.loadFont(Uint8Array.from(file))
    const secondary = fonts.loadBitmapFont(
      'info size=1\ncommon lineHeight=1 base=1 pages=1 packed=0\nchar id=937 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1 page=0',
      [
        {
          format: 'gray8',
          width: 1,
          height: 1,
          stride: 1,
          alpha: 'none',
          data: Uint8Array.of(255),
        },
      ],
    )
    const font = fonts.fontStack([primary, secondary])
    const { data } = svg.rasterizeSvg(
      '<svg width="8" height="8"><defs><clipPath id="left"><rect width="4" height="8"/></clipPath></defs><text y="8" font-size="8" clip-path="url(#left)">Ω</text></svg>',
      { font },
    )
    return data.filter((v, i) => i % 4 === 3 && v === 255).length
  }, Array.from(textFontFixture()))
  expect(result).toBe(32)
})
