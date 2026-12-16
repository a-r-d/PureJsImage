import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'

import { avifHighBitExpandedFixtureDirectory } from '../benchmark/avif/high-bit-expanded-fixtures.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { explainImage } from '../src/explain.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

const preserve = { colorOutput: 'preserve' } as const
const fixture = (name: string) => readFile(join(avifHighBitExpandedFixtureDirectory, name))

it.each([10, 12] as const)(
  'preserves every %i-bit RGB and alpha sample through raw, resize, PNG and AVIF',
  async (bitDepth) => {
    const width = 7,
      height = 77
    const data = Uint16Array.from({ length: width * height * 4 }, (_, i) => i * 1411 + 17)
    data.set([0, 65535, 32768, 0, 32896, 32968, 65535, 65535])
    const maximum = (1 << bitDepth) - 1
    const expected = data.map((v) =>
      Math.round((Math.round((v * maximum) / 65535) * 65535) / maximum),
    )
    const raw = { width, height, format: 'rgba16' } as const
    const options = { bitDepth, lossless: 'rgb' } as const
    const bytes = await Image.fromRaw(data, raw).avif(options).toUint8Array()
    const image = await Image.open(bytes, preserve)
    expect((await image.toRaw()).data).toEqual(expected)
    expect((await explainImage(image.png())).precision.outputFormat).toBe('rgba16')
    expect(await image.avif(options).toUint8Array()).toEqual(bytes)
    const png = await Image.open(await image.png().toUint8Array())
    expect(await png.metadata()).toMatchObject({ bitDepth: 16, hasAlpha: true })
    expect((await png.toRaw()).data).toEqual(expected)
    const resize = { width: 2, height: 4 }
    expect(await image.resize(resize).toRaw()).toEqual(
      await Image.fromRaw(expected, raw).resize(resize).toRaw(),
    )
    const display = await (await Image.open(bytes)).toRaw()
    expect(display.format).toBe('rgba8')
    expect((await image.toRaw({ format: 'rgba8' })).data).toEqual(display.data)
  },
)

it.each([
  ['filtered-lossy-10bpc-yuv444-96x64.avif', 10],
  ['filtered-lossy-12bpc-yuv444-64x64.avif', 12],
] as const)(
  'matches native libheif samples in %s across filtered, released bands',
  async (name, depth) => {
    const bytes = await fixture(name)
    const decoder = await avifCodec.createDecoder?.(
      new MemorySource(bytes),
      defaultImageLimits,
      preserve,
    )
    if (!decoder) throw new Error('AVIF decoder unavailable')
    const area = { x: 3, y: 11, width: 53, height: 51 }
    const oracle = await sharp(bytes).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
    const rgb = new Uint16Array(oracle.buffer, oracle.byteOffset, oracle.byteLength / 2)
    const maximum = (1 << depth) - 1
    let rows = 0,
      maxDifference = 0
    for await (const block of decoder.decode(area)) {
      expect(block).toMatchObject({ format: 'rgba16', stride: area.width * 8, y: rows })
      expect(block.height).toBeLessThanOrEqual(32)
      const samples = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let y = 0; y < block.height; y++) {
        for (let x = 0; x < area.width; x++) {
          const pixel = (area.y + rows + y) * decoder.width + area.x + x
          for (let c = 0; c < 3; c++) {
            const word = samples.getUint16(y * block.stride + x * 8 + c * 2)
            const sample = Math.round((word * maximum) / 65535)
            const expected = (rgb[pixel * 3 + c] ?? 0) >>> (16 - depth)
            maxDifference = Math.max(maxDifference, Math.abs(sample - expected))
          }
        }
      }
      rows += block.height
      block.release?.()
    }
    expect(rows).toBe(area.height)
    expect(maxDifference).toBeLessThanOrEqual(1)
  },
)

it.each([
  'coded-lossless-10bpc-yuv420-32x24.avif',
  'filter-free-lossy-12bpc-yuv422-32x24.avif',
  'alpha-full-12bpc-64x48.avif',
])('keeps sub-byte precision and the existing display conversion for %s', async (name) => {
  const bytes = await fixture(name)
  const image = await Image.open(bytes, preserve)
  const native = await image.toRaw()
  expect(native.format).toBe('rgba16')
  expect(native.data.some((v) => v % 257 !== 0)).toBe(true)
  expect((await image.to8Bit().toRaw()).data).toEqual(
    (await (await Image.open(bytes)).toRaw()).data,
  )
})

it('keeps HDR tone mapping and 8-bit still output in the display format', async () => {
  const display = await Image.create({ width: 3, height: 1 }).avif().toUint8Array()
  for (const bytes of [display, await fixture('identity-pq-10bpc-yuv444-16x12.avif')]) {
    const native = await (await Image.open(bytes, preserve)).toRaw()
    expect(native.format).toBe('rgba8')
    expect(native).toEqual(await (await Image.open(bytes)).toRaw())
  }
})

it('accounts for the full 16-bit source when checking decoded byte limits before resizing', async () => {
  const bytes = await fixture('lossless-identity-16x12-10bpc.avif')
  const limits = { maxDecodedBytes: 16 * 12 * 8 - 1 }
  const display = await Image.open(bytes, { limits })
  expect((await display.toRaw()).format).toBe('rgba8')
  const native = await Image.open(bytes, { ...preserve, limits })
  await expect(native.resize({ width: 2 }).png().toUint8Array()).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})

it('keeps 12-bit RGBA unchanged through a crop spanning four grid cells', async () => {
  const width = 69,
    height = 71
  const data = Uint16Array.from({ length: width * height * 4 }, (_, i) => i * 473 + 17)
  const raw = Image.fromRaw(data, { width, height, format: 'rgba16' })
  const options = { bitDepth: 12, lossless: 'rgb' } as const
  const area = { x: 61, y: 56, width: 8, height: 15 }
  const expected = await Image.open(await raw.avif(options).toUint8Array(), preserve)
  const bytes = await raw.avif({ ...options, tileSize: 64 }).toUint8Array()
  const grid = await Image.open(bytes, preserve)
  const region = await grid.crop(area).toRaw()
  expect(region.format).toBe('rgba16')
  expect(region.data).toEqual((await expected.crop(area).toRaw()).data)
  const full = await grid.toRaw()
  expect(full.data).toEqual((await expected.toRaw()).data)
  const oracle = await sharp(bytes).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
  const samples = new Uint16Array(oracle.buffer, oracle.byteOffset, oracle.byteLength / 2)
  expect(samples.map((v) => v >>> 4)).toEqual(data.map((v) => Math.round((v * 4095) / 65535)))
})

it('plans PNG storage separately from AVIF coded depth and explicit pixel conversions', async () => {
  const bytes = await fixture('lossless-identity-16x12-10bpc.avif')
  const display = await Image.open(bytes)
  const native = await Image.open(bytes, preserve)
  const hdr = await Image.open(await fixture('identity-pq-10bpc-yuv444-16x12.avif'), preserve)
  const raw = Image.fromRaw(Uint16Array.of(20, 400, 12000), {
    width: 1,
    height: 1,
    format: 'rgb16',
  })
  expect((await display.metadata()).bitDepth).toBe(10)
  expect((await native.metadata()).bitDepth).toBe(10)
  for (const [input, bitDepth, hasAlpha] of [
    [display, 8, true],
    [native, 16, true],
    [await Image.open(bytes, { ...preserve, animated: true }), 16, true],
    [await Image.open(bytes, { ...preserve, animated: true, delayMs: 50 }), 8, true],
    [native.to8Bit(), 8, true],
    [display.convertPixelFormat({ format: 'rgba16' }), 16, true],
    [hdr, 8, true],
    [raw, 16, false],
  ] as const) {
    const output = input.png()
    const result = await Image.open(await output.toUint8Array())
    expect(await output.metadata()).toMatchObject({ bitDepth, hasAlpha })
    expect(await result.metadata()).toMatchObject({ bitDepth, hasAlpha })
  }
})
