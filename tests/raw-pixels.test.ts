import sharp from 'sharp'
import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary, ImageError, type RawInputOptions } from '../src/index.ts'

const images = createImageLibrary([pngCodec, jpegCodec])
const one = { width: 1, height: 1, format: 'rgba8' } as const

it.each(['borrow', 'copy'] as const)(
  'reads padded, offset rows across block boundaries (%s)',
  async (ownership) => {
    const padded = Uint8Array.from({ length: 5 + 19 * 13 + 9 }, (_, i) => i % 251)
    const original = padded.slice()
    const image = createImageLibrary([]).fromRaw(padded.subarray(5), {
      format: 'rgb8',
      width: 3,
      height: 20,
      stride: 13,
      ownership,
    })
    expect(await image.metadata()).toMatchObject({
      format: 'raw',
      width: 3,
      height: 20,
      bitDepth: 8,
      channels: 3,
      hasAlpha: false,
    })
    const crop = image.crop({ x: 1, y: 1, width: 2, height: 19 })
    const pixels = await crop.toRaw()
    const expected = Uint8Array.from(
      { length: 19 * 6 },
      (_, i) => padded[21 + Math.floor(i / 6) * 13 + (i % 6)] ?? 0,
    )
    expect(pixels).toMatchObject({ format: 'rgb8', width: 2, height: 19, stride: 6, alpha: 'none' })
    expect(pixels.data).toEqual(expected)
    pixels.data.fill(0)
    expect((await crop.toRaw()).data).toEqual(expected)
    expect(padded).toEqual(original)
    expect((await crop.resize({ width: 1 }).toRaw()).width).toBe(1)
  },
)
it('copies Node Buffer views by default and reads borrowed buffers on each execution', async () => {
  const data = Buffer.from([9, 1, 2, 3, 4, 9]).subarray(1, 5)
  const copy = images.fromRaw(data, one)
  const view = images.fromRaw(data, { ...one, ownership: 'borrow' })
  data[0] = 99
  expect((await copy.toRaw()).data).toEqual(Uint8Array.of(1, 2, 3, 4))
  expect((await view.toRaw()).data).toEqual(Uint8Array.of(99, 2, 3, 4))
  data[0] = 88
  expect((await view.toRaw()).data[0]).toBe(88)
})
it('converts associated samples without modifying the original and keeps straight alpha', async () => {
  const input = Uint8ClampedArray.of(64, 32, 0, 128, 9, 2, 3, 0)
  const image = images.fromRaw(input, {
    ...one,
    width: 2,
    alpha: 'premultiplied',
    ownership: 'borrow',
  })
  expect((await image.toRaw()).data).toEqual(Uint8Array.of(128, 64, 0, 128, 0, 0, 0, 0))
  expect(input[0]).toBe(64)
  const straight = images.fromRaw(input, { ...one, width: 2 })
  const png = await straight.png().toBuffer()
  expect(await sharp(png).raw().toBuffer()).toEqual(Buffer.from(input))
  expect((await (await images.open(png)).toRaw()).data).toEqual(new Uint8Array(input))
})
it('keeps native 16-bit samples, padded rows and explicit conversions', async () => {
  const input = Uint16Array.of(999, 0x1234, 0xabcd, 999, 0, 65535).subarray(1)
  const image = images.fromRaw(input, {
    width: 2,
    height: 2,
    format: 'gray16',
    stride: 6,
    ownership: 'borrow',
  })
  const pixels = await image.toRaw()
  expect(pixels.data).toEqual(Uint16Array.of(0x1234, 0xabcd, 0, 65535))
  expect(pixels.stride).toBe(4)
  const bottom = image.crop({ x: 0, y: 1, width: 2, height: 1 })
  expect((await bottom.toRaw({ format: 'rgba8' })).data).toEqual(
    Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255),
  )
  expect((await image.convertPixelFormat({ format: 'gray8' }).toRaw()).data).toEqual(
    Uint8Array.of(18, 171, 0, 255),
  )
})
it('preserves float bits until the caller chooses a display range', async () => {
  const data = Float32Array.of(-0, -1, 0, 1, 0.5, 0.25)
  const image = images.fromRaw(data, { width: 2, height: 1, format: 'rgbf32' })
  expect((await image.toRaw()).data).toEqual(data)
  await expect(image.toRaw({ format: 'rgba8' })).rejects.toThrow(/range/)
  const rgb = await image
    .convertPixelFormat({ format: 'rgb8', range: { minimum: -1, maximum: 1 } })
    .toRaw()
  expect(rgb.data).toEqual(Uint8Array.of(128, 0, 128, 255, 191, 159))
})
it('converts a resized JPEG to raw RGBA without registering an encoder', async () => {
  const jpeg = await sharp({
    create: { width: 32, height: 16, channels: 3, background: '#ff0000' },
  })
    .jpeg()
    .toBuffer()
  const { createEncoder: _, ...decoder } = jpegCodec
  const source = await createImageLibrary([decoder]).open(jpeg)
  const raw = await source.resize({ width: 8 }).toRaw({ format: 'rgba8' })
  expect(raw).toMatchObject({ width: 8, height: 4, stride: 32, format: 'rgba8' })
  expect(raw.data[0]).toBeGreaterThan(245)
  expect(raw.data[3]).toBe(255)
})
it('checks input types, dimensions, strides and resource limits before reading pixels', async () => {
  const data = Uint8Array.of(1, 2, 3, 4)
  for (const options of [
    { stride: 3 },
    { stride: 4.5 },
    { height: 2 },
    { height: 0 },
    { width: -1 },
    { width: Number.NaN },
    { stride: Number.MAX_SAFE_INTEGER, height: 2 },
    { format: 'rgb16' },
    { format: 'gray8', alpha: 'straight' },
    { limits: { maxInputBytes: 3 } },
    { limits: { maxDecodedBytes: 3 } },
  ] satisfies Partial<RawInputOptions>[])
    expect(() => images.fromRaw(data, { ...one, ...options })).toThrow(ImageError)
  expect(() => images.fromRaw(Uint16Array.of(0), { ...one, format: 'gray16', stride: 3 })).toThrow(
    ImageError,
  )
  const large = images.fromRaw(new Float32Array(4), {
    ...one,
    format: 'rgbaf32',
    limits: { maxDecodedBytes: 20 },
  })
  await expect(large.resize({ width: 2, height: 2 }).toRaw()).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  const image = images.fromRaw(data, one)
  await expect(image.png().toRaw()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  await expect(image.toRaw({ signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: 'AbortError',
  })
})

it('distinguishes a detached borrowed input from a copied one', async () => {
  const data = Uint8Array.of(10, 11, 12, 13)
  const snapshot = images.fromRaw(data, one)
  const borrowed = images.fromRaw(data, { ...one, ownership: 'borrow' })
  const transferred = structuredClone(data, { transfer: [data.buffer] })
  await expect(borrowed.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect((await snapshot.toRaw()).data).toEqual(transferred)
  await expect(snapshot.toImageData()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('keeps multichannel high-depth samples in native typed arrays', async () => {
  for (const [format, data] of [
    ['rgb16', Uint16Array.of(65535, 257, 1000)],
    ['rgba16', Uint16Array.of(0, 255, 511, 512)],
    ['grayf32', Float32Array.of(-0.5)],
    ['rgbaf32', Float32Array.of(0, 0.5, 1, 0.75)],
  ] as const) {
    const image = images.fromRaw(data, { width: 1, height: 1, format })
    const result = await image.toRaw()
    expect(result.format).toBe(format)
    expect(result.data).toEqual(data)
    expect(result.stride).toBe(data.byteLength)
    expect(result.data.buffer).not.toBe(data.buffer)
  }
})

it('reports color and alpha added by rotation and grayscale lookup tables', async () => {
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#ff0000' } })
    .png()
    .toBuffer()
  const source = await images.open(png)
  const rotated = await source.rotate(45).toRaw()
  expect(rotated).toMatchObject({
    format: 'rgba8',
    alpha: 'straight',
    colorSemantics: { family: 'rgb', alpha: 'straight' },
  })
  expect(rotated.data[3]).toBe(0)
  const table = new Uint8Array(256 * 4).fill(127)
  const mapped = await source.grayscale().lut({ format: 'rgba8', table }).toRaw()
  expect(mapped).toMatchObject({
    format: 'rgba8',
    alpha: 'straight',
    colorSemantics: { family: 'rgb', alpha: 'straight' },
  })
  expect(mapped.data[3]).toBe(127)
})

it('reports the channels added when padding an RGB image with transparency', async () => {
  const rgb = images.fromRaw(Uint8Array.of(20, 40, 80), { width: 1, height: 1, format: 'rgb8' })
  const padded = rgb.resize({ width: 1, height: 3, fit: 'contain' })
  expect(await padded.metadata()).toMatchObject({ channels: 4, hasAlpha: true })
  expect((await padded.toRaw()).format).toBe('rgba8')
  expect((await padded.extractChannel('alpha').toRaw()).data).toEqual(Uint8Array.of(0, 255, 0))
})

it('checks the byte width of each raw stage even before converting to a smaller output', async () => {
  const gray = images.fromRaw(Uint8Array.of(7, 8), {
    width: 1,
    height: 2,
    format: 'gray8',
    limits: { maxDecodedBytes: 2 },
  })
  expect((await gray.flip().toRaw()).data).toEqual(Uint8Array.of(8, 7))
  await expect(gray.toRaw({ format: 'rgba8' })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const wide = images.fromRaw(new Uint16Array(4), {
    ...one,
    format: 'rgba16',
    limits: { maxDecodedBytes: 16 },
  })
  await expect(wide.resize({ width: 2 }).toRaw({ format: 'rgba8' })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})
