import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'
import { monochromeYcgco, ycgco } from '../tests/avif-ycgco-fixtures.ts'
import { jpegxlIntensity200 } from '../tests/jpegxl-intensity-fixture.ts'
import { textFontFixture } from '../tests/text-font-fixture.ts'

declare const portable: typeof import('../src/browser.ts')
declare const avif: typeof import('../src/codec-entries/avif.ts')
declare const ico: typeof import('../src/codec-entries/ico.ts')
declare const jpegxl: typeof import('../src/codec-entries/jpegxl.ts')
declare const svg: typeof import('../src/svg/index.ts')
declare const fonts: typeof import('../src/text/index.ts')
declare const sources: typeof import('../tests/hostile-source.ts')

test('retains AVIF pixels while reading alpha from borrowed browser buffers', async ({ page }) => {
  await loadBundles(page, {
    portable: 'src/browser.ts',
    avif: 'src/codec-entries/avif.ts',
    sources: 'tests/hostile-source.ts',
  })
  const result = await page.evaluate(async () => {
    const images = portable.createImageLibrary([avif.avifCodec])
    const encoded = await images
      .fromRaw(Uint8Array.of(10, 20, 30, 40), { width: 1, height: 1, format: 'rgba8' })
      .avif({ lossless: 'rgb' })
      .toUint8Array()
    if (!avif.avifCodec.createDecoder) throw new Error('AVIF decoder unavailable')
    const decoder = await avif.avifCodec.createDecoder(
      new sources.HostileSource(encoded),
      portable.defaultImageLimits,
    )
    for await (const block of decoder.decode()) return [...block.data.subarray(0, 4)]
    return []
  })
  expect(result).toEqual([10, 20, 30, 40])
})

test('preserves RGB, YCgCo and partial icon alpha in browser codecs', async ({ page }) => {
  await loadBundles(page, {
    portable: 'src/browser.ts',
    avif: 'src/codec-entries/avif.ts',
    ico: 'src/codec-entries/ico.ts',
  })
  const result = await page.evaluate(
    async ({ file, mono }) => {
      const images = portable.createImageLibrary([avif.avifCodec, ico.icoCodec])
      const data = Uint8Array.from({ length: 67 * 3 * 4 }, (_, i) => (i * 47) & 255)
      const output = images
        .fromRaw(data, { width: 3, height: 67, format: 'rgba8' })
        .avif({ lossless: 'rgb' })
      const { chromaSubsampling, codecProfile } = await output.metadata()
      const encoded = await output.toUint8Array()
      const decoded = await (await images.open(encoded)).toRaw()
      const color = await (await images.open(Uint8Array.from(file))).toRaw()
      // A 1x1 32-bit DIB with alpha 40 and an AND mask that marks it transparent.
      const icon = new Uint8Array(70)
      icon.set([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 48, 0, 0, 0, 22])
      icon.set([40, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 32], 22)
      icon.set([30, 20, 10, 40, 128], 62)
      const pixel = await (await images.open(icon)).toRaw()
      const fields = new Uint8Array(86)
      fields.set(icon.subarray(0, 62))
      fields[14] = 64
      fields[22] = 56
      fields[38] = 3
      fields.set([0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255], 62)
      fields.set(icon.subarray(62), 78)
      const explicit = await (await images.open(fields)).toRaw()
      let rejected = false
      try {
        await (await images.open(Uint8Array.from(mono))).toRaw()
      } catch (error) {
        rejected =
          error instanceof Error && 'code' in error && error.code === 'UNSUPPORTED_OPERATION'
      }
      return [
        [chromaSubsampling, codecProfile],
        decoded.data.length === data.length && decoded.data.every((v, i) => v === data[i]),
        [...color.data.slice(0, 4)],
        [...pixel.data],
        [...explicit.data],
        rejected,
      ]
    },
    { file: Array.from(ycgco), mono: Array.from(monochromeYcgco) },
  )
  expect(result).toEqual([
    ['444', 1],
    true,
    [112, 16, 112, 255],
    [10, 20, 30, 40],
    [10, 20, 30, 40],
    true,
  ])
})

test('respects the intensity target when decoding sRGB XYB JPEG XL', async ({ page }) => {
  await loadBundles(page, {
    portable: 'src/browser.ts',
    jpegxl: 'src/codec-entries/jpegxl.ts',
  })
  const decoded = await page.evaluate(async (bytes) => {
    const images = portable.createImageLibrary([jpegxl.jpegxlCodec])
    const { width, height, format, data } = await (
      await images.open(Uint8Array.from(bytes))
    ).toRaw()
    return { width, height, format, data: Array.from(data) }
  }, Array.from(jpegxlIntensity200))
  expect(decoded).toMatchObject({ width: 8, height: 8, format: 'rgba8' })
  expect(decoded.data).toHaveLength(8 * 8 * 4)
  // libjxl rounds individual color samples within one level of this solid color.
  const expected = [72, 143, 213, 173]
  for (const [i, sample] of decoded.data.entries())
    expect(Math.abs(sample - Number(expected[i % 4]))).toBeLessThanOrEqual(i % 4 === 3 ? 0 : 1)
})

test('keeps gray levels when encoding Display P3 as 1000-nit JPEG XL grayscale', async ({
  page,
}) => {
  await loadBundles(page, {
    portable: 'src/browser.ts',
    jpegxl: 'src/codec-entries/jpegxl.ts',
  })
  const input = await readFile('tests/fixtures/jpegxl/m4-color/p3-8.jxl')
  const result = await page.evaluate(async (bytes) => {
    const images = portable.createImageLibrary([jpegxl.jpegxlCodec])
    const gray = (await images.open(Uint8Array.from(bytes))).grayscale()
    const expected = await gray.toRaw()
    const output = await gray
      .jpegxl({
        mode: 'lossy',
        effort: 1,
        distance: 0.25,
        toneMapping: {
          intensityTarget: 1000,
          minNits: 0,
          relativeToMaxDisplay: false,
          linearBelow: 0,
        },
      })
      .toUint8Array()
    const decoded = await (await images.open(output)).toRaw()
    return {
      format: decoded.format,
      actual: Array.from(decoded.data),
      expected: Array.from(expected.data),
    }
  }, Array.from(input))
  expect(result.format).toBe('gray8')
  expect(result.actual).toHaveLength(result.expected.length)
  for (const [i, sample] of result.expected.entries())
    expect(Math.abs(Number(result.actual[i]) - sample)).toBeLessThanOrEqual(1)
})

test('renders a fallback glyph inside an SVG clip', async ({ page }) => {
  await loadBundles(page, {
    svg: 'src/svg/index.ts',
    fonts: 'src/text/index.ts',
  })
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
    const metrics = fonts.measureText('XΩ', {
      font: secondary,
      size: 1,
      letterSpacing: 1,
      maxWidth: 1,
    })
    return [data.filter((v, i) => i % 4 === 3 && v === 255).length, metrics.lineCount]
  }, Array.from(textFontFixture()))
  expect(result).toEqual([32, 1])
})

test('includes offscreen SVG symbol geometry in a visible filter region', async ({ page }) => {
  await loadBundles(page, { svg: 'src/svg/index.ts' })
  const alpha = await page.evaluate(() => {
    const { data } = svg.rasterizeSvg(`<svg width="8" height="1">
      <filter id="half" x="0" width="50%"><feOffset/></filter>
      <symbol id="tile"><rect width="4" height="1"/></symbol>
      <g filter="url(#half)">
        <use href="#tile" x="1" width="4" height="1"/>
        <use href="#tile" x="10" width="4" height="1"/>
      </g></svg>`)
    return [...data.filter((_, i) => i % 4 === 3)]
  })
  expect(alpha).toEqual([0, 255, 255, 255, 255, 0, 0, 0])
})
