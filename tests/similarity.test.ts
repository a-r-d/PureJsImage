import { readFile } from 'node:fs/promises'
import { compareHashes, Jimp } from 'jimp'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { hammingDistance, perceptualHash } from '../src/similarity.ts'

const images = createImageLibrary([jpegCodec, pngCodec])
const orientation6 = 'docs-astro/public/fixtures/exif/orientation-6.jpg'
const square = { width: 32, height: 32 } as const

it('counts differing bits across both 32-bit words and validates the full hash', () => {
  const zero = '0000000000000000'
  expect(hammingDistance(zero, 'ffffffffffffffff')).toBe(64)
  expect(hammingDistance(zero, '8000000180000001')).toBe(4)
  expect(hammingDistance('fedcba9876543210', 'FEDCBA9876543210')).toBe(0)
  expect(hammingDistance('aaaaaaaaaaaaaaaa', '5555555555555555')).toBe(64)
  for (const invalid of ['', '0'.repeat(15), '0'.repeat(17), 'z123456789abcdef', `${zero}\n`]) {
    const error = expect.objectContaining({ code: 'INVALID_INPUT' })
    expect(() => hammingDistance(zero, invalid)).toThrow(error)
    expect(() => hammingDistance(invalid, zero)).toThrow(error)
  }
})

it('matches direct two-dimensional DCT vectors, including the order of the bits', async () => {
  const row = new Uint8Array(1024)
  const column = new Uint8Array(1024)
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const gray = (13 * x + 7 * y + 3 * x * y) % 256
      row[32 * y + x] = gray
      column[32 * x + y] = gray
    }
  }
  const hash = (data: Uint8Array) =>
    perceptualHash(images.fromRaw(data, { ...square, format: 'gray8' }))
  // Calculated independently with a full floating-point orthonormal DCT-II.
  expect(await hash(row)).toBe('8300008f4befef9f')
  expect(await hash(column)).toBe('970e06011f179f9f')
})

it('mattes alpha over white without reading hidden RGB into the hash or changing input', async () => {
  const rgba = new Uint8Array(4096)
  const whiteMatte = new Uint8Array(1024)
  for (let i = 0; i < whiteMatte.length; i++) {
    const alpha = i < 256 ? 0 : (i * 37) % 256
    if (alpha === 0) rgba[4 * i] = i % 256
    rgba[4 * i + 3] = alpha
    whiteMatte[i] = 255 - alpha
  }
  const copy = rgba.slice()
  const image = images.fromRaw(rgba, { ...square, format: 'rgba8', ownership: 'borrow' })
  const flat = images.fromRaw(whiteMatte, { ...square, format: 'gray8' })
  expect(await perceptualHash(image)).toBe(await perceptualHash(flat))
  expect(rgba).toEqual(copy)
})

it('respects explicit orientation and hashes the selected pipeline before encoding', async () => {
  const image = await images.open(await readFile(orientation6))
  const stored = await perceptualHash(image)
  const oriented = await perceptualHash(image.autoOrient())
  expect(oriented).toBe(await perceptualHash(image.rotate(90)))
  expect(oriented).not.toBe(stored)
  expect(await perceptualHash(image)).toBe(stored)
  await expect(perceptualHash(image.png())).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('compares selected animation frames and rejects all-frame output', async () => {
  const input = await readFile('tests/fixtures/apng/valid/offset_frames.png')
  const first = await perceptualHash(await images.open(input, { frame: 0 }))
  const second = await perceptualHash(await images.open(input, { frame: 1 }))
  expect(second).not.toBe(first)
  const animation = await images.open(input, { animated: true })
  await expect(perceptualHash(animation)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

it('honors cancellation, input and preview limits, and float display ranges', async () => {
  const one = { width: 1, height: 1 } as const
  const limited = images.fromRaw(Uint8Array.of(1), {
    ...one,
    format: 'gray8',
    limits: { maxPixels: 64 },
  })
  const reason = new Error('cancelled')
  await expect(perceptualHash(limited, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  await expect(perceptualHash(limited)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const source = await images.open(await readFile(orientation6), { limits: { maxPixels: 1024 } })
  await expect(perceptualHash(source)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const float = images.fromRaw(Float32Array.of(0.5), { ...one, format: 'grayf32' })
  await expect(perceptualHash(float)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})

it('exposes false matches on flat colors and keeps ties deterministic', async () => {
  const solid = (rgb: number[]) =>
    perceptualHash(images.fromRaw(Uint8Array.from(rgb), { width: 1, height: 1, format: 'rgb8' }))
  expect(await solid([0, 0, 0])).toBe('0000000000000000')
  expect(await solid([255, 0, 0])).toBe('8000000000000000')
  expect(await solid([0, 0, 255])).toBe('8000000000000000')
  const red = new Jimp({ width: 32, height: 32, color: 0xff0000ff })
  const blue = new Jimp({ width: 32, height: 32, color: 0x0000ffff })
  // Jimp 2.3 separates the two colors by four bits. Jimp 1.7 tied them.
  expect(64 * compareHashes(red.pHash(), blue.pHash())).toBe(4)
})

it('separates labeled recompressions and resizes from unrelated pairs', async () => {
  // Use Jimp as a second check of the labels. Its bit strings and
  // normalized distances are not interchangeable with our fingerprints.
  const fingerprint = async (input: Buffer) => ({
    hash: await perceptualHash(await images.open(input)),
    jimp: (await Jimp.read(input)).pHash(),
  })
  const files = {
    photo: orientation6,
    scientific: 'docs-astro/public/assets/readme/scientific-explorer.jpg',
    viewer: 'examples/migrations/playground/sample.jpg',
    quadrants: 'benchmark/corpus/files/wpt-webcodecs-mozjpeg-yuv420.jpg',
  }
  const originals = new Map<string, Awaited<ReturnType<typeof fingerprint>>>()
  for (const [name, file] of Object.entries(files)) {
    const input = await sharp(file).autoOrient().resize({ width: 320 }).png().toBuffer()
    const original = await fingerprint(input)
    // These bounds describe only the labeled fixtures in this test.
    for (const [other, unrelated] of originals) {
      const label = `${name} vs ${other}`
      expect(hammingDistance(original.hash, unrelated.hash), label).toBeGreaterThanOrEqual(16)
      expect(64 * compareHashes(original.jimp, unrelated.jimp), label).toBeGreaterThanOrEqual(16)
    }
    originals.set(name, original)
    const copies = {
      jpeg75: sharp(input).jpeg({ quality: 75 }),
      jpeg40: sharp(input).jpeg({ quality: 40 }),
      smaller: sharp(input).resize({ width: 120 }).png(),
      thumbnail: sharp(input).resize({ width: 64 }).jpeg({ quality: 60 }),
    }
    for (const [variant, pipeline] of Object.entries(copies)) {
      const copy = await fingerprint(await pipeline.toBuffer())
      const label = `${name} ${variant}`
      expect(hammingDistance(original.hash, copy.hash), label).toBeLessThanOrEqual(6)
      expect(64 * compareHashes(original.jimp, copy.jimp), label).toBeLessThanOrEqual(6)
    }
  }
})
