import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { av1ToRgbaRegion } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createAvifEncoder } from '../src/codecs/avif-encode.ts'
import { resolveLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

it('rounds unscaled 4:4:4 like the general converter in a strided RGBA band', async () => {
  const file = await readFile(
    'benchmark/corpus/files/avif/filter-free-lossy-10bpc-yuv444-32x24.avif',
  )
  const { codedImages } = await inspectAvifBitstreams(new MemorySource(file))
  const sequence = codedImages[0]?.sequence
  if (!sequence) throw new Error('Missing AV1 sequence')
  const region = { x: 1, y: 3, width: 15, height: 7 }
  const stride = region.width * 4 + 9
  for (const bitDepth of [8, 10, 12] as const) {
    const plane = (seed: number, scale: number) => {
      const data = bitDepth === 8 ? new Uint8Array(1024) : new Uint16Array(1024)
      for (let i = 0; i < data.length; i++) {
        const x = Math.floor(((i % 32) - region.x) / scale)
        const y = Math.floor((Math.floor(i / 32) - region.y) / scale)
        data[i] = (seed * (123 + x * 19 + y * 103)) & ((1 << bitDepth) - 1)
      }
      return data
    }
    for (const fullRange of [false, true]) {
      const convert = (scale: 1 | 2) => {
        const header = { ...sequence, bitDepth, fullRange, matrixCoefficients: 1 }
        const frame = {
          width: 32,
          height: 32,
          chromaWidth: 32,
          chromaHeight: 32,
          yStride: 32,
          chromaStride: 32,
          y: plane(41, scale),
          u: plane(11, scale),
          v: plane(7, scale),
        }
        const data = new Uint8Array(stride * region.height + 1).fill(193).subarray(1)
        return av1ToRgbaRegion(header, frame, region, header, scale, undefined, {
          data,
          offset: 3,
          stride,
        })
      }
      // Replicating every sample into a 2x2 block leaves its average unchanged.
      expect(convert(1)).toEqual(convert(2))
    }
  }
})

const pixels = (width: number, height: number, opaqueRows: number) => {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (x + y * width) * 4
      data[i] = x * 13 + y * 7
      data[i + 1] = x * 5 + y * 3
      data[i + 2] = x * 17 + y * 37
      data[i + 3] = y < opaqueRows ? 255 : x * 3 + y * 2
    }
  return data
}

it.each([
  [1, 1, 72, 1],
  [155, 131, 72, 2],
  [129, 75, 1, 1],
  [131, 69, 100, 2],
] as const)(
  'writes lossy YUV 4:4:4 at %ix%i, quality %i, effort %i',
  async (width, height, quality, effort) => {
    const source = pixels(width, height, 64)
    const image = Image.fromRaw(source, { width, height, format: 'rgba8' })
    const output = image.avif({ chromaSubsampling: '444', quality, effort })
    const file = await output.toUint8Array()
    const opened = await Image.open(file)
    const expected = { chromaSubsampling: '444', codecProfile: 1 }
    expect(await output.metadata()).toMatchObject(expected)
    expect(await opened.metadata()).toMatchObject({ ...expected, hasAlpha: height > 64 })
    const { codedImages } = await inspectAvifBitstreams(new MemorySource(file))
    for (const item of codedImages) expect(item.configurationMatchesSequence).toBe(true)
    const oracle = await sharp(file).ensureAlpha().raw().toBuffer()
    const raw = (await opened.toRaw()).data
    expect(raw instanceof Uint8Array && oracle.equals(raw)).toBe(true)
    expect(raw.filter((_, i) => i % 4 === 3)).toEqual(source.filter((_, i) => i % 4 === 3))
  },
)

it('retains one-pixel red and blue stripes through palette coding at full chroma resolution', async () => {
  const width = 65,
    height = 67
  const data = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i++) data[i * 3 + ((i % width) % 2) * 2] = 255
  const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
  const file = await image.encode('avif', { chromaSubsampling: '444', quality: 90 }).toUint8Array()
  const oracle = await sharp(file).raw().toBuffer()
  expect(oracle.every((value, i) => Math.abs(value - (data[i] ?? 0)) <= 2)).toBe(true)
  const raw = (await (await Image.open(file)).toRaw()).data
  const rgba = await sharp(file).ensureAlpha().raw().toBuffer()
  expect(raw instanceof Uint8Array && rgba.equals(raw)).toBe(true)
})

it('preserves monochrome output and supports independent lossy alpha or flattening with 4:4:4', async () => {
  const gray = Image.fromRaw(Uint8Array.of(23, 45), { width: 2, height: 1, format: 'gray8' })
  const output = gray.avif({ chromaSubsampling: '444' })
  const expected = { chromaSubsampling: '400', codecProfile: 0 }
  expect(await output.metadata()).toMatchObject(expected)
  expect(await (await Image.open(await output.toUint8Array())).metadata()).toMatchObject(expected)
  const image = Image.fromRaw(pixels(35, 85, 68), { width: 35, height: 85, format: 'rgba8' })
  for (const options of [{ alpha: 70 }, { background: '#00ff00' }] as const) {
    const file = await image.avif({ chromaSubsampling: '444', ...options }).toUint8Array()
    const opened = await Image.open(file)
    expect(await opened.metadata()).toMatchObject({
      chromaSubsampling: '444',
      hasAlpha: 'alpha' in options,
    })
    const oracle = await sharp(file).ensureAlpha().raw().toBuffer()
    const raw = (await opened.toRaw()).data
    expect(raw instanceof Uint8Array && oracle.equals(raw)).toBe(true)
  }
})

it('validates chroma choices at the pipeline and standalone encoder boundaries', async () => {
  const image = Image.fromRaw(Uint8Array.of(1, 2, 3), { width: 1, height: 1, format: 'rgb8' })
  for (const options of [
    { chromaSubsampling: '422' },
    { lossless: true, chromaSubsampling: '444' },
    { lossless: 'rgb', chromaSubsampling: '420' },
  ]) {
    expect(() => Reflect.apply(image.avif, image, [options])).toThrow(/chroma/)
    await expect(
      createAvifEncoder(new Uint8ArraySink(), {
        width: 1,
        height: 1,
        pixelFormat: 'rgb8',
        options,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  expect(await image.avif({ chromaSubsampling: '420' }).toUint8Array()).toEqual(
    await image.avif().toUint8Array(),
  )
})

it.each([
  [false, 'f5cf18959f7b50f046affb41b730b9d428fe9da4c6150c4614d6a86f45727603'],
  [true, 'fe15d450f27655221cbb23d394d80ccdf5748d2d2cce5e28558d8fc4a78ba4a7'],
] as const)(
  'keeps exact alpha deterministic across band reuse with lossless=%s',
  async (lossless, hash) => {
    const width = 71,
      height = 203
    const source = pixels(width, height, 143)
    const image = Image.fromRaw(source, { width, height, format: 'rgba8' })
    const file = await image.avif({ lossless }).toUint8Array()
    // Pin both AV1 items, including the alpha after the first two opaque bands.
    expect(createHash('sha256').update(file).digest('hex')).toBe(hash)
    const expected = source.filter((_, i) => i % 4 === 3)
    expect((await sharp(file).extractChannel('alpha').raw().toBuffer()).equals(expected)).toBe(true)
  },
)

it('checks the alpha admission limit when transparency first appears in a later band', async () => {
  const width = 8,
    height = 129
  const encoder = await createAvifEncoder(new Uint8ArraySink(), {
    width,
    height,
    pixelFormat: 'rgba8',
    options: { chromaSubsampling: '444' },
    limits: resolveLimits({ maxDecodedBytes: width * 136 * 4 - 1 }),
  })
  const block = { x: 0, width, stride: width * 4, format: 'rgba8' } as const
  await encoder.write({ ...block, y: 0, height: 128, data: pixels(width, 128, 128) })
  await expect(
    encoder.write({ ...block, y: 128, height: 1, data: pixels(width, 1, 0) }),
  ).rejects.toThrow(/alpha encoder working set/)
})
