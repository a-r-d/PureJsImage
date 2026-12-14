import sharp from 'sharp'
import { expect, it } from 'vitest'
import {
  boxShadow,
  cssColor,
  dropShadow,
  ellipse,
  line,
  polygon,
  rectangle,
} from '../src/drawing.ts'
import { createImageLibrary } from '../src/index.ts'
import { blendMode, joinChannel, layers, rawOverlay, roundedMask } from '../src/rgba.ts'

const lib = createImageLibrary([])
const blank = lib.create({ width: 8, height: 7 })
const red = lib.create({ width: 2, height: 3, background: '#ff000080' })
const pixel = (data: Uint8Array | Uint16Array | Float32Array, x: number, y: number) => [
  ...data.slice((y * 8 + x) * 4, (y * 8 + x + 1) * 4),
]

it.each(['source', 'in', 'out', 'dest-in', 'dest-out', 'dest-over', 'xor', 'clear'] as const)(
  'composites %s on a full transparent source outside the layer',
  async (operation) => {
    const input = await red.toRaw()
    const base = lib.create({ width: 8, height: 7, background: '#0044ff80' })
    const data = await base.composite(layers([{ input, operation, left: 2, top: 3 }])).toRaw()
    const expected = await sharp({
      create: { width: 8, height: 7, channels: 4, background: '#0044ff80' },
    })
      .composite([
        {
          input: Buffer.from(new Uint8Array(input.data.buffer)),
          raw: { width: 2, height: 3, channels: 4 },
          left: 2,
          top: 3,
          blend: operation,
        },
      ])
      .raw()
      .toBuffer()
    for (let i = 0; i < expected.length; i++)
      expect(Math.abs(Number(expected[i]) - Number(data.data[i]))).toBeLessThanOrEqual(2)
  },
)
it('tiles once per row with positive and negative offsets and snapshots the original pixels', async () => {
  const data = Uint8Array.from({ length: 3 * 2 * 4 }, (_, i) => (i % 4 === 3 ? 255 : i))
  const tile = await lib.fromRaw(data, { width: 3, height: 2, format: 'rgba8' }).toRaw()
  const result = blank.composite(layers([{ input: tile, tile: true, left: 1, top: -1 }]))
  tile.data.fill(0)
  const out = await result.toRaw()
  for (let y = 0; y < 7; y++)
    for (let x = 0; x < 8; x++)
      expect(pixel(out.data, x, y)[0]).toBe(4 * (((y + 1) % 2) * 3 + ((x + 2) % 3)))
})
it('matches sequential clipped raw layers, shapes, color blending and masks', async () => {
  const input = await red.toRaw()
  const blend = blendMode('multiply')
  const a = rectangle({ x: 0, y: 0, width: 8, height: 5 }, 'pink')
  const mask = roundedMask({ radius: 4 })
  const stack = blank.composite(
    layers([{ input: a }, { input, blend, left: -1, top: 2 }, { input: mask }]),
  )
  const separate = blank
    .composite(a)
    .composite(rawOverlay(input), { blend, left: -1, top: 2 })
    .composite(mask)
  expect(await stack.toRaw()).toEqual(await separate.toRaw())
})
it('joins grayscale channels in order, replacing alpha without mutating the input', async () => {
  const plane = async (v: number) =>
    lib.fromRaw(Uint8Array.of(v, v + 1), { width: 2, height: 1, format: 'gray8' }).toRaw()
  const image = lib.fromRaw(Uint8Array.of(10, 40), { width: 2, height: 1, format: 'gray8' })
  const rgb = joinChannel(image, [await plane(20), await plane(30)])
  expect([...(await rgb.toRaw()).data]).toEqual([10, 20, 30, 40, 21, 31])
  expect([...(await joinChannel(rgb, await plane(0)).toRaw()).data]).toEqual([
    10, 20, 30, 0, 40, 21, 31, 1,
  ])
  await expect(joinChannel(red, await plane(200)).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
})
it('draws clipped shapes, CSS colors and shadows with transparent edges', async () => {
  expect(cssColor('hsl(120 100% 50% / 50%)')).toBe('#00ff0080')
  expect(cssColor('rgba(255, 0, 0, 0.5)')).toBe('#ff000080')
  expect(cssColor('LightSlateGrey')).toBe('#778899')
  expect(cssColor('#abc4')).toBe('#aabbcc44')
  for (const value of [
    'toString',
    '#not',
    'rgb(,,,1)',
    'hsl(xx,4%,2%)',
    'constructor',
    'var(--color)',
  ])
    expect(() => cssColor(value)).toThrow()
  const poly = polygon(
    [
      { x: 4, y: 1 },
      { x: 8, y: 1 },
      { x: 4, y: 5 },
    ],
    'red',
  )
  const image = blank.composite(
    layers([
      { input: ellipse({ x: -2, y: 1, width: 4, height: 4 }, 'lime') },
      { input: line({ x: 1, y: 6 }, { x: 7, y: 6 }, '#00f') },
      { input: poly },
    ]),
  )
  const { data } = await image.toRaw()
  expect(pixel(data, 0, 2)).toEqual([0, 255, 0, 255])
  expect(pixel(data, 7, 1)[3]).toBe(0)
  expect(pixel(data, 4, 1)).toEqual([255, 0, 0, 255])
  expect(pixel(data, 6, 6)).toEqual([0, 0, 255, 255])
})
it('agrees with a rectangular shadow and a direct box convolution across row blocks', async () => {
  const box = { x: 3, y: 3, width: 3, height: 3 }
  const ink = rectangle(box, '#fff')
  const options = { dx: -2, dy: 1, color: 'blue', radius: 1 }
  expect(await blank.composite(ink).composite(dropShadow(options)).toRaw()).toEqual(
    await blank.composite(boxShadow(box, options)).composite(ink).toRaw(),
  )
  const w = 13,
    h = 55
  const bytes = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 67) % 256)
  const base = lib.fromRaw(bytes, { width: w, height: h, format: 'rgba8' })
  for (const [dx, dy, radius] of [
    [-4, -3, 2],
    [1, 2, 0],
    [3, 5, 3],
    [0, 0, 1],
  ] as const) {
    const output = await base.composite(dropShadow({ dx, dy, radius, color: '#4448' })).toRaw()
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let sum = 0
        for (let j = y - dy - radius; j <= y - dy + radius; j++)
          for (let i = x - dx - radius; i <= x - dx + radius; i++)
            if (i >= 0 && j >= 0 && i < w && j < h) sum += Number(bytes[(j * w + i) * 4 + 3])
        const index = (y * w + x) * 4 + 3
        const a = Number(bytes[index])
        expect(output.data[index]).toBe(
          Math.round(a + (((sum / (radius * 2 + 1) ** 2) * 136) / 255) * (1 - a / 255)),
        )
      }
  }
})
it('rejects invalid shape settings, oversize windows, and unsupported compositions', async () => {
  expect(() => polygon([], 'black')).toThrow()
  expect(() => dropShadow({ radius: 129 })).toThrow()
  await expect(
    lib
      .create({ width: 3, height: 2000 })
      .composite(dropShadow({ dy: 1000 }))
      .toRaw(),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const logo = await red.toRaw()
  await expect(
    blank
      .removeAlpha()
      .composite(layers([{ input: logo, operation: 'xor' }]))
      .toRaw(),
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('accepts encoded and prepared overlays in a single ordered call', async () => {
  const { pngCodec } = await import('../src/codec-entries/png.ts')
  const images = createImageLibrary([pngCodec])
  const base = images.create({ width: 32, height: 24 })
  const logo = await images.create({ width: 3, height: 4, background: '#44ff00' }).png().toBuffer()
  const mark = ellipse({ x: 0, y: 0, width: 6, height: 6 }, 'red')
  const stack = base.composite([
    { input: logo, left: 2, top: 3 },
    { input: mark, opacity: 0.4 },
  ])
  const expected = base.composite(logo, { left: 2, top: 3 }).composite(mark, { opacity: 0.4 })
  logo.fill(0)
  expect(await stack.toRaw()).toEqual(await expected.toRaw())
  expect(() => base.composite([])).toThrow()
})
