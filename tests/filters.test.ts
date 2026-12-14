import { Image as ImageScript } from 'imagescript'
import { Jimp } from 'jimp'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { gifCodec } from '../src/codec-entries/gif.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import {
  convolve,
  dilate,
  erode,
  type ImageFilter,
  median,
  recomb,
  sepia,
  threshold,
} from '../src/filters.ts'
import { createImageLibrary, type ImageCodec, type PixelBlock } from '../src/index.ts'
import { syntheticAnimatedGif } from './helpers/animated-fixtures.ts'

const images = createImageLibrary([pngCodec, gifCodec])
const gray = (...pixels: number[]) =>
  images.fromRaw(Uint8Array.from(pixels), { width: pixels.length, height: 1, format: 'gray8' })
const rgb = (...pixels: number[]) =>
  images.fromRaw(Uint8Array.from(pixels), { width: pixels.length / 3, height: 1, format: 'rgb8' })
const rgba = (...pixels: number[]) =>
  images.fromRaw(Uint8Array.from(pixels), { width: pixels.length / 4, height: 1, format: 'rgba8' })
const randomBytes = (length: number) => {
  let state = 102
  return Uint8Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state >>> 24
  })
}

it.each([
  ['gray8', 1, 17, 47],
  ['rgb8', 3, 11, 36],
  ['rgba8', 4, 7, 34],
  ['gray8', 1, 1, 1],
  ['rgba8', 4, 2, 3],
] as const)(
  'checks %s neighborhoods on a padded %i-channel %i × %i input',
  async (format, channels, width, height) => {
    const stride = width * channels + 7
    const data = randomBytes(stride * height)
    const original = data.slice()
    const base = images.fromRaw(data, { width, height, stride, format, ownership: 'borrow' })
    const weights = [0.5, 1, 0, 0, -1, 0, 3, 0, 0, 2, -1, 0, 0, 1, -2]
    const cases: [ImageFilter, number, number, (samples: number[]) => number][] = [
      [
        convolve({ width: 5, height: 3, kernel: weights, scale: 3, offset: 20 }),
        2,
        1,
        (samples) =>
          Math.min(
            255,
            Math.max(
              0,
              Math.round(samples.reduce((sum, s, i) => sum + s * Number(weights[i]), 0) / 3 + 20),
            ),
          ),
      ],
      [median(), 1, 1, (samples) => Number(samples.sort((a, b) => a - b)[4])],
      [median(7), 3, 3, (samples) => Number(samples.sort((a, b) => a - b)[24])],
      [dilate({ radius: 2 }), 2, 2, (samples) => Math.max(...samples)],
      [erode(), 1, 1, (samples) => Math.min(...samples)],
    ]
    for (const [filter, rx, ry, reduce] of cases) {
      const expected = new Uint8Array(width * height * channels)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          for (let c = 0; c < channels; c++) {
            const samples: number[] = []
            for (let dy = -ry; dy <= ry; dy++)
              for (let dx = -rx; dx <= rx; dx++) {
                const col = Math.max(0, Math.min(width - 1, x + dx))
                const row = Math.max(0, Math.min(height - 1, y + dy))
                samples.push(Number(data[row * stride + col * channels + c]))
              }
            expected[(y * width + x) * channels + c] =
              c === 3 ? Number(data[y * stride + x * channels + c]) : reduce(samples)
          }
      const actual = await base.filter(filter).toRaw()
      expect(actual.format).toBe(format)
      expect(actual.data, filter.type).toEqual(expected)
    }
    expect(data).toEqual(original)
  },
)

it('matches Jimp and Sharp on an asymmetric convolution with replicated edges', async () => {
  const raw = { width: 13, height: 17, channels: 4 } as const
  const data = randomBytes(raw.width * raw.height * 4)
  for (let i = 3; i < data.length; i += 4) data[i] = 255
  const kernel = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 0, 0],
  ]
  const config = { width: 3, height: 3, kernel: kernel.flat() }
  const reference = new Jimp({ ...raw, data: Buffer.from(data) }).convolution(kernel)
  const expected = await sharp(data, { raw }).convolve(config).raw().toBuffer()
  const output = await images
    .fromRaw(data, { ...raw, format: 'rgba8' })
    .filter(convolve(config))
    .toRaw()
  expect(output.data).toEqual(new Uint8Array(reference.bitmap.data))
  expect(output.data).toEqual(new Uint8Array(expected))
})

it('snapshots kernels, normalizes positive sums, and saturates signed results', async () => {
  const kernel = new Float32Array([1, 2, 1])
  const filter = convolve({ width: 3, height: 1, kernel })
  kernel.fill(0)
  const input = gray(0, 40, 240, 255)
  const pipeline = input.filter(filter)
  const [a, b] = await Promise.all([pipeline.toRaw(), pipeline.toRaw()])
  expect([...a.data]).toEqual([10, 80, 194, 251])
  expect(b).toEqual(a)
  const gradient = convolve({ width: 3, height: 1, kernel: [-1, 0, 1], offset: 128 })
  expect([...(await gray(0, 255, 0).filter(gradient).toRaw()).data]).toEqual([255, 128, 0])
  expect([
    ...(
      await gray(7)
        .filter(median(31))
        .filter(dilate({ radius: 15 }))
        .toRaw()
    ).data,
  ]).toEqual([7])
})

it.each([3, 5])(
  'matches Sharp median(%i) on RGB pixels including the outer edges',
  async (size) => {
    const raw = { width: 20, height: 18, channels: 3 } as const
    const input = randomBytes(raw.width * raw.height * raw.channels)
    const reference = await sharp(input, { raw }).median(size).raw().toBuffer()
    const output = await images
      .fromRaw(input, { ...raw, format: 'rgb8' })
      .filter(median(size))
      .toRaw()
    expect(output.data).toEqual(new Uint8Array(reference))
  },
)

it.each(['dilate', 'erode'] as const)(
  'matches Sharp %s for black features on a white mask',
  async (type) => {
    const raw = { width: 10, height: 11, channels: 1 } as const
    const input = randomBytes(raw.width * raw.height).map((v) => (v < 90 ? 0 : 255))
    const reference = await sharp(input, { raw })[type]().greyscale().raw().toBuffer()
    const filter = type === 'dilate' ? dilate : erode
    const output = await images
      .fromRaw(input, { ...raw, format: 'gray8' })
      .filter(filter({ foreground: 'dark' }))
      .toRaw()
    expect(output.data).toEqual(new Uint8Array(reference))
  },
)

it('supports opening and closing, including alpha-only masks with hidden RGB', async () => {
  const dots = gray(0, 0, 255, 0, 0)
  expect([...(await dots.filter(erode()).filter(dilate()).toRaw()).data]).toEqual([0, 0, 0, 0, 0])
  const gaps = gray(255, 255, 0, 255, 255)
  expect([...(await gaps.filter(dilate()).filter(erode()).toRaw()).data]).toEqual([
    255, 255, 255, 255, 255,
  ])
  const mask = rgba(1, 2, 3, 0, 4, 5, 6, 101, 7, 8, 9, 30)
  const output = await mask.filter(dilate({ channel: 'alpha' })).toRaw()
  expect([...output.data]).toEqual([1, 2, 3, 101, 4, 5, 6, 101, 7, 8, 9, 101])
})

it('keeps threshold equality, shape and alpha and allows independent channels', async () => {
  const image = rgba(255, 0, 0, 64, 0, 255, 0, 0)
  expect([...(await image.filter(threshold()).toRaw()).data]).toEqual([
    0, 0, 0, 64, 255, 255, 255, 0,
  ])
  expect([...(await image.filter(threshold(255, { grayscale: false })).toRaw()).data]).toEqual([
    255, 0, 0, 64, 0, 255, 0, 0,
  ])
  expect([...(await gray(127, 128, 129).filter(threshold()).toRaw()).data]).toEqual([0, 255, 255])
})

it('snapshots RGB coefficients, preserves or explicitly mixes alpha, and clamps sepia', async () => {
  const matrix = [
    [0, 0, 1],
    [0, 1, 0],
    [1, 0, 0],
  ]
  const swap = recomb(matrix)
  matrix[0]?.fill(0)
  const image = rgba(15, 95, 200, 80)
  expect([...(await image.filter(swap).toRaw()).data]).toEqual([200, 95, 15, 80])
  const mix = recomb([
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0.5, 0.25],
  ])
  expect([...(await image.filter(mix).toRaw()).data]).toEqual([15, 95, 200, 120])
  expect([...(await rgb(255, 255, 255, 255, 0, 0).filter(sepia()).toRaw()).data]).toEqual([
    255, 255, 239, 100, 89, 69,
  ])
})

it('applies normalized RGBA biases like ImageScript and rejects ragged or overflowing rows', async () => {
  const matrix = [
    [-1, 0, 0, 0, 1],
    [0, 1, 0, 0, -0.2],
    [1, 0, 1, 0, 0.1],
    [0, 0, 0, 0.5, 0.25],
  ]
  const input = rgba(25, 50, 255, 160, 12, 90, 5, 0)
  const reference = new ImageScript(2, 1)
  reference.bitmap = new Uint8Array((await input.toRaw()).data)
  const expected = reference.colorMatrix(matrix.flat()).bitmap
  const filter = recomb(matrix)
  matrix[0]?.fill(0)
  expect([...(await input.filter(filter).toRaw()).data]).toEqual([...expected])
  expect(() => recomb([...matrix.slice(0, 3), [0, 1, 2, 3]])).toThrow()
  expect(() => recomb([...matrix.slice(0, 3), [0, 1, 2, 3, Number.MAX_VALUE]])).toThrow()
})

it('keeps a tall filter chain streaming and observes crop order, cancellation and PNG output', async () => {
  const width = 5,
    height = 4096
  const input = images.fromRaw(randomBytes(width * height), { width, height, format: 'gray8' })
  const cropped = input.crop({ x: 1, y: 12, width: 3, height: 4010 })
  const chain = cropped.filter(median(5)).filter(dilate()).filter(erode()).filter(threshold())
  const plan = await explainImage(chain.png())
  expect(
    plan.precision.stages
      .filter((s) => ['median', 'dilate', 'erode', 'threshold'].includes(s.operation))
      .map((s) => [s.operation, s.memoryClass]),
  ).toEqual(['median', 'dilate', 'erode', 'threshold'].map((op) => [op, 'streaming-rows']))
  const decoded = await images.open(await chain.png().toUint8Array())
  expect((await decoded.toRaw()).data).toEqual((await chain.toRaw()).data)
  await expect(chain.toRaw({ signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: 'AbortError',
  })
  const line = gray(0, 100, 0)
  const crop = { x: 1, y: 0, width: 1, height: 1 }
  expect([...(await line.filter(median()).crop(crop).toRaw()).data]).toEqual([0])
  expect([...(await line.crop(crop).filter(median()).toRaw()).data]).toEqual([100])
})

it('rejects incompatible formats but accepts byte animations', async () => {
  const error = { code: 'UNSUPPORTED_OPERATION' }
  await expect(
    images
      .fromRaw(Uint16Array.of(1000), { width: 1, height: 1, format: 'gray16' })
      .filter(median())
      .toRaw(),
  ).rejects.toMatchObject(error)
  await expect(gray(1).filter(sepia()).toRaw()).rejects.toMatchObject(error)
  await expect(
    explainImage(
      gray(1)
        .filter(erode({ channel: 'alpha' }))
        .png(),
    ),
  ).rejects.toMatchObject(error)
  const animation = await images.open(syntheticAnimatedGif(), { animated: true })
  expect((await animation.filter(median()).gif().toBuffer()).length).toBeGreaterThan(0)
})

it('validates filter settings before reading pixels or allocating a row window', () => {
  const unit = { width: 1, height: 1, kernel: [1] }
  for (const invalid of [
    () => convolve({ ...unit, height: 2 }),
    () => convolve({ ...unit, width: 33 }),
    () => convolve({ ...unit, kernel: [] }),
    () => convolve({ ...unit, kernel: [Number.NaN] }),
    () => convolve({ ...unit, kernel: [Number.MAX_VALUE] }),
    () => convolve({ ...unit, scale: 0 }),
    () => convolve({ ...unit, offset: Infinity }),
    () => median(0),
    () => median(2),
    () => median(33),
    () => dilate({ radius: 0 }),
    () => erode({ radius: 16 }),
    () => threshold(-1),
    () => threshold(256),
    () => recomb([[1]]),
    () =>
      recomb([
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, NaN],
      ]),
    // @ts-expect-error Invalid foreground from plain JavaScript.
    () => dilate({ foreground: 'unknown' }),
    // @ts-expect-error Incomplete filter from plain JavaScript.
    () => gray(1).filter({ type: 'median' }),
  ])
    expect(invalid).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
})

it('preserves identity and applies a wider square to a single alpha channel', async () => {
  const input = rgba(9, 0, 0, 10, 8, 0, 0, 40, 7, 0, 0, 85, 6, 0, 0, 50)
  expect(await input.filter(median(1)).toRaw()).toEqual(await input.toRaw())
  const output = await input.filter(erode({ channel: 'alpha', radius: 2 })).toRaw()
  expect([...output.data]).toEqual([9, 0, 0, 10, 8, 0, 0, 10, 7, 0, 0, 10, 6, 0, 0, 40])
})

it('emits output after the combined filter radius, releasing recycled decoder rows', async () => {
  const width = 7,
    height = 127
  let decoded = 0,
    released = 0,
    written = 0,
    ahead = 0
  const codec: ImageCodec = {
    format: 'scan',
    mimeTypes: ['image/x-scan'],
    minimumBytes: 1,
    detect: () => true,
    metadata: async () => ({
      width,
      height,
      format: 'scan',
      mimeType: 'image/x-scan',
      hasAlpha: false,
    }),
    createDecoder: async () => ({
      width,
      height,
      pixelFormat: 'gray8',
      capabilities: {
        sequential: true,
        regionDecode: false,
        scaledDecode: false,
        progressive: false,
      },
      async *decode(): AsyncGenerator<PixelBlock> {
        const data = new Uint8Array(width)
        for (let y = 0; y < height; y++) {
          data.fill(y)
          decoded++
          yield {
            x: 0,
            y,
            width,
            height: 1,
            stride: width,
            format: 'gray8',
            data,
            release() {
              data.fill(255)
              released++
            },
          }
        }
      },
    }),
    encoderPixelFormats: ['gray8'],
    createEncoder: async () => ({
      async write(block) {
        ahead = Math.max(ahead, decoded - written)
        for (let y = 0; y < block.height; y++) {
          expect(block.data[block.stride * y]).toBe(Math.max(0, written - 1))
          written++
        }
      },
      async finish() {},
    }),
  }
  const input = await createImageLibrary([codec]).open(Uint8Array.of(1))
  await input
    .filter(median(7))
    .filter(convolve({ width: 1, height: 3, kernel: [1, 0, 0] }))
    .toBuffer()
  expect(written).toBe(height)
  expect(released).toBe(height)
  expect(ahead).toBe(1 + 3 + 1)
})
