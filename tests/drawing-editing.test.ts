import sharp from 'sharp'
import { expect, it } from 'vitest'
import {
  ellipse,
  line,
  linearGradient,
  path,
  polygon,
  radialGradient,
  rectangle,
} from '../src/drawing.ts'
import { createImageLibrary } from '../src/index.ts'
import { floodFill, getPixelColor } from '../src/rgba.ts'
import { rasterizeSvg } from '../src/svg/index.ts'
import { loadBitmapFont } from '../src/text/index.ts'

const images = createImageLibrary([])
const box = { x: 2, y: 2, width: 6, height: 6 }
const canvas = images.create({ width: 10, height: 10 })
const stops = [
  { offset: 0, color: 'red' },
  { offset: 1, color: 'blue' },
]
const gradient = linearGradient({ x: 0, y: 0 }, { x: 10, y: 0 }, stops)
const radial = radialGradient({ x: 5.5, y: 5.5 }, 4, stops)
it('colors clipped shapes with a canvas gradient including stop alpha', async () => {
  const image = await canvas.composite(rectangle({ ...box, x: -1, width: 15 }, gradient)).toRaw()
  expect(getPixelColor(image, 0, 2)).toBe(0xf2000dff)
  expect(getPixelColor(image, 9, 2)).toBe(0x0d00f2ff)
  const circle = await canvas.composite(ellipse(box, radial)).toRaw()
  expect(getPixelColor(circle, 5, 5)).toBe(0xff0000ff)
  const fade = linearGradient({ x: 0, y: 0 }, { x: 10, y: 0 }, [
    { offset: 0, color: '#ff000000' },
    { offset: 1, color: 'red' },
  ])
  const row = await canvas.composite(line({ x: 0, y: 0 }, { x: 9, y: 0 }, fade)).toRaw()
  expect(row.data[3]).toBe(13)
  expect(row.data[39]).toBe(242)
  expect(() => radialGradient(box, 0, stops)).toThrow()
  expect(() => linearGradient(box, box, stops)).toThrow()
  expect(() => linearGradient(box, { x: 2, y: 3 }, [...stops].reverse())).toThrow()
})
it('keeps hard stops at the same pixel when rescaling linear and radial gradients', () => {
  const origin = { x: 0, y: 0.5 }
  const expected = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 128, 0, 0, 255, 128)
  for (const radius of [3, 15]) {
    const offset = 1.5 / radius
    const colors = [
      { offset, color: 'red' },
      { offset, color: '#0000ff80' },
    ]
    for (const fill of [
      linearGradient(origin, { x: radius, y: 0.5 }, colors),
      radialGradient(origin, radius, colors),
    ]) {
      const row = new Uint8Array(12).fill(255)
      fill.paint(row, 0, 0)
      expect(row).toEqual(expected)
    }
  }
  // An off-center SVG focal point uses a separate distance calculation.
  const rendered = rasterizeSvg(`<svg width="3" height="1">
    <defs><radialGradient id="g" gradientUnits="userSpaceOnUse"
      cx="3" cy=".5" r="12" fx="0" fy=".5">
      <stop offset="10%" stop-color="red"/>
      <stop offset="10%" stop-color="blue" stop-opacity=".5"/>
    </radialGradient></defs>
    <rect width="3" height="1" fill="url(#g)"/></svg>`)
  expect(rendered.data).toEqual(expected)
})
it('keeps a hard stop at the pixel center when the origin is fractional', () => {
  const colors = [
    { offset: 0.1, color: 'red' },
    { offset: 0.1, color: 'blue' },
  ]
  // All three edges fall at x = 0.5. The division (0.5 - 0.2) / 3
  // rounds just below 0.1.
  const origin = { x: 0.2, y: 0.5 }
  for (const fill of [
    linearGradient({ x: 0, y: 0.5 }, { x: 5, y: 0.5 }, colors),
    linearGradient(origin, { x: 3.2, y: 0.5 }, colors),
    radialGradient(origin, 3, colors),
  ]) {
    const row = new Uint8Array(4).fill(255)
    fill.paint(row, 0, 0)
    expect([...row]).toEqual([0, 0, 255, 255])
  }
})
it('keeps both edges of a stripe narrower than one gradient lookup interval', () => {
  const stripe = linearGradient({ x: 0, y: 0 }, { x: 10000, y: 0 }, [
    { offset: 0.09998, color: 'red' },
    { offset: 0.09998, color: 'blue' },
    { offset: 0.10007, color: 'blue' },
    { offset: 0.10007, color: 'red' },
  ])
  const row = new Uint8Array(12).fill(127)
  stripe.paint(row, 999, 0)
  expect([...row]).toEqual([255, 0, 0, 127, 0, 0, 255, 127, 255, 0, 0, 127])
})
it.each([1, 65])('rounds fill coverage only once for alpha %i', async (alpha) => {
  const color = `#ff0000${alpha.toString(16).padStart(2, '0')}`
  const circle = await canvas.composite(ellipse(box, color)).toRaw()
  const area = await canvas.composite(path('M2.5 2H8V8H2.5Z', color)).toRaw()
  expect(getPixelColor(circle, 5, 5) & 255).toBe(alpha)
  expect(getPixelColor(area, 5, 5) & 255).toBe(alpha)
  expect(getPixelColor(area, 2, 5) & 255).toBe(Math.round(alpha / 2))
})
it('fills a compound quadratic path, respecting holes and canvas offsets', async () => {
  const shape = path('M0 0 H8 V8 H0 Z M2 2 V6 H6 Q6 2 6 2 Z', gradient)
  const result = await canvas.composite(shape, { left: 1, top: 1 }).toRaw()
  expect(result.data[3]).toBe(0)
  expect(getPixelColor(result, 1, 1) & 255).toBe(255)
  expect(getPixelColor(result, 4, 4) & 255).toBe(0)
  expect(() => path('M0 0 A2 3 4 5', 'red')).toThrow()
})
it('supports open paths, closed polygons and rectangular and elliptical outlines', async () => {
  const square = [
    { x: 2, y: 2 },
    { x: 8, y: 2 },
    { x: 8, y: 8 },
    { x: 2, y: 8 },
  ]
  for (const layer of [
    rectangle(box, 'red', 2),
    polygon(square, 'red', 2),
    ellipse(box, 'red', 2),
    path('M2 2h6v6H2Z', 'red', 2),
  ]) {
    const out = await canvas.composite(layer).toRaw()
    expect(getPixelColor(out, 5, 2)).toBe(0xff0000ff)
    expect(getPixelColor(out, 5, 5)).toBe(0)
    expect(getPixelColor(out, 0, 2)).toBe(0)
  }
  const open = await canvas.composite(path('M2 2h6v6', 'red', 2)).toRaw()
  expect(getPixelColor(open, 5, 5)).toBe(0)
  expect(getPixelColor(open, 8, 2)).toBe(0xff0000ff)
})
it('colors glyph masks with and without text effects', async () => {
  const page = await images
    .fromRaw(Uint8Array.of(255), { width: 1, height: 1, format: 'gray8' })
    .toRaw()
  const font = loadBitmapFont(
    'info size=1\ncommon lineHeight=1 base=1 pages=1\nchar id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1 page=0',
    [page],
  )
  const style = { font, size: 5, top: 0, left: 0, gradient }
  for (const text of [style, { ...style, stroke: { width: 1, color: '#000000' as const } }]) {
    const out = await canvas.text('AA', text).toRaw()
    expect(getPixelColor(out, 0, 2)).toBe(0xf2000dff)
    expect(getPixelColor(out, 9, 2)).toBe(0x0d00f2ff)
  }
  expect(() => canvas.text('A', { ...style, color: '#000000' })).toThrow()
})
it('fills a four-connected region on a padded view, with tolerance and atomic memory failures', () => {
  const data = new Uint8Array(48).fill(25)
  const image = {
    width: 3,
    height: 3,
    stride: 16,
    format: 'rgba8' as const,
    alpha: 'straight' as const,
    data,
  }
  data[0] = 24
  for (const p of [4, 20, 36]) data[p] = 255
  const original = data.slice()
  expect(() => floodFill(image, 0, 0, 0, { maxWorkingBytes: 1 })).toThrow()
  expect(data).toEqual(original)
  expect(floodFill(image, 0, 0, 0, { tolerance: 1 })).toBe(image)
  expect(getPixelColor(image, 0, 2)).toBe(0)
  expect(getPixelColor(image, 2, 2)).toBe(0x19191919)
  expect(data[15]).toBe(25)
  expect(() => floodFill(image, -1, 0, 0)).toThrow()
})
const svg = (body: string) =>
  `<svg width="10" height="10" xmlns="http://www.w3.org/2000/svg">${body}</svg>`
it('joins the first stroke corner even when a closed path repeats its start', async () => {
  const render = (d: string) =>
    rasterizeSvg(svg(`<path d="${d}" stroke="red" stroke-width="2" fill="none"/>`))
  const expected = render('M2 2H8V8H2Z')
  expect(getPixelColor(expected, 1, 1)).toBe(0xff0000ff)
  for (const d of ['M2 2H8V8H2V2Z', 'M2 2H8V8H2V2L2 2Z']) {
    expect(render(d).data).toEqual(expected.data)
    expect((await canvas.composite(path(d, 'red', 2)).toRaw()).data).toEqual(expected.data)
  }
  expect(getPixelColor(render('M2 2H8V8H2V2'), 1, 1)).toBe(0)
})
it.each([
  '<rect x="2" y="2" width="6" height="6" stroke="red" stroke-width="2" fill="none"/>',
  '<path d="M2 2H8V8" stroke="blue" stroke-width="2" fill="none"/>',
  '<line x1="0" x2="10" y1="3" y2="3" stroke="red" stroke-width="2"/>',
  '<defs><linearGradient id="a"><stop offset="0%" stop-color="red"/><stop offset="100%" stop-color="blue"/></linearGradient></defs><rect width="10" height="10" fill="url(#a)"/>',
  '<defs><radialGradient id="a"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient></defs><rect width="10" height="10" fill="url(#a)"/>',
])('renders SVG with Sharp-compatible straight pixels for %s', async (body) => {
  const source = svg(body)
  const expected = await sharp(Buffer.from(source)).ensureAlpha().raw().toBuffer()
  const actual = rasterizeSvg(source)
  expect(
    Math.max(...actual.data.map((v, i) => Math.abs(v - Number(expected[i])))),
  ).toBeLessThanOrEqual(1)
})
it('rejects unsupported paint servers, external resources and invalid strokes', () => {
  for (const body of [
    '<defs><linearGradient id="g" href="http://example.com"/></defs>',
    '<defs><script/></defs>',
    '<rect fill="url(#missing)"/>',
    '<path stroke-width="-1"/>',
    '<path d="M0 0 H4" stroke="red" transform="scale(2,1)"/>',
  ])
    expect(() => rasterizeSvg(svg(body))).toThrow()
})
