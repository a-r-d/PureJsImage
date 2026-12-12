import { Jimp, diff as jimpDiff } from 'jimp'
import { expect, it } from 'vitest'
import { createImageLibrary, type RawPixels } from '../src/index.ts'
import { diff, getPixelColor, setPixelColor, trimBounds } from '../src/rgba.ts'

const frame = (width: number, height: number, stride = width * 4) => ({
  width,
  height,
  stride,
  format: 'rgba8' as const,
  alpha: 'straight' as const,
  data: new Uint8Array((height - 1) * stride + width * 4),
})

it('agrees with Jimp 1.7 on a black rectangle and counts alpha changes over white', () => {
  const base = new Jimp({ width: 11, height: 9, color: 0xffffffff })
  const a = frame(11, 9)
  a.data.set(base.bitmap.data)
  for (const color of [0x000000ff, 0xffffff00]) {
    const next = base.clone()
    for (let y = 2; y < 7; y++) {
      for (let x = 3; x < 9; x++) next.setPixelColor(color, x, y)
    }
    const b = frame(11, 9)
    b.data.set(next.bitmap.data)
    const cropped = next.clone().autocrop()
    expect(trimBounds(b).region).toEqual({
      x: 3,
      y: 2,
      width: cropped.width,
      height: cropped.height,
    })
    expect(diff(a, b).fraction).toBe(30 / 99)
    expect(jimpDiff(base, next).percent).toBe(color === 0x000000ff ? 30 / 99 : 0)
  }
})

it('finds a crop around separated details within a near-white border', async () => {
  const pixels = frame(7, 6, 29)
  pixels.data.fill(255)
  setPixelColor(pixels, 0xfbfdfcff, 6, 0)
  setPixelColor(pixels, 0xfffaffff, 4, 2)
  setPixelColor(pixels, 0xffff00ff, 2, 3)
  const before = pixels.data.slice()
  const { region, empty } = trimBounds(pixels, { tolerance: 4 })
  expect(empty).toBe(false)
  expect(region).toEqual({ x: 2, y: 2, width: 3, height: 2 })
  expect(trimBounds(pixels, { tolerance: 4, padding: 1 }).region).toEqual({
    x: 1,
    y: 1,
    width: 5,
    height: 4,
  })
  expect(pixels.data).toEqual(before)
  const result = await createImageLibrary([]).fromRaw(pixels.data, pixels).crop(region).toRaw()
  expect(getPixelColor(result, 2, 0)).toBe(0xfffaffff)
  expect(getPixelColor(result, 0, 1)).toBe(0xffff00ff)
})

it('accepts a specific border color when the subject touches the top-left corner', () => {
  const pixels = frame(3, 4)
  const color = 0xab1298fe
  for (let i = 0; i < pixels.data.length; i += 4) pixels.data.set([171, 18, 152, 254], i)
  setPixelColor(pixels, 0x100000ff, 0, 0)
  expect(trimBounds(pixels, { color, padding: 1 })).toEqual({
    region: { x: 0, y: 0, width: 2, height: 2 },
    empty: false,
  })
  expect(trimBounds(pixels, { color, padding: 9 }).region).toEqual({
    x: 0,
    y: 0,
    width: 3,
    height: 4,
  })
})

it('retains a usable full rectangle when every pixel matches the border', () => {
  for (const pixels of [frame(1, 1), frame(1, 4), frame(5, 1), frame(3, 4)]) {
    for (const byte of [0, 100, 255]) {
      pixels.data.fill(byte)
      expect(trimBounds(pixels)).toEqual({
        region: { x: 0, y: 0, width: pixels.width, height: pixels.height },
        empty: true,
      })
    }
  }
})

it('compares alpha and premultiplied RGB exactly, ignoring hidden colors', () => {
  const a = frame(4, 1)
  const b = frame(4, 1)
  a.data.set([22, 11, 0, 0, 0, 0, 0, 128, 0, 0, 0, 127, 0, 0, 0, 0])
  b.data.set([0, 45, 71, 0, 2, 0, 0, 128, 0, 0, 2, 127, 0, 0, 0, 1])
  expect(diff(a, b)).toEqual({
    mismatches: 3,
    fraction: 0.75,
    region: { x: 1, y: 0, width: 3, height: 1 },
  })
  // 2 * 128 / 255 exceeds 1, while 2 * 127 / 255 falls just below 1.
  expect(diff(a, b, { tolerance: 1 })).toEqual({
    mismatches: 1,
    fraction: 0.25,
    region: { x: 1, y: 0, width: 1, height: 1 },
  })
  expect(diff(a, b, { tolerance: 255 })).toEqual({ mismatches: 0, fraction: 0, region: null })
  expect(trimBounds(b, { tolerance: 1 }).region).toEqual({ x: 1, y: 0, width: 2, height: 1 })
})

it('writes only active pixels of a disjoint output view and respects all three strides', () => {
  const storage = new Uint8Array(39).fill(77)
  const a = { ...frame(2, 2, 9), data: storage.subarray(1, 18) }
  const b = frame(2, 2, 10)
  const output = { ...frame(2, 2, 11), data: storage.subarray(18, 37) }
  a.data.fill(0)
  a.data[8] = 99
  setPixelColor(b, 0xff0000ff, 1, 0)
  setPixelColor(b, 0x0000ffff, 1, 1)
  const inputs = [a.data.slice(), b.data.slice()]
  const expected = { mismatches: 2, fraction: 0.5, region: { x: 1, y: 0, width: 1, height: 2 } }
  expect(diff(b, a)).toEqual(expected)
  expect(diff(a, b, { output })).toEqual(expected)
  expect([a.data, b.data]).toEqual(inputs)
  expect(storage.subarray(18)).toEqual(
    Uint8Array.of(0, 0, 0, 0, 255, 0, 0, 255, 77, 77, 77, 0, 0, 0, 0, 255, 0, 0, 255, 77, 77),
  )
  expect(trimBounds(a).empty).toBe(true)
  expect(diff(a, a, { output })).toEqual({ mismatches: 0, fraction: 0, region: null })
  expect(trimBounds(output).empty).toBe(true)
})

const invalid = (operation: () => unknown) =>
  expect(operation).toThrowError(
    expect.objectContaining({ name: 'ImageError', code: 'INVALID_INPUT' }),
  )

it('checks numeric options before trimming or writing a difference image', () => {
  const a = frame(2, 2)
  const output = frame(2, 2)
  output.data.fill(11)
  for (const value of [NaN, Infinity, -1, 0.5, 256]) {
    invalid(() => trimBounds(a, { tolerance: value }))
    invalid(() => diff(a, a, { tolerance: value, output }))
  }
  for (const value of [NaN, Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    invalid(() => trimBounds(a, { color: value }))
    invalid(() => trimBounds(a, { padding: value }))
  }
  expect(output.data).toEqual(new Uint8Array(16).fill(11))
})

it('rejects malformed rows, size mismatches and partial output overlaps before writing', () => {
  const bytes = new Uint8Array(18).fill(17)
  const a = { ...frame(2, 2), data: bytes.subarray(0, 16) }
  const b = frame(2, 2)
  const overlap = { ...a, data: bytes.subarray(2) }
  const malformed: RawPixels[] = [
    { ...a, alpha: 'premultiplied' },
    { ...a, format: 'rgb8', alpha: 'none' },
    { ...a, data: bytes.subarray(0, 15) },
    { ...a, stride: 7 },
  ]
  for (const bad of malformed) {
    invalid(() => trimBounds(bad))
    invalid(() => diff(bad, b))
    invalid(() => diff(a, bad))
    invalid(() => diff(a, b, { output: bad }))
  }
  invalid(() => diff(a, frame(1, 2)))
  invalid(() => diff(a, b, { output: frame(2, 1) }))
  invalid(() => diff(a, b, { output: overlap }))
  invalid(() => diff(b, a, { output: overlap }))
  expect(bytes).toEqual(new Uint8Array(18).fill(17))
})
