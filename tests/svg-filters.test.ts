import sharp from 'sharp'
import { expect, it } from 'vitest'
import { rasterizeSvg } from '../src/svg/index.ts'
import { loadFont } from '../src/text/index.ts'
import { textFontFixture } from './text-font-fixture.ts'

const region = 'filterUnits="userSpaceOnUse" x="0" y="0" width="48" height="32"'
const red = '<rect x="8" y="8" width="20" height="12" fill="red"/>'
function scene(nodes: string, shape = red, attributes = region) {
  return `<svg width="48" height="32"><defs><filter id="f" ${attributes}>${nodes}</filter></defs>
  <g filter="url(#f)">${shape}</g></svg>`
}
function pixel(data: Uint8Array, x: number, y: number) {
  const i = 4 * (48 * y + x)
  return [...data.subarray(i, i + 4)]
}

it.each([
  '<feOffset dx="2" dy="-3"/>',
  '<feOffset dx="-6" dy="3" result="first"/><feOffset in="first" dx="1"/>',
  '<feDropShadow dx="3" dy="2" stdDeviation="0" flood-color="blue" flood-opacity=".5"/>',
])('matches Sharp on an isolated SVG layer using %s', async (nodes) => {
  const input = scene(nodes)
  const expected = await sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer()
  expect(Buffer.from(rasterizeSvg(input).data)).toEqual(expected)
})

it('blurs a single pixel with Gaussian weights while retaining its straight color', () => {
  const point = '<rect x="12" y="9" width="1" height="1" fill="#6030ff"/>'
  const { data } = rasterizeSvg(
    scene('<feGaussianBlur in="SourceGraphic" stdDeviation="1"/>', point),
  )
  // Separable sigma 1 kernels truncated at 3 sigma have weights 0.39905 and 0.24204.
  expect(pixel(data, 12, 9)).toEqual([96, 48, 255, 41])
  expect(pixel(data, 11, 9)).toEqual([96, 48, 255, 25])
  expect(pixel(data, 12, 10)).toEqual([96, 48, 255, 25])
  expect(pixel(data, 7, 9)).toEqual([0, 0, 0, 0])
  const shadow = rasterizeSvg(
    scene('<feDropShadow dx="6" dy="1" stdDeviation="1" flood-color="blue"/>', point),
  ).data
  expect(pixel(shadow, 12, 9)).toEqual([96, 48, 255, 255])
  expect(pixel(shadow, 18, 10)).toEqual([0, 0, 255, 41])
})

it('uses linear light by default and respects explicit sRGB for the filter or primitive', () => {
  const shape = `${red}<rect x="28" y="8" width="10" height="12" fill="blue"/>`
  const attrs = 'color-interpolation-filters="sRGB"'
  const blur = '<feGaussianBlur stdDeviation="1,0"/>'
  const linear = rasterizeSvg(scene(blur, shape)).data
  const encoded = rasterizeSvg(scene(blur, shape, `${region} ${attrs}`)).data
  expect(pixel(linear, 27, 8)).toEqual([218, 0, 149, 255])
  expect(pixel(encoded, 27, 8)).toEqual([178, 0, 77, 255])
  expect(rasterizeSvg(scene(`<feGaussianBlur ${attrs} stdDeviation="1 0"/>`, shape)).data).toEqual(
    encoded,
  )
  expect(pixel(linear, 27, 7)).toEqual([0, 0, 0, 0])
})

it('scales displacements, clips output to the filter region and leaves other layers alone', () => {
  const input = `<svg width="48" height="32" viewBox="0 0 24 16">
    <defs><filter id="f" x="0%" y="0%" width="100%" height="100%"><feOffset dx="1"/></filter></defs>
    <rect width="24" height="16" fill="blue"/>
    <rect x="4" y="4" width="4" height="4" fill="red" filter="url(#f)"/>
    </svg>`
  const { data } = rasterizeSvg(input)
  expect(pixel(data, 9, 10)).toEqual([0, 0, 255, 255])
  expect(pixel(data, 10, 10)).toEqual([255, 0, 0, 255])
  expect(pixel(data, 16, 10)).toEqual([0, 0, 255, 255])
  expect(rasterizeSvg(scene('<feOffset dx="49"/>')).data.some(Boolean)).toBe(false)
  const alpha = rasterizeSvg(scene('<feOffset dx="-2" dy="1" in="SourceAlpha"/>')).data
  expect(pixel(alpha, 6, 9)).toEqual([0, 0, 0, 255])
  expect(pixel(alpha, 6, 8)).toEqual([0, 0, 0, 0])
})

it.each([
  '<rect x="8" y="8" width="20" height="12" stroke="blue" stroke-width="6" fill="red"/>',
  '<rect x="-8" y="8" width="20" height="12" fill="red"/>',
  '<rect x="8" y="8" width="4" height="12" fill="red"/><rect x="18" y="8" width="2" height="12" fill="none"/>',
  '<line x1="4" y1="6" x2="14" y2="6" stroke="blue" stroke-width="6"/>',
])('clips object-relative filters to the original geometry of %s', async (body) => {
  const input = scene('<feOffset/>', body, 'x="0%" y="0%" width="50%" height="100%"')
  const expected = await sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer()
  expect(Buffer.from(rasterizeSvg(input).data)).toEqual(expected)
})

it('transforms object-relative filter regions from the filtered group’s coordinate space', async () => {
  const input = scene(
    '<feOffset/>',
    '<rect x="1" y="2" width="10" height="4" fill="red" stroke="blue" stroke-width="4"/>',
    'x="0" y="0" width=".5" height="1"',
  ).replace('<g ', '<g transform="translate(20 5) rotate(90)" ')
  const expected = await sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer()
  expect(Buffer.from(rasterizeSvg(input).data)).toEqual(expected)
})

it('clips rotated filter corners before and between offsets', () => {
  const render = (nodes: string) =>
    rasterizeSvg(
      scene(
        nodes,
        '<rect x="-4" y="-4" width="8" height="8" stroke="blue" stroke-width="8"/>',
        'x="0" y="0" width="1" height="1"',
      ).replace('<g ', '<g transform="matrix(1 1 -1 1 12 12)" '),
    ).data
  const identity = render('<feOffset/>')
  expect(pixel(identity, 5, 5)[3]).toBe(0)
  expect(pixel(identity, 15, 15)[3]).toBe(255)
  expect(render('<feOffset/><feOffset/>')).toEqual(identity)
  const shifted = render('<feOffset dx="2"/><feOffset dx="-2"/>')
  expect(pixel(shifted, 15, 15)[3]).toBe(0)
  expect(pixel(shifted, 12, 12)[3]).toBe(255)
})

it('discards object-relative filter regions beyond each canvas edge', () => {
  for (const position of ['x="-3"', 'x="3"', 'y="-3"', 'y="3"']) {
    const input = scene('<feOffset dx="1"/>', red, position)
    expect(rasterizeSvg(input).data.some(Boolean)).toBe(false)
  }
})

it('keeps a user-space mask independent of a text filter’s painted bounds', () => {
  const input = `<svg width="48" height="32">
    <filter id="f"><feOffset/></filter>
    <mask id="m" maskUnits="userSpaceOnUse" x="8" y="0" width="3" height="32">
      <rect width="48" height="32" fill="white"/>
    </mask>
    <g mask="url(#m)" filter="url(#f)"><text x="8" y="20" font-size="12">A</text></g>
  </svg>`
  const options = { font: loadFont(textFontFixture()) }
  const result = rasterizeSvg(input, options)
  expect(pixel(result.data, 10, 18)[3]).toBe(255)
  expect(pixel(result.data, 11, 18)[3]).toBe(0)
  expect(result).toEqual(rasterizeSvg(input.replace(' filter="url(#f)"', ''), options))
})

it('rejects unsupported filter graphs, unsafe work sizes, and invalid input', () => {
  for (const node of [
    '<feImage href="https://example.org/asset"/>',
    '<feOffset dx=".25"/>',
    '<feOffset in="other"/>',
    '<feGaussianBlur edgeMode="wrap"/>',
    '<feOffset><animate/></feOffset>',
  ]) {
    expect(() => rasterizeSvg(scene(node))).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
    )
  }
  expect(() =>
    rasterizeSvg(scene('<feOffset/>', red, 'primitiveUnits="objectBoundingBox"')),
  ).toThrow()
  for (const sigma of ['-1', 'NaN', '1 2 3'])
    expect(() => rasterizeSvg(scene(`<feGaussianBlur stdDeviation="${sigma}"/>`))).toThrow()
  for (const node of ['<feGaussianBlur stdDeviation="33"/>', '<feOffset/>'.repeat(17)])
    expect(() => rasterizeSvg(scene(node))).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    )
  const excessive = scene('<feGaussianBlur stdDeviation="32"/>').replaceAll(
    'width="48" height="32"',
    'width="512" height="512"',
  )
  expect(() => rasterizeSvg(excessive)).toThrowError(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  )
})

it('clips the input before offsetting and avoids unused blur scratch space', async () => {
  const xml = scene(
    '<feOffset dx="4"/>',
    '<rect width="6" height="8" fill="red"/>',
    'filterUnits="userSpaceOnUse" x="4" y="0" width="8" height="8"',
  )
  const expected = await sharp(Buffer.from(xml)).ensureAlpha().raw().toBuffer()
  const { data } = rasterizeSvg(xml, { limits: { maxDecodedBytes: 2 * 48 * 32 * 4 } })
  expect(Buffer.from(data)).toEqual(expected)
  expect(pixel(data, 4, 0)).toEqual([0, 0, 0, 0])
  expect(pixel(data, 8, 0)).toEqual([255, 0, 0, 255])
})

it('keeps whole-pixel offsets exact after a quarter turn', () => {
  const xml = `<svg width="8" height="8"><filter id="f" x="-100%" y="-100%" width="300%" height="300%">
    <feOffset dy="1"/></filter>
    <rect transform="rotate(90 4 4)" width="2" height="2" filter="url(#f)"/></svg>`
  const { data } = rasterizeSvg(xml)
  expect(data[5 * 4 + 3]).toBe(255)
  expect(data[7 * 4 + 3]).toBe(0)
})

it('retains offscreen source and intermediate pixels inside a bounded filter region', () => {
  const xml = `<svg width="8" height="4">
    <filter id="f" filterUnits="userSpaceOnUse" x="-4" y="0" width="12" height="4">
      <feOffset dx="-4"/><feOffset dx="4"/>
    </filter><rect width="4" height="4" filter="url(#f)"/></svg>`
  const expected = rasterizeSvg('<svg width="8" height="4"><rect width="4" height="4"/></svg>')
  const maxDecodedBytes = (8 * 4 + 12 * 4) * 4
  expect(rasterizeSvg(xml, { limits: { maxDecodedBytes } })).toEqual(expected)
  const source = xml.replace('<feOffset dx="-4"/>', '').replace('<rect ', '<rect x="-4" ')
  expect(rasterizeSvg(source)).toEqual(expected)
  expect(() =>
    rasterizeSvg(xml, { limits: { maxDecodedBytes: maxDecodedBytes - 1 } }),
  ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
  for (const width of [65537, 1e20])
    expect(() => rasterizeSvg(xml.replace('width="12"', `width="${width}"`))).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    )
})

it('maps a translated filter back through the symbol viewport and clip', () => {
  const xml = `<svg width="12" height="8">
    <filter id="f" filterUnits="userSpaceOnUse" x="1" y="-3" width="7" height="9">
      <feOffset dy="-3"/><feOffset dy="3"/>
    </filter>
    <clipPath id="c"><rect x="2" width="5" height="5"/></clipPath>
    <symbol id="tile" filter="url(#f)" clip-path="url(#c)">
      <rect width="8" height="6"/>
    </symbol>
    <use href="#tile" x="3" y="2" width="6" height="4"/>
    </svg>`
  expect(rasterizeSvg(xml)).toEqual(
    rasterizeSvg('<svg width="12" height="8"><rect x="5" y="2" width="4" height="4"/></svg>'),
  )
})

it('allows rounding error in device-pixel offsets after resizing', () => {
  const xml = `<svg viewBox="0 0 100 100">
    <filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
      <feOffset dx="25" dy="-25"/>
    </filter><rect y="25" width="25" height="25" filter="url(#f)"/></svg>`
  for (const width of [112, 116]) {
    const { data } = rasterizeSvg(xml, {
      width,
      limits: { maxDecodedBytes: 2 * width * width * 4 },
    })
    expect(data.findIndex(Boolean)).toBe(width + 3)
    expect(data.filter(Boolean)).toHaveLength((width / 4) ** 2)
  }
  expect(() => rasterizeSvg(xml, { width: 113 })).toThrowError(
    expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
  )
})
