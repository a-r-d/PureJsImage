import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codecs/png.ts'
import { createImageLibrary, Uint8ArraySink } from '../src/index.ts'
import { nodeRuntime } from '../src/node-runtime.ts'

const images = createImageLibrary([pngCodec])
const width = 192,
  height = 96
const data = new Uint8Array(width * height * 4)
for (let y = 0; y < height; y++)
  for (let x = 0; x < width; x++)
    data.set([x, 2 * y, 255 - x, x === 0 ? 0 : x + 64], (y * width + x) * 4)
const gradient = async () =>
  images.open(
    await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer(),
  )

async function quantizeStrip(data: Uint8Array, colors: number, dither: number) {
  const image = images.fromRaw(data, { width: 4, height: 1, format: 'rgba8' })
  const encoded = await image.png({ quantize: { colors, dither } }).toBuffer()
  return PNG.sync.read(Buffer.from(encoded)).data
}

it.each([0, 1])(
  'keeps both visible shades when hidden RGB changes with dither %i',
  async (dither) => {
    const pixels = Uint8Array.of(0, 0, 0, 255, 7, 7, 7, 255, 32, 16, 8, 0, 32, 16, 8, 0)
    const original = await quantizeStrip(pixels, 3, dither)
    // Two visible grays and one transparent entry still fit after the edit.
    pixels.set([50, 30, 80], 12)
    expect(await quantizeStrip(pixels, 3, dither)).toEqual(original)
    expect(original.subarray(0, 8).equals(pixels.subarray(0, 8))).toBe(true)
    expect([original[11], original[15]]).toEqual([0, 0])
  },
)

it.each([0, 1])(
  'retains an isolated opaque red beside faint shadows with dither %i',
  async (dither) => {
    const pixels = Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 8, 0, 0, 0, 16, 0, 0, 0, 24)
    const output = await quantizeStrip(pixels, 2, dither)
    expect(output[3]).toBe(255)
    expect(output[0]).toBeGreaterThan(Math.max(output.readUInt8(1), output.readUInt8(2)))
    for (const alpha of [output[7], output[11], output[15]]) {
      expect(alpha).toBeGreaterThan(0)
      expect(alpha).toBeLessThan(255)
    }
  },
)

it('compares complete lossless files and preserves every sample', async () => {
  const image = await gradient()
  const standard = await image.png().toBuffer()
  const optimized = await image.png({ optimize: true }).toBuffer()
  expect(await image.encode('png', { optimize: true }).toBuffer()).toEqual(optimized)
  expect(optimized.length).toBeLessThanOrEqual(standard.length)
  expect(PNG.sync.read(Buffer.from(optimized)).data.equals(data)).toBe(true)
  const raw = Uint8Array.from({ length: width * height * 2 }, (_, i) => i * 27)
  const sink = new Uint8ArraySink()
  const encoder = await pngCodec.createEncoder?.(sink, {
    width,
    height,
    pixelFormat: 'gray16',
    options: { optimize: true },
    runtime: nodeRuntime,
  })
  if (!encoder) throw new Error('Missing encoder')
  await encoder.write({ x: 0, y: 0, width, height, stride: width * 2, data: raw, format: 'gray16' })
  await encoder.finish()
  const encoded = Buffer.from(sink.toUint8Array())
  expect(encoded[24]).toBe(16)
  const decoded = PNG.sync.read(encoded, { skipRescale: true }).data
  for (let i = 0; i < width * height; i++)
    if (decoded[i * 4] !== (raw[i * 2] ?? 0) * 256 + (raw[i * 2 + 1] ?? 0))
      throw new Error('16-bit value changed')
  const native = await images.open(encoded)
  await expect(native.png({ quantize: {} }).toBuffer()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
})

it.each([0, 0.65])('bounds visible error over light and dark with dither %i', async (dither) => {
  const image = await gradient()
  const quantize = { colors: 64, dither }
  const request = image.png({ quantize })
  quantize.colors = 2
  const output = Buffer.from(await request.toBuffer())
  expect(output[25]).toBe(3)
  expect(
    output.equals(await image.encode('png', { quantize: { colors: 64, dither } }).toBuffer()),
  ).toBe(true)
  expect(output.readUInt32BE(output.indexOf('PLTE') - 4)).toBe(64 * 3)
  expect(output.includes('tRNS')).toBe(true)
  expect(output.equals(await image.png({ quantize: { colors: 64, dither } }).toBuffer())).toBe(true)
  if (dither)
    expect(output.equals(await image.png({ quantize: { colors: 64 } }).toBuffer())).toBe(false)
  const actual = await sharp(output).ensureAlpha().raw().toBuffer()
  expect(actual[3]).toBe(0)
  for (const bg of [0, 255]) {
    let error = 0
    for (let i = 0; i < data.length; i += 4)
      for (let c = 0; c < 3; c++) {
        const expected = (((data[i + c] ?? 0) - bg) * (data[i + 3] ?? 0)) / 255
        const got = (((actual[i + c] ?? 0) - bg) * (actual[i + 3] ?? 0)) / 255
        error += (expected - got) ** 2
      }
    expect(Math.sqrt(error / (width * height * 3))).toBeLessThan(12)
  }
})

it('rejects conflicts, invalid settings and over-budget requests before writing', async () => {
  const image = await gradient()
  for (const options of [
    { quantize: { colors: 257 } },
    { quantize: { colors: 1 } },
    { quantize: { dither: NaN } },
    { quantize: { maxWorkingBytes: 0 } },
    { palette: false, quantize: {} },
    { optimize: true, quantize: {} },
  ]) {
    await expect(image.png(options).toBuffer()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  const sink = new Uint8ArraySink()
  await expect(
    pngCodec.createEncoder?.(sink, {
      width,
      height,
      pixelFormat: 'rgba8',
      options: { quantize: { maxWorkingBytes: 1024 } },
      runtime: nodeRuntime,
    }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  expect(sink.toUint8Array()).toHaveLength(0)
})

it('uses one exact APNG palette across partial alpha, clears and repeated frames', async () => {
  const sink = new Uint8ArraySink()
  const request = {
    width: 2,
    height: 1,
    frameCount: 3,
    pixelFormat: 'rgba8' as const,
    options: { quantize: { colors: 3 } },
    runtime: nodeRuntime,
    loop: 4,
    loopIncludesFirstPlay: true,
  }
  const encoder = await pngCodec.createAnimationEncoder?.(sink, request)
  if (!encoder) throw new Error('Missing encoder')
  const first = [255, 0, 0, 255, 0, 255, 0, 120],
    second = [0, 0, 0, 0, 0, 255, 0, 120]
  const frames = [first, second, second]
  for (const [i, pixels] of frames.entries()) {
    const frame = await encoder.frame({ durationMs: (i + 1) * 100 })
    await frame.write({
      x: 0,
      y: 0,
      width: 2,
      height: 1,
      stride: 8,
      format: 'rgba8',
      data: Uint8Array.from(pixels),
    })
    await frame.finish()
  }
  await encoder.finish()
  const output = Buffer.from(sink.toUint8Array())
  expect(output[25]).toBe(3)
  expect(output.indexOf('PLTE')).toBe(output.lastIndexOf('PLTE'))
  expect(output.readUInt32BE(output.indexOf('acTL') + 8)).toBe(4)
  expect([...PNG.sync.read(output).data]).toEqual(first)
  let index = 0
  for (let pos = 8; pos < output.length; pos += output.readUInt32BE(pos) + 12) {
    if (output.toString('ascii', pos + 4, pos + 8) !== 'fcTL') continue
    expect(output.readUInt16BE(pos + 28) / output.readUInt16BE(pos + 30)).toBeCloseTo(
      (index + 1) / 10,
    )
    const image = await images.open(output, { frame: index })
    expect([...PNG.sync.read(Buffer.from(await image.png().toBuffer())).data]).toEqual(
      frames[index++],
    )
  }
  expect(index).toBe(3)
  await expect(
    pngCodec.createAnimationEncoder?.(sink, {
      ...request,
      options: { quantize: { maxWorkingBytes: 4 * 1024 * 1024 + 40 } },
    }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('quantizes animated inputs through the public pipeline deterministically', async () => {
  const input = readFileSync(new URL('./fixtures/apng/valid/10frame_gradient.png', import.meta.url))
  const image = await images.open(input, { animated: true })
  const request = image.png({ quantize: { colors: 8, dither: 0.5 } })
  const output = Buffer.from(await request.toBuffer())
  expect(output.equals(await request.toBuffer())).toBe(true)
  expect(output.readUInt32BE(output.indexOf('acTL') + 4)).toBe(10)
  expect(output.readUInt32BE(output.indexOf('PLTE') - 4)).toBeLessThanOrEqual(24)
  await expect(image.png({ optimize: true }).toBuffer()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
})

it('selects a smaller lossless filter stream on repeated RGB patterns', async () => {
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => ((i % 73) * 17) ^ i)
  const input = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer()
  const image = await images.open(input)
  const ordinary = await image.png().toBuffer()
  const optimized = await image.png({ optimize: true }).toBuffer()
  expect(optimized.length).toBeLessThan(ordinary.length)
  expect((await sharp(optimized).raw().toBuffer()).equals(pixels)).toBe(true)
})

it('respects the exact working limit on padded grayscale rows and resets diffusion on each frame', async () => {
  const sink = new Uint8ArraySink()
  const request = {
    width: 9,
    height: 3,
    frameCount: 2,
    pixelFormat: 'gray8' as const,
    runtime: nodeRuntime,
  }
  const maxWorkingBytes = 4 * 1024 * 1024 + 2 * 27 + 2 * 8 + 27 + 27 + 11 * 32
  const make = (budget: number) =>
    pngCodec.createAnimationEncoder?.(sink, {
      ...request,
      options: { quantize: { colors: 2, dither: 1, maxWorkingBytes: budget } },
    })
  await expect(make(maxWorkingBytes - 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  expect(sink.toUint8Array()).toHaveLength(0)
  const encoder = await make(maxWorkingBytes)
  if (!encoder) throw new Error('Missing encoder')
  const samples = Uint8Array.from({ length: 33 }, (_, i) => (i % 11) * 24)
  for (let i = 0; i < 2; i++) {
    const frame = await encoder.frame({ durationMs: 80 })
    await frame.write({
      x: 0,
      y: 0,
      format: 'gray8',
      width: 9,
      height: 3,
      stride: 11,
      data: samples,
    })
    await frame.finish()
  }
  await encoder.finish()
  const output = Buffer.from(sink.toUint8Array())
  const last = output.lastIndexOf('fcTL')
  expect(output.readUInt32BE(last + 8)).toBe(1)
  expect(output.readUInt32BE(last + 12)).toBe(1)
  const first = await images.open(output, { frame: 0 })
  const second = await images.open(output, { frame: 1 })
  expect(await first.png().toBuffer()).toEqual(await second.png().toBuffer())
})
