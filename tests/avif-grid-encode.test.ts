import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

const width = 79
const height = 67
const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
  const x = (i >> 2) % width
  const y = Math.floor((i >> 2) / width)
  if ((i & 3) === 3) return x >= 64 || y >= 64 ? (x * 17 + y * 31) & 255 : 255
  return (x * 5 + y * 3 + (i & 3) * 77) & 255
})
const source = Image.fromRaw(pixels, { width, height, format: 'rgba8' })

it('joins color and alpha across four tiles and crops across the seams', async () => {
  const image = source.encode('avif', { tileSize: 64, lossless: 'rgb' })
  const bytes = await image.toUint8Array()
  const inspection = await inspectAvifBitstreams(new MemorySource(bytes))
  expect(inspection.grid).toMatchObject({ width, height, columns: 2, rows: 2 })
  expect(inspection.codedImages).toHaveLength(8)
  expect(inspection.alphaAssociations).toHaveLength(4)
  const grid = await Image.open(bytes)
  for (const metadata of [
    await image.metadata(),
    await grid.metadata(),
    await sharp(bytes).metadata(),
  ]) {
    expect(metadata).toMatchObject({ width, height, hasAlpha: true })
  }
  expect((await sharp(bytes).raw().toBuffer()).equals(pixels)).toBe(true)
  expect(Buffer.from((await grid.toRaw()).data).equals(pixels)).toBe(true)
  const crop = { x: 61, y: 59, width: 11, height: 8 }
  expect((await grid.crop(crop).toRaw()).data).toEqual((await source.crop(crop).toRaw()).data)
  expect(await grid.avif({ lossless: 'rgb' }).toUint8Array()).toEqual(
    await source.avif({ lossless: 'rgb' }).toUint8Array(),
  )
})

it('writes lossy full chroma tiles with the same samples as Sharp within rounding error', async () => {
  const bytes = await source
    .avif({ tileSize: 64, quality: 74, chromaSubsampling: '444' })
    .toUint8Array()
  const { data } = await (await Image.open(bytes)).toRaw()
  const reference = await sharp(bytes).ensureAlpha().raw().toBuffer()
  expect(data.length).toBe(reference.length)
  let colorError = 0
  let alphaError = 0
  for (let i = 0; i < reference.length; i++) {
    const error = Math.abs(Number(reference[i]) - Number(data[i]))
    if ((i & 3) === 3) alphaError = Math.max(alphaError, error)
    else colorError = Math.max(colorError, error)
  }
  expect(alphaError).toBe(0)
  expect(colorError).toBeLessThanOrEqual(2)
})

it('writes a still wider than a single AV1 tile without changing the default', async () => {
  const width = 4097
  const data = Uint8Array.from({ length: width * 3 }, (_, i) => i * 7)
  const image = Image.fromRaw(data, { width, height: 1, format: 'rgb8' })
  await expect(image.avif().toUint8Array()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  const grid = await image.avif({ tileSize: 64, lossless: 'rgb' }).toUint8Array()
  expect((await sharp(grid).raw().toBuffer()).equals(data)).toBe(true)
  const crop = { x: 4093, y: 0, width: 4, height: 1 }
  const decoded = await (await Image.open(grid)).crop(crop).toRaw()
  expect(decoded.data).toEqual((await image.crop(crop).toRaw({ format: 'rgba8' })).data)
})

it('rejects invalid tile sizes or play counts and combining grids with animation', async () => {
  for (const tileSize of [0, -64, 64.5, 80, 2112, NaN, Infinity]) {
    expect(() => source.avif({ tileSize })).toThrow(/tileSize/)
  }
  for (const loop of [-1, 2.5, 65536, NaN])
    expect(() => source.encode('avif', { loop })).toThrow(/loop/)
  const file = readFileSync('test-fixtures/avif/independent.avif')
  const animation = await Image.open(file, { animated: true, frameRange: { start: 1, count: 2 } })
  await expect(animation.avif({ tileSize: 64 }).toUint8Array()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  const output = animation.avif({ lossless: 'rgb', loop: 2 })
  const expected = {
    width: 48,
    height: 32,
    frames: 2,
    hasAlpha: true,
    bitDepth: 8,
    chromaSubsampling: '444',
  }
  expect(await output.metadata()).toMatchObject(expected)
  expect(await (await Image.open(await output.toUint8Array())).metadata()).toMatchObject(expected)
  expect(await (await Image.open(file, { frame: 1 })).avif().metadata()).toMatchObject({
    frames: 1,
  })
})

it('uses full chroma on odd color grids and rejects incompatible 4:2:0 requests', async () => {
  const image = source.avif({ tileSize: 64 })
  expect(await image.metadata()).toMatchObject({ chromaSubsampling: '444', codecProfile: 1 })
  expect(
    Buffer.from(await image.toUint8Array()).equals(
      await source.avif({ tileSize: 64, chromaSubsampling: '444' }).toUint8Array(),
    ),
  ).toBe(true)
  for (const option of [{ lossless: true }, { chromaSubsampling: '420' }] as const) {
    await expect(source.avif({ tileSize: 64, ...option }).toUint8Array()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  }
  const even = source.crop({ x: 0, y: 0, width: 70, height: 66 }).avif({ tileSize: 64 })
  expect(await even.metadata()).toMatchObject({ chromaSubsampling: '420', codecProfile: 0 })
  const bytes = await even.toUint8Array()
  expect(await sharp(bytes).metadata()).toMatchObject({ width: 70, height: 66 })
})

it('reports alpha consistently when an opaque AVIF decodes to RGBA tiles', async () => {
  const opaque = await Image.open(await source.avif({ background: '#ffffff' }).toUint8Array())
  expect((await opaque.metadata()).hasAlpha).toBe(false)
  const grid = opaque.avif({ tileSize: 64, lossless: 'rgb' })
  expect((await grid.metadata()).hasAlpha).toBe(true)
  expect((await (await Image.open(await grid.toUint8Array())).metadata()).hasAlpha).toBe(true)
})
