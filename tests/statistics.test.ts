import sharp from 'sharp'
import { expect, it } from 'vitest'
import { gifCodec } from '../src/codec-entries/gif.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import { invert, threshold } from '../src/filters.ts'
import { createImageLibrary, type ImageCodec, type PixelBlock } from '../src/index.ts'
import {
  dominantColor,
  histogram,
  normalize,
  otsu,
  otsuThreshold,
  palette,
  stats,
} from '../src/statistics.ts'
import { syntheticAnimatedGif } from './helpers/animated-fixtures.ts'

const images = createImageLibrary([pngCodec, gifCodec])
const gray = (...samples: number[]) =>
  images.fromRaw(Uint8Array.from(samples), { width: samples.length, height: 1, format: 'gray8' })
const rgba = (...samples: number[]) =>
  images.fromRaw(Uint8Array.from(samples), {
    width: samples.length / 4,
    height: 1,
    format: 'rgba8',
  })

it('matches Sharp channel moments and coordinates, ignoring stride padding', async () => {
  const raw = { width: 2, height: 2, channels: 4 } as const
  const padded = Uint8Array.of(
    1,
    245,
    61,
    0,
    21,
    135,
    91,
    83,
    255,
    0,
    18,
    20,
    210,
    255,
    51,
    77,
    22,
    39,
    255,
    0,
  )
  const original = padded.slice()
  const input = images.fromRaw(padded, { ...raw, format: 'rgba8', stride: 10, ownership: 'borrow' })
  const reference = await sharp(
    padded.filter((_, i) => i % 10 < 8),
    { raw },
  ).stats()
  const report = await stats(input)
  expect(report).toMatchObject({ width: 2, height: 2, pixels: 4, format: 'rgba8', isOpaque: false })
  for (const [i, { stdev, ...channel }] of reference.channels.entries()) {
    expect(report.channels[i]).toMatchObject(channel)
    expect(report.channels[i]?.stdev).toBeCloseTo(stdev, 10)
  }
  const counts = await histogram(input)
  expect(counts.channels).toEqual(report.channels.map((c) => c.histogram))
  expect(counts.luma).toEqual(report.luma.histogram)
  expect(counts.channels[0]?.[1]).toBe(1)
  expect(counts.channels[3]?.[255]).toBe(1)
  expect(padded).toEqual(original)
})

it.each([
  [3, 2],
  [1, 6],
  [6, 1],
  [2, 3],
] as const)(
  'matches Sharp gray entropy and sharpness on %i × %i edge pixels',
  async (width, height) => {
    const data = Uint8Array.of(1, 2, 4, 4, 99, 10)
    const input = images.fromRaw(data, { width, height, format: 'gray8' })
    const reference = await sharp(data, { raw: { width, height, channels: 1 } }).stats()
    const actual = await stats(input)
    expect(actual.entropy).toBeCloseTo(reference.entropy, 5)
    expect(actual.sharpness).toBeCloseTo(reference.sharpness, 5)
    expect(actual.isOpaque).toBe(true)
    expect(actual.channels).toEqual([actual.luma])
    expect(actual.luma.histogram[4]).toBe(2)
  },
)

it('defines singletons, flat channels and first extrema', async () => {
  const one = await stats(gray(79))
  expect(one).toMatchObject({
    entropy: 0,
    sharpness: 0,
    otsuThreshold: 128,
    luma: { sum: 79, stdev: 0, mean: 79 },
  })
  const sample = gray(9, 17, 17, 9)
  expect((await stats(sample)).luma).toMatchObject({ minX: 0, maxX: 1 })
  expect((await (await normalize(gray(76, 76))).toRaw()).data).toEqual(Uint8Array.of(76, 76))
  expect((await (await otsu(gray(128))).toRaw()).data).toEqual(Uint8Array.of(255))
})

it('excludes transparent pixels only from the palette and orders tied buckets by RGB', async () => {
  const input = rgba(
    255,
    255,
    255,
    0,
    16,
    32,
    48,
    1,
    18,
    36,
    50,
    255,
    0,
    0,
    255,
    255,
    255,
    0,
    0,
    200,
  )
  const dominant = { r: 17, g: 34, b: 49, count: 2 }
  const colors = [dominant, { r: 0, g: 0, b: 255, count: 1 }, { r: 255, g: 0, b: 0, count: 1 }]
  expect(await palette(input)).toEqual(colors)
  expect(await dominantColor(input)).toEqual(dominant)
  const result = await stats(input, { colors: 2 })
  expect(result.palette).toEqual(colors.slice(0, 2))
  expect(result.dominant).toEqual(dominant)
  expect(result.luma.histogram[255]).toBe(1)
  expect(result.channels[0]?.histogram[255]).toBe(2)
  const empty = rgba(7, 8, 9, 0)
  expect(await stats(empty)).toMatchObject({ dominant: null, palette: [] })
  expect(await dominantColor(empty)).toBeNull()
  expect(await palette(empty)).toEqual([])
})

it('keeps a solid palette when a square is laid out as a single row or column', async () => {
  const data = Uint8Array.from({ length: 40_000 * 3 }, (_, i) => (i % 3 === 0 ? 255 : 0))
  const red = { r: 255, g: 0, b: 0, count: 40_000 }
  for (const width of [200, 40_000, 1]) {
    const image = images.fromRaw(data, { width, height: 40_000 / width, format: 'rgb8' })
    expect(await palette(image)).toEqual([red])
    expect(await dominantColor(image)).toEqual(red)
  }
})

it('ranks a full RGB table deterministically and keeps the same buckets for gray', async () => {
  const data = new Uint8Array(4096 * 3)
  for (let i = 0; i < 4096; i++) {
    data[i * 3] = (i >> 8) * 16
    data[i * 3 + 1] = ((i >> 4) & 15) * 16
    data[i * 3 + 2] = (i & 15) * 16
  }
  const image = images.fromRaw(data, { width: 64, height: 64, format: 'rgb8' })
  const info = await stats(image, { colors: 256 })
  expect(info.isOpaque).toBe(true)
  expect(info.channels).toHaveLength(3)
  expect(info.palette).toHaveLength(256)
  expect(info.palette[255]).toEqual({ r: 0, g: 240, b: 240, count: 1 })
  expect(info.dominant).toEqual({ r: 0, g: 0, b: 0, count: 1 })
  const grayRamp = gray(...Array.from({ length: 256 }, (_, i) => i))
  const ramp = await palette(grayRamp, { colors: 256 })
  expect(ramp).toHaveLength(16)
  expect(ramp[15]).toEqual({ r: 248, g: 248, b: 248, count: 16 })
  expect(await palette(grayRamp.convertPixelFormat({ format: 'rgb8' }), { colors: 256 })).toEqual(
    ramp,
  )
})

it('uses a consistent inclusive cutoff for measurements, manual and Otsu filters', async () => {
  const input = rgba(255, 0, 0, 63, 0, 255, 0, 0, 0, 0, 255, 255)
  const measurement = await stats(input)
  expect(measurement.luma.histogram[54]).toBe(1)
  expect(measurement.otsuThreshold).toBe(55)
  expect(await otsuThreshold(input)).toBe(55)
  expect(await (await otsu(input)).toRaw()).toEqual(await input.filter(threshold(55)).toRaw())
  expect(await otsuThreshold(gray(0, 0, 1, 1))).toBe(1)
  expect(await otsuThreshold(gray(0, 20, 30, 190, 210, 255))).toBe(31)
  expect((await (await otsu(gray(254, 255))).toRaw()).data).toEqual(Uint8Array.of(0, 255))
})

it('normalizes channels or luma, leaves alpha alone and clips selected percentiles', async () => {
  const input = rgba(10, 31, 200, 0, 60, 31, 150, 100, 110, 31, 100, 255)
  const normalized = await normalize(input)
  expect([...(await normalized.toRaw()).data]).toEqual([
    0, 31, 255, 0, 128, 31, 128, 100, 255, 31, 0, 255,
  ])
  const plan = await explainImage(normalized.png())
  expect(plan.precision.stages).toContainEqual(
    expect.objectContaining({ operation: 'normalize', memoryClass: 'streaming-rows' }),
  )
  const clipped = await normalize(gray(0, 40, 50, 60, 255), { lower: 20, upper: 80 })
  expect([...(await clipped.toRaw()).data]).toEqual([0, 0, 128, 255, 255])
  const photo = rgba(10, 10, 10, 91, 25, 15, 20, 50, 30, 30, 30, 0)
  const stretched = await normalize(photo, { mode: 'luma' })
  // The middle sample has luma 17 and is scaled by 89/17.
  expect([...(await stretched.toRaw()).data]).toEqual([
    0, 0, 0, 91, 131, 79, 105, 50, 255, 255, 255, 0,
  ])
  const reopened = await images.open(await normalized.png().toUint8Array())
  expect((await reopened.toRaw()).data).toEqual((await normalized.toRaw()).data)
})

it('measures the current crop, resize and filters in order before encoding', async () => {
  const image = gray(0, 20, 50, 200)
    .crop({ x: 1, y: 0, width: 2, height: 1 })
    .resize({ width: 4, height: 2, kernel: 'nearest' })
    .filter(invert())
  const report = await stats(image)
  expect(report).toMatchObject({ width: 4, height: 2, luma: { min: 205, max: 235, mean: 220 } })
  const normalized = await normalize(image, { mode: 'luma' })
  expect([...(await normalized.toRaw()).data]).toEqual([255, 255, 0, 0, 255, 255, 0, 0])
  expect(await stats(image)).toEqual(report)
})

it('rejects invalid options, cancellation, unsupported precision, animation and encoded images', async () => {
  const invalid = { code: 'INVALID_INPUT' }
  const unsupported = { code: 'UNSUPPORTED_OPERATION' }
  const input = gray(3)
  for (const colors of [0, 1.8, 257, Number.NaN])
    await expect(palette(input, { colors })).rejects.toMatchObject(invalid)
  for (const options of [{ lower: -1 }, { upper: 101 }, { lower: 30, upper: 30 }, { upper: NaN }])
    await expect(normalize(input, options)).rejects.toMatchObject(invalid)
  await expect(stats(input, { signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: 'AbortError',
  })
  await expect(stats(input.png())).rejects.toMatchObject(unsupported)
  await expect(
    stats(images.fromRaw(Uint16Array.of(32768), { width: 1, height: 1, format: 'gray16' })),
  ).rejects.toMatchObject(unsupported)
  await expect(
    otsu(images.fromRaw(Float32Array.of(0.5), { width: 1, height: 1, format: 'grayf32' })),
  ).rejects.toMatchObject(unsupported)
  const animation = await images.open(syntheticAnimatedGif(), { animated: true })
  await expect(histogram(animation)).rejects.toMatchObject(unsupported)
})

it('releases recycled decoder rows on every pass and stops on cancellation or a broken row', async () => {
  const width = 3,
    height = 10000
  let passes = 0,
    decoded = 0,
    released = 0
  const cancel = new AbortController()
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
        passes++
        const data = new Uint8Array(width)
        for (let y = 0; y < height; y++) {
          if (decoded !== released) throw new Error('Decoder row still held')
          data.fill(y % 2 ? 200 : 20)
          decoded++
          if (passes === 6 && y === 3) cancel.abort()
          yield {
            x: 0,
            y,
            width,
            height: 1,
            format: 'gray8',
            stride: passes === 7 ? 0 : width,
            data,
            release() {
              released++
              data.fill(0)
            },
          }
        }
      },
    }),
  }
  const image = await createImageLibrary([codec]).open(Uint8Array.of(1))
  const report = await stats(image)
  expect(report.luma.mean).toBe(110)
  expect(report.sharpness).toBeCloseTo(
    Math.sqrt((width * (2 * 180 ** 2 + (height - 2) * 360 ** 2)) / (width * height - 1)) / 9,
    8,
  )
  expect(passes).toBe(1)
  for (const transform of [normalize, otsu]) {
    const before = passes
    const output = await transform(image)
    expect(passes).toBe(before + 1)
    expect((await stats(output)).luma.mean).toBe(127.5)
    expect(passes).toBe(before + 2)
  }
  expect(released).toBe(5 * height)
  await expect(stats(image, { signal: cancel.signal })).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(released).toBe(decoded)
  await expect(stats(image)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(released).toBe(decoded)
})
