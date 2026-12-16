import sharp from 'sharp'
import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { parseJpegCoefficientImage } from '../src/codecs/jpeg-coefficients.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

const images = createNodeImageLibrary([jpegCodec])
const graphic = (width: number, height: number, top: number): Uint8Array => {
  const data = new Uint8Array(width * height * 4)
  for (let y = top; y < height - 6; y++) {
    for (let x = 17; x < width - 19; x++) {
      if (x % 71 < 49) data.set([241, 81, 37, x % 71 === 48 ? 128 : 255], (y * width + x) * 4)
    }
  }
  return data
}

const coefficients = async (bytes: Uint8Array) => {
  const jpeg = await parseJpegCoefficientImage(new MemorySource(bytes), defaultImageLimits, 1 << 20)
  if (!jpeg) throw new Error('Expected JPEG coefficients')
  return jpeg.components
}

it.each([
  { quality: 82, restartInterval: 0, standardBytes: 2335 },
  { quality: 100, restartInterval: 11, standardBytes: 4478 },
])(
  'shrinks graphics with unchanged coefficients at quality $quality',
  async ({ quality, restartInterval, standardBytes }) => {
    const width = 256
    const height = 112
    const image = images.fromRaw(graphic(width, height, 48), { width, height, format: 'rgba8' })
    const options = { quality, restartInterval, background: '#2582f1' } as const
    const baseline = await image.jpeg(options).toBuffer()
    const progressive = await image.jpeg({ ...options, progressive: true }).toBuffer()
    // Measured with the standard luminance/chrominance Huffman tables.
    expect(baseline.byteLength).toBeLessThan(standardBytes)
    expect(await coefficients(baseline)).toEqual(await coefficients(progressive))
    expect(
      (await sharp(baseline).raw().toBuffer()).equals(await sharp(progressive).raw().toBuffer()),
    ).toBe(true)
  },
)

it('flattens repeated pixels and short tails exactly like an RGB input', async () => {
  const width = 131
  const height = 85
  const pixels = graphic(width, height, 16)
  const background = [37, 130, 241]
  const rgb = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      const offset = index * 4
      if (y >= 32) {
        const run = Math.floor(x / (1 + (y % 11)))
        pixels.set([run * 29, y * 59, run * 17 + y, y * 7 + run * 23], offset)
      }
      const alpha = pixels[offset + 3] ?? 0
      for (let c = 0; c < 3; c++) {
        rgb[index * 3 + c] = Math.round(
          ((pixels[offset + c] ?? 0) * alpha + (background[c] ?? 0) * (255 - alpha)) / 255,
        )
      }
    }
  }
  const encode = (data: Uint8Array, format: 'rgba8' | 'rgb8') =>
    images
      .fromRaw(data, { width, height, format })
      .jpeg({ quality: 100, background: '#2582f1' })
      .toBuffer()
  const actual = await encode(pixels, 'rgba8')
  expect(actual.equals(await encode(rgb, 'rgb8'))).toBe(true)
})

it('emits identical bytes when reusing padded input across a solid margin', async () => {
  const width = 259
  const height = 117
  const data = graphic(width, height, 32)
  const options = { quality: 90, restartInterval: 13, background: '#2582f1' } as const
  const reference = await images
    .fromRaw(data, { width, height, format: 'rgba8' })
    .jpeg(options)
    .toBuffer()
  const sink = new Uint8ArraySink()
  const encoder = await jpegCodec.createEncoder?.(sink, {
    width,
    height,
    pixelFormat: 'rgba8',
    options,
  })
  if (!encoder) throw new Error('Missing JPEG encoder')
  const stride = width * 4 + 7
  const block = new Uint8Array(stride * 9)
  for (let y = 0; y < height; y += 9) {
    const rows = Math.min(height - y, 9)
    block.fill(127)
    for (let row = 0; row < rows; row++) {
      const start = (y + row) * width * 4
      block.set(data.subarray(start, start + width * 4), row * stride)
    }
    await encoder.write({ x: 0, y, width, height: rows, format: 'rgba8', stride, data: block })
  }
  block.fill(0)
  await encoder.finish()
  expect(reference.equals(sink.toUint8Array())).toBe(true)
})

it('resumes streaming before the end of a long blank margin', async () => {
  const width = 129
  const height = 161
  const sink = new Uint8ArraySink()
  const encoder = await jpegCodec.createEncoder?.(sink, {
    width,
    height,
    pixelFormat: 'rgb8',
    options: { quality: 80 },
  })
  if (!encoder) throw new Error('Missing JPEG encoder')
  const data = new Uint8Array(width * height * 3).fill(72)
  const stride = width * 3
  await encoder.write({ x: 0, y: 0, width, height: 128, format: 'rgb8', stride, data })
  const prefix = Buffer.from(sink.toUint8Array())
  const scan = prefix.indexOf(Buffer.from([0xff, 0xda]))
  expect(scan).toBeGreaterThan(0)
  expect(prefix.length).toBeGreaterThan(scan + 14)
  await encoder.write({
    x: 0,
    y: 128,
    width,
    height: height - 128,
    format: 'rgb8',
    stride,
    data: data.subarray(128 * stride),
  })
  await encoder.finish()
  const pixels = await sharp(sink.toUint8Array()).raw().toBuffer()
  expect(pixels.equals(data)).toBe(true)
})

it.each(['texture', 'gradient', 'four-pixel repeat', 'single pixel', 'last partial strip'])(
  'keeps normal JPEG tables and pixels after a blank margin before %s',
  async (pattern) => {
    const width = 128
    const height = 49
    const data = new Uint8Array(width * height * 3).fill(58)
    for (let y = 16; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3
        if (pattern === 'texture' && x >= 16 && x < width - 16) data[i] = (i * 51) & 255
        if (pattern === 'gradient') data[i] = 58 + (Math.min(x, width - 1 - x) >> 4)
        if (pattern === 'four-pixel repeat' && x % 4 === 2) data[i] = 255
      }
    }
    if (pattern === 'single pixel') data[32 * width * 3 - 1] = 255
    if (pattern === 'last partial strip') data[data.length - 1] = 255
    const image = images.fromRaw(data, { width, height, format: 'rgb8' })
    const options = { quality: 96, restartInterval: 5 }
    const baseline = await image.jpeg(options).toBuffer()
    const progressive = await image.jpeg({ ...options, progressive: true }).toBuffer()
    const dht = baseline.indexOf(Buffer.from([0xff, 0xc4]))
    // Separate standard luma and chroma Huffman tables.
    expect(dht).toBeGreaterThan(0)
    expect(baseline.readUInt16BE(dht + 2)).toBe(418)
    const reference = await sharp(progressive).raw().toBuffer()
    expect((await sharp(baseline).raw().toBuffer()).equals(reference)).toBe(true)
  },
)
