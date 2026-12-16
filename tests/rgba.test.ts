import { Jimp, intToRGBA as jimpChannels, rgbaToInt as jimpColor } from 'jimp'
import { expect, it } from 'vitest'
import { createImageLibrary, type RawPixels } from '../src/index.ts'
import {
  circle,
  getPixelColor,
  hasAlpha,
  intToRGBA,
  mask,
  rgbaToInt,
  roundCorners,
  setPixelColor,
} from '../src/rgba.ts'

it('packs and unpacks unsigned RGBA colors like Jimp', () => {
  for (const color of [0, 0xff, 0x12345678, 0x80000000, 0xfedcba00, 0xffffffff]) {
    const channels = intToRGBA(color)
    expect(channels).toEqual(jimpChannels(color))
    const { r, g, b, a } = channels
    expect(rgbaToInt(r, g, b, a)).toBe(jimpColor(r, g, b, a))
    expect(rgbaToInt(r, g, b, a)).toBe(color)
  }
})

it('extends writes to the same edge pixels as Jimp 1.7 on an independent raw result', async () => {
  const image = createImageLibrary([]).fromRaw(
    Uint8Array.from({ length: 18 }, (_, i) => i * 11),
    { width: 3, height: 2, format: 'rgb8' },
  )
  const pixels = await image.toRaw({ format: 'rgba8' })
  const reference = new Jimp({ width: 3, height: 2 })
  reference.bitmap.data.set(pixels.data)
  expect(hasAlpha(pixels)).toBe(false)
  // Jimp 2.3 still extends reads, but ignores writes outside the image.
  // Use the destination coordinates observed with Jimp 1.7.0 for writes.
  for (const [x, y, color, destX, destY] of [
    [-10, 0.5, 0x01234500, 0, 1],
    [0.5, 0.49, 0x8050a0fe, 1, 0],
    [2.9, -5, 0xffffffff, 2, 0],
    [1.5, 12, 0x76543280, 2, 1],
  ] as const) {
    expect(getPixelColor(pixels, x, y)).toBe(reference.getPixelColor(x, y))
    reference.setPixelColor(color, destX, destY)
    expect(setPixelColor(pixels, color, x, y)).toBe(pixels)
    expect(getPixelColor(pixels, x, y)).toBe(color)
    expect(pixels.data).toEqual(new Uint8Array(reference.bitmap.data))
    expect(hasAlpha(pixels)).toBe(reference.hasAlpha())
  }
  expect(hasAlpha(await image.toRaw({ format: 'rgba8' }))).toBe(false)
})

const layout = { width: 1, height: 2, stride: 9, format: 'rgba8', alpha: 'straight' } as const

it('respects a byte offset, odd stride, padding and an unpadded last row', () => {
  const bytes = Uint8Array.of(9, 1, 2, 3, 255, 0, 0, 0, 0, 0, 4, 5, 6, 255, 8)
  const pixels = { ...layout, data: bytes.subarray(1, -1) }
  expect(hasAlpha(pixels)).toBe(false)
  expect(getPixelColor(pixels, 0, 1)).toBe(0x040506ff)
  setPixelColor(pixels, 0x102030fe, 0, 1)
  expect(hasAlpha(pixels)).toBe(true)
  expect(bytes).toEqual(Uint8Array.of(9, 1, 2, 3, 255, 0, 0, 0, 0, 0, 16, 32, 48, 254, 8))
})

it('matches Jimp 1.7 circular cutouts on opaque inputs, including zero radius', () => {
  const width = 6
  const height = 5
  const stride = width * 4 + 1
  for (const options of [
    undefined,
    { radius: 0 },
    { x: 0, y: 0, radius: 2 },
    { x: -0.5, y: 3, radius: 3.75 },
  ]) {
    const reference = new Jimp({ width, height, color: 0x123456ff })
    const bytes = new Uint8Array(height * stride).fill(99)
    for (let y = 0; y < height; y++)
      bytes.set(reference.bitmap.data.subarray(y * width * 4, (y + 1) * width * 4), y * stride)
    const pixels = { ...layout, width, height, stride, data: bytes }
    expect(circle(pixels, options)).toBe(pixels)
    // Zero selected the default radius in Jimp 1.7.0.
    reference.circle(options?.radius === 0 ? undefined : options)
    for (let y = 0; y < height; y++) {
      expect(bytes[y * stride + width * 4]).toBe(99)
      for (let x = 0; x < width; x++)
        expect(getPixelColor(pixels, x, y)).toBe(reference.getPixelColor(x, y))
    }
  }
})

it('scales existing alpha at the circle rim without revealing hidden RGB', () => {
  const pixels = {
    ...layout,
    width: 3,
    height: 1,
    stride: 12,
    data: Uint8Array.of(11, 22, 33, 0, 44, 55, 66, 99, 77, 88, 99, 128),
  }
  const options = { x: 1, y: 0, radius: 1.5 }
  circle(pixels, options)
  expect(pixels.data).toEqual(Uint8Array.of(11, 22, 33, 0, 44, 55, 66, 99, 77, 88, 99, 64))
  circle(pixels, options)
  expect(pixels.data).toEqual(Uint8Array.of(11, 22, 33, 0, 44, 55, 66, 99, 77, 88, 99, 32))
})

it('matches Jimp 2.3 rounded corners on padded rows without changing RGB or increasing alpha', () => {
  const width = 5
  const height = 4
  const stride = width * 4 + 1
  // Expected alpha from Jimp 2.3.0 roundCorners({ radius }) with the same two translucent pixels.
  for (const [radius, expected] of [
    [
      3,
      [
        97, 118, 0, 234, 97, 234, 255, 255, 255, 234, 234, 255, 255, 255, 234, 97, 234, 255, 234,
        97,
      ],
    ],
    [
      { topLeft: 6, topRight: 4, bottomLeft: 2 },
      [
        0, 75, 0, 234, 97, 149, 255, 255, 255, 234, 242, 255, 255, 255, 255, 202, 255, 255, 255,
        255,
      ],
    ],
    [
      { bottomLeft: 6, topRight: 5.5 },
      [246, 127, 0, 84, 0, 176, 255, 255, 255, 84, 51, 246, 255, 255, 202, 0, 51, 176, 246, 254],
    ],
  ] as const) {
    const data = new Uint8Array(stride * height + 1).fill(255)
    const pixels = { ...layout, width, height, stride, data: data.subarray(1, -1) }
    pixels.data[7] = 128
    pixels.data[11] = 0
    const wanted = data.slice()
    for (const [i, a] of expected.entries())
      wanted[1 + Math.floor(i / width) * stride + (i % width) * 4 + 3] = a
    expect(roundCorners(pixels, { radius })).toBe(pixels)
    expect(data).toEqual(wanted)
  }
})

it('keeps zero-radius corners square and applies overlapping antialiasing only once', () => {
  const pixels = { ...layout, height: 1, data: Uint8Array.of(1, 2, 3, 254) }
  roundCorners(pixels, { radius: 0 })
  expect(pixels.data[3]).toBe(254)
  roundCorners(pixels, { radius: { topLeft: 1, bottomRight: 1 } })
  expect(pixels.data[3]).toBe(201)
})

it('matches Jimp 1.7 mask clipping, rounded offsets and RGB means independent of source alpha', () => {
  const input = new Uint8Array(25)
  input.set([255, 170, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 77])
  input.set([127, 127, 127, 255, 80, 170, 90, 0, 1, 2, 3, 255], 13)
  const source = { ...layout, width: 3, stride: 13, data: input }
  // Alpha bytes from Jimp 1.7.0 mask() on the two packed source rows.
  for (const [placement, alpha] of [
    [{}, [4, 0, 9, 4, 4, 0]],
    [{ x: 0.5, y: 0.4 }, [9, 4, 0, 9, 4, 4]],
    [{ x: -1, y: -0.75 }, [4, 0, 9, 9, 9, 9]],
    [{ x: 3 }, [9, 9, 9, 9, 9, 9]],
  ] as const) {
    const data = new Uint8Array(26).fill(9)
    const target = { ...layout, width: 3, stride: 14, data }
    expect(mask(target, source, placement)).toBe(target)
    expect(data.subarray(12, 14)).toEqual(Uint8Array.of(9, 9))
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 3; x++)
        expect(getPixelColor(target, x, y)).toBe(0x09090900 + Number(alpha[y * 3 + x]))
  }
})

it('uses padded gray8 rows directly in a disjoint view of the same buffer', () => {
  const bytes = Uint8Array.of(1, 2, 3, 255, 4, 5, 6, 100, 128, 77, 0)
  const pixels = { ...layout, stride: 4, data: bytes.subarray(0, 8) }
  const gray = {
    ...layout,
    format: 'gray8',
    alpha: 'none',
    stride: 2,
    data: bytes.subarray(8),
  } as const
  mask(pixels, gray)
  expect(bytes).toEqual(Uint8Array.of(1, 2, 3, 128, 4, 5, 6, 0, 128, 77, 0))
})

const invalid = (operation: () => unknown) => {
  expect(operation).toThrowError(
    expect.objectContaining({ name: 'ImageError', code: 'INVALID_INPUT' }),
  )
}

it('rejects invalid coordinates, channels and packed colors before writing', () => {
  const data = new Uint8Array(13).fill(255)
  const pixels = { ...layout, data }
  for (const value of [NaN, Infinity, -Infinity]) {
    invalid(() => getPixelColor(pixels, value, 0))
    invalid(() => setPixelColor(pixels, 0, 0, value))
  }
  for (const value of [-1, 1.5, 256, Infinity, NaN]) {
    invalid(() => rgbaToInt(value, 0, 0, 0))
    invalid(() => rgbaToInt(0, value, 0, 0))
    invalid(() => rgbaToInt(0, 0, value, 0))
    invalid(() => rgbaToInt(0, 0, 0, value))
  }
  for (const color of [-1, 1.5, 0x100000000, Infinity, NaN]) {
    invalid(() => intToRGBA(color))
    invalid(() => setPixelColor(pixels, color, 0, 0))
  }
  expect(data).toEqual(new Uint8Array(13).fill(255))
})

it('validates geometry and mask storage before changing alpha', () => {
  const data = new Uint8Array(20).fill(255)
  const pixels = { ...layout, data: data.subarray(0, 13) }
  const source = { ...layout, data: new Uint8Array(13) }
  invalid(() => circle(pixels, { radius: -1 }))
  invalid(() => circle(pixels, { radius: Infinity }))
  invalid(() => circle(pixels, { x: NaN }))
  for (const radius of [-1, Infinity, NaN, { topLeft: 1, bottomLeft: -1 }])
    invalid(() => roundCorners(pixels, { radius }))
  for (const radius of [null, undefined, '7', [], { topRight: null }])
    invalid(() => Reflect.apply(roundCorners, undefined, [pixels, { radius }]))
  invalid(() => Reflect.apply(mask, undefined, [pixels, source, { channel: 'red', x: 100 }]))
  invalid(() => mask(pixels, source, { y: Infinity }))
  invalid(() => mask(pixels, { ...source, data: data.subarray(7) }))
  invalid(() => mask(pixels, { ...source, format: 'gray8', alpha: 'none', stride: 13 }))
  invalid(() => mask(pixels, { ...source, format: 'gray8', alpha: 'none', sampleBitDepths: [7] }))
  expect(data).toEqual(new Uint8Array(20).fill(255))
})

it('requires complete straight-alpha rgba8 rows before accessing any pixel', () => {
  const pixels = { ...layout, data: new Uint8Array(13) }
  const malformed: RawPixels[] = [
    { ...pixels, format: 'rgb8', alpha: 'none' },
    { ...pixels, format: 'rgba16', data: new Uint16Array(13) },
    { ...pixels, alpha: 'premultiplied' },
    { ...pixels, alpha: 'unspecified' },
    { ...pixels, sampleBitDepths: [8, 8, 8, 7] },
    { ...pixels, width: 0 },
    { ...pixels, height: 1.5 },
    { ...pixels, height: Number.MAX_SAFE_INTEGER },
    { ...pixels, stride: 3 },
    { ...pixels, stride: 8.5 },
    { ...pixels, data: pixels.data.subarray(0, 12) },
  ]
  for (const bad of malformed) {
    invalid(() => getPixelColor(bad, 0, 0))
    invalid(() => setPixelColor(bad, 0xffffffff, 0, 0))
    invalid(() => hasAlpha(bad))
    invalid(() => circle(bad))
    invalid(() => roundCorners(bad, { radius: 2 }))
    invalid(() => mask(pixels, bad))
    invalid(() => mask(bad, pixels))
  }
  expect(pixels.data).toEqual(new Uint8Array(13))
})
