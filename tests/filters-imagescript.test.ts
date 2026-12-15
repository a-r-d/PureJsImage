import { Image as ImageScript } from 'imagescript'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import { boolean, colorToAlpha, invertLightness, invertValue, recolor } from '../src/filters.ts'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([pngCodec])
const size = { width: 43, height: 39 }
const rgba = { ...size, format: 'rgba8' } as const

function samples() {
  let state = 11
  const data = Uint8Array.from({ length: size.width * size.height * 4 }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state >>> 24
  })
  data.set([
    0, 0, 0, 0, 255, 255, 255, 255, 128, 128, 128, 64, 2, 1, 1, 32, 4, 2, 1, 50, 255, 128, 128, 255,
  ])
  return data
}

function reference(data: Uint8Array) {
  const image = new ImageScript(size.width, size.height)
  image.bitmap.set(data)
  return image
}

it('matches ImageScript for HSL and HSV inversions, including rounding and hidden colors', async () => {
  const data = samples()
  const photo = images.fromRaw(data, rgba)
  const gray = images.fromRaw(Uint8Array.of(255, 0, 31), { width: 3, height: 1, format: 'gray8' })
  for (const [filter, expected] of [
    [invertLightness(), reference(data).invertLightness()],
    [invertValue(), reference(data).invertValue()],
  ] as const) {
    expect((await photo.filter(filter).toRaw()).data).toEqual(new Uint8Array(expected.bitmap))
    expect([...(await gray.filter(filter).toRaw()).data]).toEqual([0, 255, 224])
  }
})

it('matches ImageScript for full and partial background removal with adjustable thresholds', async () => {
  const data = samples()
  const photo = images.fromRaw(data, rgba)
  for (const options of [
    {},
    { color: 0xffffffff },
    { color: 0x80808000 },
    { color: 0x123456ff, transparencyThreshold: 0.12, opacityThreshold: 0.82 },
  ]) {
    const expected = reference(data).colorToAlpha(options)
    expect((await photo.filter(colorToAlpha(options)).toRaw()).data).toEqual(
      new Uint8Array(expected.bitmap),
    )
  }
})

it('samples the first pixel of each render at the filter stage and keeps antialiased edges', async () => {
  const filter = colorToAlpha()
  const photo = images.fromRaw(
    Uint8Array.of(255, 255, 255, 255, 255, 128, 128, 128, 0, 0, 0, 255),
    { width: 1, height: 3, format: 'rgba8' },
  )
  const crop = { x: 0, y: 1, width: 1, height: 2 }
  const cut = photo.filter(filter).crop(crop)
  const [before, after, css] = await Promise.all([
    cut.toRaw(),
    photo.crop(crop).filter(filter).toRaw(),
    photo
      .crop(crop)
      .filter(colorToAlpha({ color: 'white' }))
      .toRaw(),
  ])
  expect([...before.data]).toEqual([255, 0, 0, 64, 0, 0, 0, 255])
  expect([...after.data]).toEqual([255, 128, 128, 0, 0, 0, 0, 255])
  expect(css.data).toEqual(before.data)
  const plan = await explainImage(cut.png())
  expect(plan.precision.stages.find((stage) => stage.operation === 'adjust')?.memoryClass).toBe(
    'streaming-rows',
  )
})

it('plans transparency that bitwise filters introduce on an opaque RGBA decoder canvas', async () => {
  const lib = createImageLibrary([avifCodec])
  const source = lib.fromRaw(Uint8Array.of(40, 80, 120), { width: 1, height: 1, format: 'rgb8' })
  const opaque = await lib.open(await source.avif({ lossless: 'rgb' }).toUint8Array())
  const operand = await source.ensureAlpha(0.5).toRaw()
  for (const [op, alpha] of [
    ['and', 128],
    ['xor', 127],
    ['eor', 127],
    ['or', 255],
  ] as const) {
    const output = opaque.filter(boolean(operand, op)).avif({ lossless: 'rgb' })
    const decoded = await lib.open(await output.toUint8Array())
    expect((await decoded.toRaw()).data[3]).toBe(alpha)
    expect(await output.metadata()).toMatchObject({
      hasAlpha: alpha !== 255,
      channels: alpha === 255 ? 3 : 4,
    })
  }
})

it('ignores the supplied color alpha and snapshots only the unpadded rows for recoloring', async () => {
  const data = samples()
  const photo = images.fromRaw(data, rgba)
  const solid = new Uint8Array(reference(data).recolor(0x12345610).bitmap)
  for (const color of [0x12345600, '#123456ff'])
    expect((await photo.filter(recolor(color)).toRaw()).data).toEqual(solid)
  const colors = data.slice().reverse()
  const stride = size.width * 4 + 5
  const padded = new Uint8Array(stride * size.height)
  for (let y = 0; y < size.height; y++)
    padded.set(colors.subarray(y * size.width * 4, (y + 1) * size.width * 4), y * stride)
  const prepared = recolor({ ...rgba, stride, alpha: 'straight', data: padded })
  padded.fill(0)
  const expected = reference(data).recolor(reference(colors))
  expect((await photo.filter(prepared).toRaw()).data).toEqual(new Uint8Array(expected.bitmap))
  const small = photo.crop({ x: 0, y: 0, width: 1, height: 1 })
  await expect(small.filter(prepared).toRaw()).rejects.toThrow(/dimensions/)
})

it('handles RGB and grayscale paints and validates input colors, formats and thresholds', async () => {
  const rgb = images.fromRaw(Uint8Array.of(10, 30, 40), { width: 1, height: 1, format: 'rgb8' })
  const gray = images.fromRaw(Uint8Array.of(110), { width: 1, height: 1, format: 'gray8' })
  const grayPaint = recolor(await gray.toRaw())
  expect([...(await rgb.filter(grayPaint).toRaw()).data]).toEqual([110, 110, 110])
  expect([...(await rgb.filter(recolor('blue')).toRaw()).data]).toEqual([0, 0, 255])
  expect([...(await rgb.filter(invertLightness()).toRaw()).data]).toEqual([215, 235, 245])
  expect([...(await rgb.filter(invertValue()).toRaw()).data]).toEqual([54, 161, 215])
  await expect(gray.filter(grayPaint).toRaw()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  await expect(gray.filter(recolor('red')).toRaw()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  await expect(rgb.filter(colorToAlpha()).toRaw()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  for (const color of [NaN, -1, 1.5, 2 ** 32, '#zzz']) {
    expect(() => recolor(color)).toThrow()
    expect(() => colorToAlpha({ color })).toThrow()
  }
  for (const [transparencyThreshold, opacityThreshold] of [
    [0, 0],
    [0.8, 0.2],
    [0, 1.1],
    [-0.2, 1],
    [NaN, 1],
    [0, Infinity],
  ] as const)
    expect(() => colorToAlpha({ transparencyThreshold, opacityThreshold })).toThrow()
})
