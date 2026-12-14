import { Jimp } from 'jimp'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import { border, extend } from '../src/geometry.ts'
import { createImageLibrary, type PixelBlock } from '../src/index.ts'
import { roundCorners, roundedMask, trimBounds } from '../src/rgba.ts'
import { trim } from '../src/smart-crop.ts'

const images = createImageLibrary([pngCodec])
const gray = (width: number, height: number) =>
  images.fromRaw(
    Uint8Array.from({ length: width * height }, (_, i) => (i * 31) % 255),
    { width, height, format: 'gray8' },
  )
const unsupported = { code: 'UNSUPPORTED_OPERATION' }
const invalid = { code: 'INVALID_INPUT' }

it('creates transparent and solid canvases using the Jimp RGBA order, with no source bitmap', async () => {
  const blank = images.create({ width: 2, height: 3 })
  expect((await blank.toRaw()).data).toEqual(new Uint8Array(24))
  const width = 37,
    height = 2003
  const fixture = new Jimp({ width, height, color: 0x12345678 })
  const canvas = images.create({ width, height, background: '#12345678' })
  expect(await canvas.metadata()).toMatchObject({
    width,
    height,
    hasAlpha: true,
    channels: 4,
    bitDepth: 8,
  })
  const pixels = await canvas.toRaw()
  expect(Buffer.from(pixels.data)).toEqual(fixture.bitmap.data)
  const large = images.create({
    width: 10000,
    height: 10000,
    background: '#ff00aa',
    limits: { maxInputBytes: 4 },
  })
  const cropped = large.crop({ x: 9998, y: 9999, width: 2, height: 1 })
  expect([...(await cropped.toRaw()).data]).toEqual([255, 0, 170, 255, 255, 0, 170, 255])
  const reopened = await images.open(await cropped.png().toUint8Array())
  expect((await reopened.toRaw({ format: 'rgba8' })).data).toEqual((await cropped.toRaw()).data)
})

it('adds asymmetric transparent padding or a uniform solid border after earlier operations', async () => {
  const photo = gray(4, 3).crop({ x: 1, y: 1, width: 2, height: 1 })
  const framed = photo.warp(extend({ left: 1, right: 2, top: 2, bottom: 1 }))
  expect(await framed.metadata()).toMatchObject({ width: 5, height: 4, hasAlpha: true })
  const result = await framed.toRaw()
  const expected = new Uint8Array(5 * 4 * 4)
  expected.set([155, 155, 155, 255, 186, 186, 186, 255], 44)
  expect(result.data).toEqual(expected)
  const filled = framed.warp(border(2, '#80321480'))
  expect(await filled.metadata()).toMatchObject({ width: 9, height: 8 })
  expect([...(await filled.toRaw()).data.slice(0, 4)]).toEqual([128, 50, 20, 128])
  expect((await filled.crop({ x: 2, y: 2, width: 5, height: 4 }).toRaw()).data).toEqual(expected)
  expect(await photo.warp(extend(0)).toRaw()).toEqual(await photo.toRaw())
  expect(
    (await explainImage(filled.png())).precision.stages
      .filter((s) => s.operation === 'warp')
      .map((s) => s.memoryClass),
  ).toEqual(['streaming-rows', 'streaming-rows'])
})

it.each(['mirror', 'repeat', 'copy', 'background'] as const)(
  'matches Sharp %s extension beyond the input edges',
  async (extendWith) => {
    const raw = { width: 5, height: 3, channels: 4 } as const
    const data = Uint8Array.from({ length: raw.width * raw.height * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : i * 3,
    )
    const options = {
      top: 7,
      bottom: 5,
      left: 8,
      right: 6,
      extendWith,
      background: '#123456',
    } as const
    const expected = await sharp(data, { raw }).extend(options).raw().toBuffer()
    const actual = await images
      .fromRaw(data, { ...raw, format: 'rgba8' })
      .warp(extend(options))
      .toRaw()
    expect(actual).toMatchObject({ width: 19, height: 15 })
    expect(Buffer.from(actual.data)).toEqual(expected)
  },
)

it.each(['mirror', 'repeat', 'copy'] as const)(
  'handles tall %s extension, including the temporary storage path',
  async (extendWith) => {
    const width = 7,
      height = 317,
      top = 5,
      bottom = 10
    const input = gray(width, height)
    const output = input.warp(extend({ top, bottom, extendWith }))
    const plan = await explainImage(output.png())
    expect(plan.precision.stages.find((s) => s.operation === 'warp')?.memoryClass).toBe(
      extendWith === 'repeat' ? 'temporary-storage' : 'streaming-rows',
    )
    const pixels = await output.toRaw()
    const data = (await input.toRaw()).data
    const expected = await sharp(Buffer.from(data), { raw: { width, height, channels: 1 } })
      .extend({ top, bottom, extendWith })
      .greyscale()
      .raw()
      .toBuffer()
    expect(Buffer.from(pixels.data)).toEqual(expected)
    if (extendWith === 'repeat') {
      await expect(
        input.warp(extend({ top, extendWith, maxMemoryBytes: 0 })).toRaw(),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
  },
)

it('matches collected corner coverage, preserving hidden colors and snapshotting individual radii', async () => {
  const radius = { topLeft: 20, bottomLeft: 5, bottomRight: 8 }
  const image = images.create({ width: 17, height: 33, background: '#103060a3' })
  const expected = roundCorners(await image.toRaw(), { radius })
  const mask = roundedMask({ radius })
  radius.topLeft = 0
  expect(await image.composite(mask).toRaw()).toEqual(expected)
  expect(await image.composite(mask, { opacity: 0 }).toRaw()).toEqual(await image.toRaw())
  const half = await image.composite(mask, { opacity: 0.5 }).toRaw()
  expect(half.data[3]).toBe(82)
  expect(half.data[0]).toBe(16)
  await expect(gray(3, 3).composite(mask).toRaw()).rejects.toMatchObject(unsupported)
  expect(() => image.composite(mask, { left: 1 })).toThrow(expect.objectContaining(invalid))
})

it('trims after transformations with tolerance, clipped padding and premultiplied comparisons', async () => {
  const pixels = Uint8Array.of(250, 250, 250, 255, 255, 255, 244, 244, 244, 255, 255, 255)
  const rgb = images.fromRaw(pixels, { width: 4, height: 1, format: 'rgb8' })
  const selected = await trim(rgb, { threshold: 5, background: '#ffffff' })
  expect(selected.region).toEqual({ x: 2, y: 0, width: 1, height: 1 })
  expect([...(await selected.image.toRaw()).data]).toEqual([244, 244, 244])
  expect((await trim(rgb, { threshold: 5, padding: 2 })).region.width).toBe(4)
  const transformed = rgb
    .grayscale()
    .warp(extend({ left: 3, top: 7, right: 4, bottom: 9, background: '#abcdef00' }))
  const result = await trim(transformed, { padding: 1 })
  expect(result.region).toEqual({ x: 2, y: 6, width: 6, height: 3 })
  expect(result.region).toEqual(trimBounds(await transformed.toRaw(), { padding: 1 }).region)
  const hidden = images.fromRaw(Uint8Array.of(0, 0, 0, 0, 255, 255, 255, 0), {
    width: 2,
    height: 1,
    format: 'rgba8',
  })
  expect(await trim(hidden)).toMatchObject({
    region: { x: 0, y: 0, width: 2, height: 1 },
    empty: true,
  })
  expect((await trim(gray(1, 4))).region).toEqual({ x: 0, y: 1, width: 1, height: 3 })
})

it('releases recycled padded rows and remembers the first color for trim', async () => {
  let released = 0
  const height = 4000
  const image = await createImageLibrary([
    {
      format: 'test',
      minimumBytes: 1,
      mimeTypes: ['image/test'],
      detect: () => true,
      metadata: async () => ({
        width: 2,
        height,
        format: 'test',
        hasAlpha: true,
        mimeType: 'image/test',
      }),
      createDecoder: async () => ({
        width: 2,
        height,
        pixelFormat: 'rgba8',
        capabilities: {
          sequential: true,
          regionDecode: false,
          scaledDecode: false,
          progressive: false,
        },
        async *decode(): AsyncGenerator<PixelBlock> {
          const data = new Uint8Array(12)
          for (let y = 0; y < height; y++) {
            if (released !== y) throw new Error('Held decoder row')
            data.fill(255)
            if (y === height - 2) data[4] = 0
            yield {
              x: 0,
              y,
              width: 2,
              height: 1,
              stride: 12,
              format: 'rgba8',
              data,
              release() {
                data.fill(1)
                released++
              },
            }
          }
        },
      }),
    },
  ]).open(Uint8Array.of(1))
  expect((await trim(image)).region).toEqual({ x: 1, y: height - 2, width: 1, height: 1 })
  expect(released).toBe(height)
})

it('enforces limits, rejects invalid inputs and respects cancellation', async () => {
  const image = images.create({ width: 4, height: 3, limits: { maxWidth: 4 } })
  const signal = AbortSignal.abort()
  for (const make of [
    () => extend(-1),
    () => extend({ right: 0.5 }),
    () => extend({ top: NaN }),
    () => border(2, '#bad'),
    () => roundedMask({ radius: -1 }),
    () => images.create({ width: 1, height: 1, background: '#bad' }),
  ])
    expect(make).toThrow(expect.objectContaining(invalid))
  expect(() => images.create({ width: 10, height: 10, limits: { maxPixels: 50 } })).toThrow(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  )
  await expect(image.warp(extend(1)).toRaw()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  await expect(trim(image, { padding: -1 })).rejects.toMatchObject(invalid)
  await expect(trim(image, { threshold: 256 })).rejects.toMatchObject(invalid)
  await expect(trim(image, { signal })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(trim(image.png())).rejects.toMatchObject(unsupported)
  const full = images.fromRaw(Uint16Array.of(1000), { width: 1, height: 1, format: 'gray16' })
  await expect(trim(full)).rejects.toMatchObject(unsupported)
  await expect(full.warp(extend(1)).toRaw()).rejects.toMatchObject(unsupported)
})
