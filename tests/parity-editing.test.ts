import { colorDiff as difference } from 'jimp'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import {
  bandbool,
  boolean,
  grain,
  noise,
  orderedDither,
  tint,
  unflatten,
  vibrance,
} from '../src/filters.ts'
import { rotateFixed } from '../src/geometry.ts'
import { createImageLibrary } from '../src/index.ts'
import { createPlaceholder, decodeBlurHash } from '../src/placeholder.ts'
import { colorDiff, intToRGBA } from '../src/rgba.ts'
import { smartCrop, trim } from '../src/smart-crop.ts'

const lib = createImageLibrary([])
const width = 13,
  height = 9
const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) => Math.floor(i / 3) * 2)
const photo = lib.fromRaw(rgb, { width, height, format: 'rgb8' })
const raw = { width, height, channels: 3 } as const
const result = async (image: typeof photo) => Array.from((await image.toRaw()).data)

it.each(['cubic', 'mitchell', 'lanczos2'] as const)(
  'resizes a ramp with %s, retaining straight alpha and constant colors',
  async (kernel) => {
    const out = await result(photo.resize({ width: 9, height: 6, fit: 'fill', kernel }))
    const reference = await sharp(rgb, { raw })
      .resize({ width: 9, height: 6, fit: 'fill', kernel })
      .raw()
      .toBuffer()
    expect(out.length).toBe(reference.length)
    expect(Math.max(...out.map((v, i) => Math.abs(v - Number(reference[i]))))).toBeLessThanOrEqual(
      3,
    )
    const still = lib.create({ width: 50, height: 67, background: '#12345680' })
    for (const target of [4, 113]) {
      const pixels = await result(still.resize({ width: target, kernel }))
      expect(pixels.every((p, i) => p === [18, 52, 86, 128][i % 4])).toBe(true)
    }
  },
)
it('uses Catmull-Rom for both names and keeps distinct impulse responses', async () => {
  const impulse = lib.fromRaw(Uint8Array.of(0, 0, 255, 0, 0), {
    width: 5,
    height: 1,
    format: 'gray8',
  })
  const methods = ['bicubic', 'cubic', 'mitchell', 'lanczos2', 'lanczos3'] as const
  const rows = await Promise.all(
    methods.map((kernel) => result(impulse.resize({ width: 13, height: 1, fit: 'fill', kernel }))),
  )
  expect(rows[0]).toEqual(rows[1])
  expect(new Set(rows.map((x) => x.join())).size).toBe(4)
  expect(rows[0]?.[6]).toBe(255)
  expect(rows[2]?.[6]).toBe(227)
})

it.each([true, false])(
  'finds detail on either axis using luma entropy, horizontal %s',
  async (horizontal) => {
    const w = horizontal ? 30 : 10,
      h = horizontal ? 10 : 30
    const data = Uint8Array.from({ length: w * h }, (_, i) =>
      (horizontal ? i % w : Math.floor(i / w)) < 20 ? 0 : (i % 250) + 1,
    )
    const image = lib.fromRaw(data, { width: w, height: h, format: 'gray8' })
    const { region } = await smartCrop(image, { width: 10, height: 10, position: 'entropy' })
    expect(horizontal ? region.x : region.y).toBeGreaterThanOrEqual(19)
  },
)
it('retains requested trim edges after padding, rejects invalid edges', async () => {
  const data = new Uint8Array(25)
  data[12] = 255
  const source = lib.fromRaw(data, { width: 5, height: 5, format: 'gray8' })
  expect((await trim(source, { preserve: ['bottom', 'left'], padding: 1 })).region).toEqual({
    x: 0,
    y: 1,
    width: 4,
    height: 4,
  })
  expect((await trim(source, { preserve: ['top', 'right'] })).region).toEqual({
    x: 2,
    y: 0,
    width: 3,
    height: 3,
  })
  await expect(trim(source, { preserve: ['top', 'top', 'top', 'top', 'top'] })).rejects.toThrow()
})
it('clips clockwise rotation on a fixed canvas and preserves centered pixels', async () => {
  const image = lib.fromRaw(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9), {
    width: 3,
    height: 3,
    format: 'gray8',
  })
  expect(await result(image.warp(rotateFixed(90)))).toEqual([7, 4, 1, 8, 5, 2, 9, 6, 3])
  expect(await photo.warp(rotateFixed(-37)).toRaw()).toMatchObject({ width, height })
  expect(() => rotateFixed(Infinity)).toThrow()
})

it('matches Sharp tint on a gray ramp within two byte levels and keeps alpha', async () => {
  const data = Uint8Array.from({ length: 1024 }, (_, i) => (i % 4 === 3 ? 57 : i >> 2))
  for (const color of ['#8b0020', '#fc8020', '#9c8d80'] as const) {
    const expected = await sharp(data, { raw: { width: 256, height: 1, channels: 4 } })
      .tint(color)
      .raw()
      .toBuffer()
    const actual = await result(
      lib.fromRaw(data, { width: 256, height: 1, format: 'rgba8' }).filter(tint(color)),
    )
    expect(
      Math.max(...actual.map((v, i) => Math.abs(v - Number(expected[i])))),
    ).toBeLessThanOrEqual(2)
    expect(actual[3]).toBe(57)
    expect(actual.slice(-4)).toEqual([255, 255, 255, 57])
  }
})
it('unflattens RGB and RGBA without losing existing transparency', async () => {
  const bytes = Uint8Array.of(255, 255, 255, 255, 255, 254, 255, 9)
  const source = lib.fromRaw(bytes, { width: 2, height: 1, format: 'rgba8' })
  expect(await result(unflatten(source))).toEqual([255, 255, 255, 0, 255, 254, 255, 9])
  expect(await result(unflatten(source.removeAlpha()))).toEqual([
    255, 255, 255, 0, 255, 254, 255, 255,
  ])
})
it.each(['and', 'or', 'eor'] as const)(
  'combines channels and images with %s like Sharp, snapshots its operand',
  async (op) => {
    const source = Uint8Array.from(rgb, (x) => x ^ 47)
    const operand = await lib.fromRaw(source, { width, height, format: 'rgb8' }).toRaw()
    const edited = photo.filter(boolean(operand, op))
    operand.data.fill(0)
    expect(await result(edited)).toEqual(
      Array.from(
        await sharp(rgb, { raw }).boolean(Buffer.from(source), op, { raw }).raw().toBuffer(),
      ),
    )
    const ref = await sharp(rgb, { raw }).bandbool(op).toColourspace('b-w').raw().toBuffer()
    expect(await result(bandbool(photo, op))).toEqual(Array.from(ref))
    await expect(photo.resize({ width: 3 }).filter(boolean(operand, op)).toRaw()).rejects.toThrow(
      /match/,
    )
  },
)
it('increases muted color saturation, leaves neutrals alone, preserves alpha', async () => {
  const input = lib.fromRaw(Uint8Array.of(110, 90, 90, 17, 72, 72, 72, 19), {
    width: 2,
    height: 1,
    format: 'rgba8',
  })
  const output = await result(input.filter(vibrance(1)))
  expect(output[0]).toBeGreaterThan(110)
  expect(output.slice(3)).toEqual([17, 72, 72, 72, 19])
  expect(() => vibrance(1.1)).toThrow()
})
it('uses an ordered matrix and repeats seeded noise without sharing render state', async () => {
  const source = lib.create({ width: 4, height: 4, background: '#80808081' })
  const d = await result(source.filter(orderedDither()))
  expect(d.filter((v) => v === 255)).toHaveLength(24)
  expect(d.filter((v) => v === 129)).toHaveLength(16)
  const n = source.filter(grain({ seed: 100 }))
  const [one, two] = await Promise.all([result(n), result(n)])
  expect(one).toEqual(two)
  expect(one.every((v, i) => (i % 4 === 3 ? v === 129 : v === one[i - (i % 4)]))).toBe(true)
  expect(one).not.toEqual(await result(source.filter(noise({ seed: 100 }))))
  expect(one).not.toEqual(await result(source.filter(grain({ seed: 102 }))))
  expect(() => orderedDither(1)).toThrow()
  expect(() => noise({ seed: -1 })).toThrow()
})
it('compares packed colors using Jimp alpha differences', () => {
  for (const a of [0, 0x2433567f, 0x4857faff])
    for (const b of [0xff, 0x4855331f, 0xffffffff])
      expect(colorDiff(a, b)).toBeCloseTo(difference(intToRGBA(a), intToRGBA(b)), 9)
})
it('decodes the standard BlurHash sample and constant images, rejects malformed or oversized previews', async () => {
  expect(Array.from(decodeBlurHash('LEHV6nWB2yk8pyo0adR*.7kCMdnj', 2, 2).data)).toEqual([
    135, 164, 177, 255, 181, 180, 171, 255, 120, 148, 162, 255, 158, 125, 108, 255,
  ])
  const { blurHash } = await createPlaceholder(
    lib.create({ width: 10, height: 10, background: '#ff8000' }),
    { componentsX: 1, componentsY: 1 },
  )
  expect(Array.from(decodeBlurHash(blurHash, 1, 1).data)).toEqual([255, 128, 0, 255])
  expect(() => decodeBlurHash(blurHash, 4096, 4096)).toThrow()
  for (const h of ['!!!!!!!', '00~~~~', '0000a', '~~abcd'])
    expect(() => decodeBlurHash(h, 1, 1)).toThrow()
})
it('reports the selected output format without mutating the shared input metadata', async () => {
  const before = await photo.metadata()
  for (const [format, mimeType] of [
    ['hdr', 'image/vnd.radiance'],
    ['netpbm', 'image/x-portable-anymap'],
    ['qoi', 'image/qoi'],
    ['tga', 'image/x-tga'],
  ] as const) {
    expect(await photo[format]().metadata()).toMatchObject({ format, mimeType })
  }
  expect(await photo.metadata()).toEqual(before)
})

it('keeps unscaled Mitchell samples when a resize is clamped or only crops', async () => {
  const input = lib.fromRaw(Uint8Array.of(0, 255, 0, 255, 0, 255, 0, 255), {
    width: 4,
    height: 2,
    format: 'gray8',
  })
  const kernel = 'mitchell'
  expect(await result(input.resize({ width: 10, withoutEnlargement: true, kernel }))).toEqual(
    await result(input),
  )
  expect(
    await result(
      input.resize({ width: 2, height: 2, fit: 'cover', withoutReduction: true, kernel }),
    ),
  ).toEqual([255, 0, 255, 0])
  expect(await result(input.resize({ width: 4, height: 1, fit: 'fill', kernel }))).toEqual([
    0, 255, 0, 255,
  ])
})
