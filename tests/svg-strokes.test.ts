import { Image as ImageScript } from 'imagescript'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { rasterizeSvg } from '../src/svg/index.ts'

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64" fill="none" stroke="black" stroke-width="6">${body}</svg>`

it.each([
  [
    'square caps, bevel joins',
    '<path d="M6 5L27 22L41 4L64 50L80 30" stroke-linecap="square" stroke-linejoin="bevel"/>',
  ],
  [
    'round caps, round joins',
    '<path d="M6 5L27 22L41 4L64 50L80 30" stroke-linecap="round" stroke-linejoin="round"/>',
  ],
  [
    'rounded dashes',
    '<path d="M5 10H64" stroke-width="8" stroke-linecap="round" stroke-dasharray="12 10"/>',
  ],
  [
    'a dash crossing a closed path seam',
    '<path d="M8 10H72V43H8Z" stroke-dasharray="16 6" stroke-linejoin="round"/>',
  ],
  [
    'a short path with a wide stroke',
    '<path d="M14 14h4v4" stroke-linejoin="round" stroke-width="16"/>',
  ],
  ['a low miter limit', '<path d="M20 40L40 5L60 40" stroke-miterlimit="1.1"/>'],
  [
    'dots and zero lengths',
    '<path d="M5 14H85 M8 36h0" stroke-linecap="round" stroke-dasharray="0 8"/>',
  ],
  [
    'closed single-point subpaths and an open moveto',
    '<path d="M6 12Z M12 12Z M18 12Z M24 12" stroke-width="4" stroke-linecap="round"/>',
  ],
  [
    'a scaled, odd dash list with negative offset',
    '<path transform="scale(2)" stroke-width="2" d="M3 3H39V23H3Z" stroke-dasharray="4, 3, 5" stroke-dashoffset="-99"/>',
  ],
])('compares SVG stroke coverage with Sharp for %s', async (_name, body) => {
  const source = svg(body)
  const reference = await sharp(Buffer.from(source)).ensureAlpha().raw().toBuffer()
  const { data } = rasterizeSvg(source)
  let maximum = 0,
    sum = 0
  for (let i = 3; i < data.length; i += 4) {
    const error = Math.abs(Number(data[i]) - reference.readUInt8(i))
    maximum = Math.max(maximum, error)
    sum += error
  }
  // Different edge subdivision and antialiasing can move fractional coverage.
  expect(maximum).toBeLessThanOrEqual(20)
  expect(sum / 255).toBeLessThan(3)
})

it.each([
  ['rect x="3" y="3" width="18" height="18" rx="3"', 6, 3],
  ['rect x="3" y="3" width="18" height="18" rx="9" ry="3"', 12, 3],
  ['rect x="3" y="3" width="18" height="18" rx="3" ry="9"', 6, 3],
  ['rect x="3" y="3" width="18" height="18" rx="9"', 12, 3],
  ['circle cx="12" cy="12" r="9"', 21, 12],
  ['ellipse cx="12" cy="12" rx="9" ry="7"', 21, 12],
])('places the first dash at the SVG start point of %s', async (shape, x, y) => {
  const { data } = rasterizeSvg(
    svg(`<${shape} stroke-width="2" stroke-dasharray="4 100" stroke-linecap="round"/>`),
  )
  expect(data[(y * 96 + x) * 4 + 3]).toBeGreaterThan(200)

  // Compare the full dash pattern too. Curve subdivision shifts fractional
  // coverage at dash ends, even between the two reference renderers.
  const input = `<svg width="24" height="24" fill="none" stroke="black" stroke-width="2" stroke-dasharray="5 3"><${shape}/></svg>`
  const reference = await sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer()
  const peer = await ImageScript.renderSVG(input)
  const output = rasterizeSvg(input).data
  for (const expected of [reference, peer.bitmap]) {
    let total = 0
    for (let i = 3; i < output.length; i += 4)
      total += Math.abs(Number(output[i]) - Number(expected[i]))
    expect(total / 255).toBeLessThan(4)
  }
})

// The perimeter is 188, so the seam falls 12 units into the last 22-unit dash cycle.
it.each([
  ['none', 255],
  ['16 6', 255],
  ['9 13', 0],
])(
  'preserves the closing join or cap after repeated returns to the start with stroke-dasharray="%s"',
  (dash, corner) => {
    const render = (end: string) =>
      rasterizeSvg(
        svg(
          `<path d="M8 10H72V40H8${end}Z" stroke-width="8" stroke-dasharray="${dash}" stroke-linecap="round"/>`,
        ),
      ).data
    const implicit = render('')
    // A miter fills the outer corner. A round start cap after a gap only covers its inner edge.
    expect(implicit[(6 * 96 + 4) * 4 + 3]).toBe(corner)
    expect(implicit[(9 * 96 + 6) * 4 + 3]).toBe(255)
    expect(render('L8 10')).toEqual(implicit)
    expect(render('L8 10L8 10')).toEqual(implicit)
  },
)

it('inherits stroke settings, resets the phase on each subpath and accepts explicit solid strokes', () => {
  const xml =
    svg(`<g stroke-width="2" stroke-linecap="square" stroke-dasharray="3px 5px" stroke-dashoffset="1px">
    <path d="M4 4H25 M4 8H25"/>
    <path d="M4 12H25" stroke-dasharray="none"/>
    <path d="M4 16H25" stroke-dasharray="0 0"/>
  </g>`)
  const { data } = rasterizeSvg(xml)
  const row = (y: number) => Array.from({ length: 9 }, (_, i) => data[4 * (y * 96 + i + 3) + 3])
  expect(row(4)).toEqual([255, 255, 255, 255, 0, 0, 0, 255, 255])
  expect(row(8)).toEqual(row(4))
  expect(row(12)).toEqual(Array(9).fill(255))
  expect(row(16)).toEqual(row(12))
})

it('applies opacity once where round caps overlap', () => {
  const { data } = rasterizeSvg(
    svg('<path d="M8 8H40" stroke-opacity="0.5" stroke-linecap="round" stroke-dasharray="7 1"/>'),
  )
  for (let x = 8; x < 40; x++) expect(data[(8 * 96 + x) * 4 + 3]).toBe(128)
})

it('bounds dash subdivision and rejects malformed or unsupported stroke attributes', () => {
  for (const attr of [
    'stroke-dasharray="1,,2"',
    'stroke-dasharray="-1 3"',
    'stroke-miterlimit="0.1"',
    'stroke-dashoffset="1e999"',
  ])
    expect(() => rasterizeSvg(svg(`<path d="M4 4H44" ${attr}/>`))).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  for (const attr of [
    'stroke-linejoin="arcs"',
    'stroke-linecap="other"',
    'stroke-dasharray="15% 1"',
  ])
    expect(() => rasterizeSvg(svg(`<path d="M4 4H44" ${attr}/>`))).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
    )
  for (const pattern of ['0 1e-12', '0.00001 0.00001', '1 '.repeat(65)])
    expect(() =>
      rasterizeSvg(svg(`<path d="M4 4H44" stroke-dasharray="${pattern}"/>`)),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
})
