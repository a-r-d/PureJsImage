import { expect, it } from 'vitest'
import { colorToAlpha } from '../src/filters.ts'
import { createImageLibrary } from '../src/index.ts'
import { blendMode, rawOverlay } from '../src/rgba.ts'
import { rasterizeSvg } from '../src/svg/index.ts'

const images = createImageLibrary([])

it('keeps a filtered group’s bounds when repeated shapes become nested symbols', () => {
  const render = (body: string) =>
    rasterizeSvg(`<svg width="12" height="4">
      <filter id="half" x="0" width="50%"><feOffset/></filter>
      <symbol id="dot" viewBox="0 0 2 2"><rect width="2" height="2" fill="red"/></symbol>
      <symbol id="tile"><use href="#dot" width="4" height="4"/></symbol>
      <g filter="url(#half)">${body}</g></svg>`)
  // The second instance lies beyond the canvas. Its geometry still determines
  // where the first half of the group ends, so the visible tile stays intact.
  const expected = render(`<rect x="2" width="4" height="4" fill="red"/>
    <rect x="14" width="4" height="4" fill="red"/>`)
  expect(expected.data[5 * 4]).toBe(255)
  expect(
    render(`<use x="2" href="#tile" width="4" height="4"/>
    <use x="14" href="#tile" width="4" height="4"/>`),
  ).toEqual(expected)
})

it('measures clipped symbols without painting their overflow or allocating their effects', () => {
  const render = (content: string) =>
    rasterizeSvg(
      `<svg width="8" height="4">
        <filter id="identity"><feOffset/></filter>
        <symbol id="hidden">${content}</symbol>
        <g filter="url(#identity)">
          <rect x="4" width="2" height="4"/>
          <use href="#hidden" x="10" width="4" height="4"/>
        </g></svg>`,
      { limits: { maxDecodedBytes: 2 * 8 * 4 * 4 } },
    )
  const overflow = '<rect x="-10" width="2" height="4" fill="red"/>'
  expect(render(overflow)).toEqual(render(''))
  expect(render(`<g opacity=".5">${overflow}</g>`)).toEqual(render(''))
  expect(() => render('<use href="#hidden"/>')).toThrow(/Circular SVG reference/)
})

it('restores opaque edge colors when compositing a cutout over its original background', async () => {
  const size = { width: 5, height: 2 }
  const data = Uint8Array.from({ length: 40 }, (_, i) => (i % 4 === 3 ? 255 : (i * 71) % 256))
  data.set([255, 255, 255, 255, 255, 254, 254, 255, 127, 127, 255, 255])
  const original = images.fromRaw(data, { ...size, format: 'rgba8' })
  const cutout = await original.filter(colorToAlpha()).toRaw()
  expect([...cutout.data.slice(0, 8)]).toEqual([255, 255, 255, 0, 255, 0, 0, 1])
  const background = images.create({ ...size, background: '#ffffff' })
  expect((await background.composite(rawOverlay(cutout)).toRaw()).data).toEqual(data)
})

it('composites overlapping views of the same bytes like separate images', async () => {
  const data = Uint8Array.from({ length: 4 * 5 * 3 }, (_, i) => (i * 99) % 256)
  const base = images.fromRaw(data, { width: 5, height: 3, format: 'rgba8', ownership: 'borrow' })
  const region = { x: 0, y: 0, width: 4, height: 2 }
  const copy = await base.crop(region).toRaw()
  const view = { ...copy, format: 'rgba8' as const, data, stride: 5 * 4 }
  const options = { left: 1, top: 1, blend: blendMode('screen') }
  const expected = await base.composite(rawOverlay(copy), options).toRaw()
  expect(await base.composite(rawOverlay(view), options).toRaw()).toEqual(expected)
  expect(await base.crop(region).toRaw()).toEqual(copy)
})
