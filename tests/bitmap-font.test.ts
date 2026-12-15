import { readFile } from 'node:fs/promises'
import { Jimp, loadFont as jimpFont, measureText as jimpWidth } from 'jimp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { fontStack, loadBitmapFont, loadFont, measureText } from '../src/text/index.ts'
import { textFontFixture } from './text-font-fixture.ts'

const lib = createImageLibrary([pngCodec])
const canvas = lib.create({ width: 100, height: 34 })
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
  const page = await lib
    .fromRaw(Uint8Array.of(255), { width: 1, height: 1, format: 'gray8' })
    .toRaw()
  const descriptor =
    'info size=1\ncommon lineHeight=1 base=1 pages=1 packed=0\nchar id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1 page=0'
  const font = loadBitmapFont(descriptor, [page])
  const out = await canvas
    .text('AA', { font, size: 2, left: 0, top: 0, letterSpacing: 1, color: '#ffffff' })
    .toRaw()
  expect([out.data[3], out.data[7], out.data[11], out.data[15]]).toEqual([255, 255, 0, 255])
  expect(() => loadBitmapFont(descriptor.replace('width=1', 'width=3'), [page])).toThrow()
  expect(() => loadBitmapFont(descriptor.replace('packed=0', 'packed=1'), [page])).toThrow()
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
    header + glyph(65, 1, 3) + glyph(937, 1, 2) + 'kerning first=65 second=937 amount=-1',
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

const singlePixel = {
  format: 'gray8',
  width: 1,
  height: 1,
  stride: 1,
  alpha: 'none',
  data: Uint8Array.of(255),
} as const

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
