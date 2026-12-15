import { readFile } from 'node:fs/promises'
import { Jimp, loadFont as jimpFont, measureText as jimpWidth } from 'jimp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { fontStack, loadBitmapFont, loadFont, measureText } from '../src/text/index.ts'
import { textFontFixture } from './text-font-fixture.ts'

const lib = createImageLibrary([pngCodec])
const canvas = lib.create({ width: 100, height: 34 })
const singlePixel = {
  width: 1,
  height: 1,
  stride: 1,
  format: 'gray8',
  alpha: 'none',
  data: Uint8Array.of(255),
} as const

it('loads the Jimp XML atlas, matches native size advances and puts glyphs on the same pixels', async () => {
  const path =
    'node_modules/@jimp/plugin-print/fonts/open-sans/open-sans-16-black/open-sans-16-black'
  const [xml, reference, atlas] = await Promise.all([
    readFile(`${path}.fnt`, 'utf8'),
    jimpFont(`${path}.fnt`),
    lib.open(`${path}.png`),
  ])
  const pixels = await atlas.toRaw({ format: 'rgba8' })
  const font = loadBitmapFont(xml, [pixels])
  pixels.data.fill(0)
  const style = { font, size: 16, left: 2, top: 3 }
  const label = 'Hello'
  expect(measureText(label, style).width).toBe(jimpWidth(reference, label))
  const base = new Jimp({ width: 100, height: 34, color: 0 })
  base.print({ font: reference, x: 2, y: 3, text: label })
  const out = await canvas.text(label, style).toRaw()
  expect(Buffer.from(out.data).equals(base.bitmap.data)).toBe(true)
})

it('scales text BMFont masks and rejects out-of-bounds glyphs and packed pages', async () => {
  const descriptor =
    'info size=1\ncommon lineHeight=1 base=1 pages=1 packed=0\nchar id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1 page=0'
  const font = loadBitmapFont(descriptor, [singlePixel])
  const out = await canvas
    .text('AA', { font, size: 2, left: 0, top: 0, letterSpacing: 1, color: '#ffffff' })
    .toRaw()
  expect([out.data[3], out.data[7], out.data[11], out.data[15]]).toEqual([255, 255, 0, 255])
  expect(() => loadBitmapFont(descriptor.replace('width=1', 'width=3'), [singlePixel])).toThrow()
  expect(() => loadBitmapFont(descriptor.replace('packed=0', 'packed=1'), [singlePixel])).toThrow()
})

it('uses the first available glyph for measuring, wrapping and painting across fonts', async () => {
  const page = await lib
    .fromRaw(Uint8Array.of(255, 128), { width: 2, height: 1, format: 'gray8' })
    .toRaw()
  const header = 'info size=1\ncommon lineHeight=1 base=1 pages=1 packed=0\n'
  const glyph = (id: number, x: number, advance: number) =>
    `char id=${id} x=${x} y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=${advance} page=0\n`
  const primary = loadBitmapFont(header + glyph(65, 0, 1) + glyph(63, 1, 4), [page])
  const fallback = loadBitmapFont(
    `${header}${glyph(65, 1, 3)}${glyph(937, 1, 2)}kerning first=65 second=937 amount=-1`,
    [page],
  )
  const list = [primary, fallback]
  const font = fontStack(list)
  list.reverse()
  const style = { font, size: 1, left: 0, top: 0, letterSpacing: 1 }
  expect(measureText('AΩA', style).width).toBe(6)
  expect(measureText('AΩA', { ...style, maxWidth: 4 }).lineCount).toBe(2)
  expect(measureText('!', style).width).toBe(4)
  const pixels = await canvas.text('AΩA', style).toRaw()
  expect([pixels.data[3], pixels.data[11], pixels.data[23]]).toEqual([255, 128, 255])
  expect(() => fontStack([])).toThrow()
  expect(() => fontStack(Array.from({ length: 17 }, () => primary))).toThrow()
  expect(() => fontStack([font, primary])).toThrow()
})

it('adds no letter spacing after an unavailable bitmap glyph', async () => {
  const font = loadBitmapFont(
    'info size=1\ncommon lineHeight=1 base=1 pages=1\n' +
      'char id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1 page=0',
    [singlePixel],
  )
  const style = { font, size: 1, left: 0, top: 0, letterSpacing: 1, maxWidth: 1 }
  expect(measureText('ΩA', style)).toEqual(measureText('A', style))
  expect((await canvas.text('ΩA', style).toRaw()).data[3]).toBe(255)
})

it('keeps a kerned pair that fits exactly on one line at fractional scale', () => {
  const font = loadBitmapFont(
    'info size=11\ncommon lineHeight=11 base=11 pages=1\n' +
      'char id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=6 page=0\n' +
      'kerning first=65 second=65 amount=-1',
    [singlePixel],
  )
  const style = { font, size: 13 }
  expect(measureText('AA', style).width).toBe(13)
  expect(measureText('AA', { ...style, maxWidth: 13 }).lineCount).toBe(1)
})

it('fits fractional advances from different fonts without rounding up the line width', async () => {
  const page = await lib.create({ width: 24, height: 24, background: '#ffffff' }).toRaw()
  const fontFor = (id: number, size: number, advance: number) =>
    loadBitmapFont(
      `info size=${size}\ncommon lineHeight=${size} base=${size} pages=1\n` +
        `char id=${id} x=0 y=0 width=${advance} height=${size} xoffset=0 yoffset=0 xadvance=${advance} page=0`,
      [page],
    )
  const font = fontStack([fontFor(65, 12, 7), fontFor(66, 24, 22)])
  const style = { font, size: 10, left: 0, top: 0 }
  // 7 × 10 / 12 + 22 × 10 / 24 is exactly 15.
  const metrics = { width: 15, height: 10, boxWidth: 15, lineCount: 1 }
  expect(measureText('AB', style)).toEqual(metrics)
  expect(measureText('AB', { ...style, maxWidth: 15 })).toEqual(metrics)
  expect(measureText('AB', { ...style, size: 5, maxWidth: 7.5 }).lineCount).toBe(1)
  expect(measureText('AB', { ...style, maxWidth: 14.99999 }).lineCount).toBe(2)
  expect(measureText('AB', { ...style, letterSpacing: 0.00001 }).width).toBe(16)
  const longLine = 'A'.repeat(108) + 'B'.repeat(108)
  expect(measureText(longLine, { ...style, maxWidth: 1620 })).toMatchObject({
    width: 1620,
    lineCount: 1,
  })
  const image = lib.create({ width: 15, height: 10 })
  const pixels = await image.text('AB', { ...style, maxWidth: 15 }).toRaw()
  expect(pixels.data.at(-1)).toBe(255)
})

it('shares letter spacing across wrapping and rendering, and clips colored strokes and shadows', async () => {
  const font = loadFont(textFontFixture())
  const style = { font, size: 16, left: 3, top: 2, color: '#ff0000' } as const
  const width = measureText('AAA', style).width
  expect(measureText('AAA', { ...style, letterSpacing: 4 }).width).toBe(width + 8)
  expect(
    measureText('AAA', { ...style, maxWidth: width, letterSpacing: 4 }).lineCount,
  ).toBeGreaterThan(1)
  const out = await canvas
    .text('AAA', {
      ...style,
      stroke: { width: 1, color: '#00ff00' },
      shadow: { dx: 4, dy: 4, color: '#0000ff' },
    })
    .toRaw()
  for (const k of [0, 1, 2]) expect(out.data.some((v, i) => v === 255 && i % 4 === k)).toBe(true)
  expect(() => canvas.text('a', { ...style, letterSpacing: NaN })).toThrow()
  expect(() => canvas.text('a', { ...style, stroke: { width: 100, color: '#ffaa00' } })).toThrow()
})
