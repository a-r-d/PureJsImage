import sharp from 'sharp'
import { expect, it } from 'vitest'
import { rasterizeSvg } from '../src/svg/index.ts'

function image(children: string) {
  return rasterizeSvg(`<svg width="4" height="1">${children}</svg>`).data
}

it('normalizes none in paint attributes just as in CSS declarations', () => {
  const attributes = image(`<g fill="NONE" stroke="NoNe"><rect width="4" height="1"/></g>`)
  expect(attributes).toEqual(image('<rect width="4" height="1" style="fill:NONE;stroke:NoNe"/>'))
  expect(attributes.some(Boolean)).toBe(false)
})

it('keeps ordinary element IDs available independently of the definition limit', () => {
  const rects = Array.from({ length: 129 }, (_, i) => `<rect id="r${i}" width="1" height="1"/>`)
  const symbols = Array.from({ length: 128 }, (_, i) => `<symbol id="s${i}"/>`).join('')
  const pixels = image(`${symbols}${rects.join('')}<use x="3" href="#r128"/>`)
  expect(pixels[15]).toBe(255)
  expect(() => image(`${symbols}<linearGradient id="extra"><stop/></linearGradient>`)).toThrowError(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  )
})

it('applies child selectors, first-child and source order over presentation attributes', async () => {
  const xml = `<svg width="4" height="1" xmlns="http://www.w3.org/2000/svg">
    <style>
      /* Background */
      rect { fill: black }
      .frost, .tint { fill: red; }
      g.cards > rect:first-child { fill: #f4f4f4 }
      rect.tall.frost { fill: #3388ff }
      .tint { fill: #772244 }
    </style>
    <g class="cards">
      <rect class="tint" width="1" height="1"/>
      <rect class="tint" x="1" width="1" height="1"/>
      <rect class="frost tall" x="2" width="1" height="1" fill="green"/>
    </g>
    <g><rect class="tint" x="3" width="1" height="1"/></g>
  </svg>`
  const actual = rasterizeSvg(xml).data
  const expected = await sharp(Buffer.from(xml)).ensureAlpha().raw().toBuffer()
  expect([...actual]).toEqual([...expected])
  expect([...actual.slice(0, 4)]).toEqual([244, 244, 244, 255])
})

it('resolves specificity and importance separately for each property, including inline styles', () => {
  const pixels = image(`
    <rect width="1" height="1" id="logo" class="icon"/>
    <style>
      #logo { fill: blue }
      rect.icon { fill: red }
      .hot { fill: green !important; fill-opacity: 50% }
    </style>
    <rect x="1" width="1" height="1" class="icon" style="fill:red; FILL: rebeccapurple"/>
    <rect x="2" width="1" height="1" class="icon hot" style="fill: blue; fill-opacity: 1"/>
    <rect x="3" width="1" height="1" class="hot" style="fill:yellow !important; fill:blue"/>
  `)
  expect([...pixels]).toEqual([0, 0, 255, 255, 102, 51, 153, 255, 0, 128, 0, 255, 255, 255, 0, 128])
})

it('supports style blocks in defs, local paint URLs and inherited colors', () => {
  const pixels = image(`
    <defs>
      <style>
        .ink { fill: url( '#paint' ); clip-path: url(#left) }
        .gold { stop-color: gold }
      </style>
      <linearGradient id="paint"><stop class="gold"/><stop offset="1" style="stop-color:gold"/></linearGradient>
      <clipPath id="left"><rect width="2" height="1"/></clipPath>
    </defs>
    <rect width="4" height="1" class="ink"/>
    <g style="color:rgb(0, 128, 255); fill: currentColor">
      <rect x="3" width="1" height="1" fill="red" style="fill: /* use parent */ inherit"/>
    </g>
  `)
  expect([...pixels]).toEqual([255, 215, 0, 255, 255, 215, 0, 255, 0, 0, 0, 0, 0, 128, 255, 255])
})

it('rejects external URLs, scripts, unsupported selectors and malformed CSS even if the rule would not match', () => {
  for (const source of [
    '<style>.absent { fill: url(https://example.org/icon.svg#fill) }</style>',
    '<style>rect { stroke:url(data:image/png;base64,AAAA) }</style>',
    '<style>@import "palette.css";</style>',
    '<style>#unused { fill: var(--danger) }</style>',
    '<style>g ~ rect {fill:red}</style>',
    '<style>rect:hover { fill:yellow }</style>',
    '<style>rect { fill:blue </style>',
    '<style>/* unfinished</style>',
    '<rect style="fill: url(javascript:alert(1)); fill: red"/>',
    '<rect fill="url(https://example.org/x)" style="fill: red"/>',
    '<rect style="onclick: run"/>',
  ])
    expect(() => image(source)).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
    )
})

it('bounds styles across blocks, selector lists and individual declarations', () => {
  for (const source of [
    `<style>/*${'c'.repeat(65536)}*/</style>`,
    `<style>${'.x,'.repeat(256)}rect { fill: red }</style>`,
    `<style>${'.x'.repeat(17)} { fill: red }</style>`,
    `<rect style="${'fill:red;'.repeat(33)}"/>`,
    `<style>rect { fill:${'a'.repeat(257)} }</style>`,
  ])
    expect(() => image(source)).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
})

it('resolves inherited presentation attributes, root selectors and currentColor on stops', () => {
  const data = image(`<style>svg:first-child {color:red} * {stroke:none}</style>
    <linearGradient id="g"><stop id="origin" stop-color="currentColor"/></linearGradient>
    <rect width="1" height="1" fill="url(#g)"/>
    <g fill="blue"><rect x="1" width="1" height="1" fill="inherit"/></g>
    <rect x="2" width="1" height="1" style="fill:rgb(0,
    255, 0)"/>
    <rect x="3" width="1" height="1" color="currentColor" fill="currentColor"/>`)
  expect([...data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255])
})
