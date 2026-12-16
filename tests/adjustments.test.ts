import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import {
  adjust,
  contrast,
  fade,
  gamma,
  invert,
  linear,
  opacity,
  opaque,
  posterize,
} from '../src/filters.ts'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([pngCodec])
const gray = (...values: number[]) =>
  images.fromRaw(Uint8Array.from(values), { width: values.length, height: 1, format: 'gray8' })

// SHA-256 of this RGBA ramp after Jimp 1.7.0 contrast(value).invert().opacity(0.5).
// Jimp 2.3 rounds the midpoint differently. Keep the 1.7 migration contract.
it.each([
  [-1, '9106a580a055dda5eb5b2e75d3cf155bd413ce75aa929d4e395e327fddc7cf06'],
  [-0.1, '7e5708a03f018d112ebc9a5b73238ea5fca1796ef52a142c8f946fd890f5bc10'],
  [0, 'e596270c70b6ef8f2bb77b7488cc2a6ad2e87e3479e5cd8cb2bae310d90c90a3'],
  [0.5, '9d3e4eb399762a11f0d41f95140f3f9df38d6f77dc9c4e62cf18fe38bdae9992'],
  [1, 'd80ac6a230a31e595808e6d2d677ba3dc899cce4db7928d35850b6333ddca1d4'],
] as const)(
  'matches Jimp 1.7 contrast %f, inversion and opacity for every byte',
  async (value, expected) => {
    const data = Uint8Array.from({ length: 256 * 4 }, (_, i) => ((i >> 2) + 31 * (i % 4)) % 256)
    const raw = { width: 256, height: 1 }
    const image = images.fromRaw(data, { ...raw, format: 'rgba8' })
    const actual = await image
      .filter(adjust({ contrast: value, invert: true, opacity: 0.5 }))
      .toRaw()
    expect(createHash('sha256').update(actual.data).digest('hex')).toBe(expected)
  },
)

it('combines byte operations in order and reuses prepared tables on independent renders', async () => {
  const width = 7,
    height = 39,
    stride = width * 4 + 5
  const data = Uint8Array.from({ length: stride * height }, (_, i) => (i * 23) % 256)
  const original = data.slice()
  const image = images.fromRaw(data, {
    width,
    height,
    stride,
    format: 'rgba8',
    ownership: 'borrow',
  })
  const gain: [number, number, number] = [0.8, 1.1, 1.5]
  const options = {
    gain,
    offset: -2,
    gamma: 1.3,
    contrast: 0.14,
    invert: true,
    posterize: 7,
    opacity: 0.4,
  }
  const combined = adjust(options)
  const reference = image
    .filter(linear(gain, -2))
    .filter(gamma(1.3))
    .filter(contrast(0.14))
    .filter(invert())
    .filter(posterize(7))
    .filter(opacity(0.4))
  gain.fill(0)
  options.posterize = 3
  const prepared = image.filter(combined)
  const [expected, first, second] = await Promise.all([
    reference.toRaw(),
    prepared.toRaw(),
    prepared.toRaw(),
  ])
  expect(first).toEqual(expected)
  expect(second).toEqual(expected)
  expect(data).toEqual(original)
  const plan = await explainImage(prepared.png())
  expect(plan.precision.stages.filter((s) => s.operation === 'adjust')).toMatchObject([
    { memoryClass: 'streaming-rows' },
  ])
  const decoded = await images.open(await prepared.png().toUint8Array())
  expect((await decoded.toRaw()).data).toEqual(expected.data)
})

it('rounds and clamps gamma, gain, offsets and equally spaced posterization levels', async () => {
  const input = gray(0, 64, 128, 192, 255)
  expect([...(await input.filter(gamma(2)).toRaw()).data]).toEqual([0, 128, 181, 221, 255])
  expect([...(await input.filter(linear(2, -30)).toRaw()).data]).toEqual([0, 98, 226, 255, 255])
  expect([...(await input.filter(posterize(3)).toRaw()).data]).toEqual([0, 128, 128, 255, 255])
  expect([...(await gray(127, 128).filter(posterize(2)).toRaw()).data]).toEqual([0, 255])
  expect([...(await input.filter(posterize(4)).toRaw()).data]).toEqual([0, 85, 170, 170, 255])
  expect(await input.filter(posterize(256)).toRaw()).toEqual(await input.toRaw())
  const rgb = images.fromRaw(Uint8Array.of(20, 30, 40, 100, 200, 255), {
    width: 2,
    height: 1,
    format: 'rgb8',
  })
  expect([...(await rgb.filter(linear([2, 1, 0.5], [1, -4, 7])).toRaw()).data]).toEqual([
    41, 26, 27, 201, 196, 135,
  ])
  expect([...(await rgb.filter(invert()).toRaw()).data]).toEqual([235, 225, 215, 155, 55, 0])
})

it('preserves hidden RGB when adjusting only opacity and preserves alpha by default', async () => {
  const image = images.fromRaw(Uint8Array.of(255, 0, 8, 0, 11, 12, 13, 125), {
    width: 2,
    height: 1,
    format: 'rgba8',
  })
  expect([...(await image.filter(fade(0.5)).toRaw()).data]).toEqual([255, 0, 8, 0, 11, 12, 13, 62])
  expect([...(await image.filter(opaque()).toRaw()).data]).toEqual([
    255, 0, 8, 255, 11, 12, 13, 255,
  ])
  expect([...(await image.filter(invert()).toRaw()).data]).toEqual([
    0, 255, 247, 0, 244, 243, 242, 125,
  ])
  expect(await image.filter(adjust({})).toRaw()).toEqual(await image.toRaw())
})

it('checks ranges and rejects incompatible inputs', async () => {
  for (const make of [
    () => gamma(0),
    () => gamma(NaN),
    () => contrast(-1.01),
    () => contrast(2),
    () => opacity(-1),
    () => opacity(1.1),
    () => fade(1.1),
    () => linear(Infinity),
    () => linear(1, [0, 0, NaN]),
    () => linear(Number.MAX_VALUE),
    () => posterize(1),
    () => posterize(257),
    () => posterize(2.1),
  ])
    expect(make).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  for (const filter of [opaque(), opacity(1), linear([1, 2, 3])]) {
    await expect(gray(55).filter(filter).toRaw()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  }
  await expect(
    images
      .fromRaw(Uint16Array.of(42), { width: 1, height: 1, format: 'gray16' })
      .filter(gamma())
      .toRaw(),
  ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})
