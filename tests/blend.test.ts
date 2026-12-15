import { Image as ImageScript } from 'imagescript'
import { Jimp, BlendMode as JimpBlend } from 'jimp'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import { createImageLibrary } from '../src/index.ts'
import { type BlendMode, blendMode, circleMask, pixelMask, rawOverlay } from '../src/rgba.ts'

const images = createImageLibrary([pngCodec])
const rgba = (...bytes: number[]) =>
  images.fromRaw(Uint8Array.from(bytes), { width: bytes.length / 4, height: 1, format: 'rgba8' })
const modes: BlendMode[] = [
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
]

it.each([...modes, 'add'] as const)(
  'matches ImageScript %s with partial alpha and saturation',
  async (mode) => {
    const base = rgba(190, 28, 80, 134, 223, 46, 18, 255)
    const stamp = await rgba(155, 23, 0, 178, 62, 210, 60, 255).toRaw()
    const backdrop = new ImageScript(2, 1)
    backdrop.bitmap = new Uint8Array((await base.toRaw()).data)
    const overlay = new ImageScript(2, 1)
    overlay.bitmap = new Uint8Array(stamp.data)
    const expected = backdrop.composite(overlay, { mode }).bitmap
    const result = await base.composite(rawOverlay(stamp), { blend: blendMode(mode) }).toRaw()
    for (const [i, v] of result.data.entries())
      expect(Math.abs(v - Number(expected[i]))).toBeLessThanOrEqual(1)
  },
)

it.each(modes)('checks opaque %s against Sharp within one byte', async (blend) => {
  const base = rgba(20, 77, 210, 255, 230, 64, 12, 255)
  const source = rgba(90, 180, 77, 255, 160, 34, 200, 255)
  const raw = { width: 2, height: 1, channels: 4 } as const
  const expected = await sharp((await base.toRaw()).data, { raw })
    .composite([{ input: Buffer.from((await source.toRaw()).data), raw, blend }])
    .raw()
    .toBuffer()
  const result = await base
    .composite(await source.png().toUint8Array(), { blend: blendMode(blend) })
    .toRaw()
  expect(result.data.length).toBe(expected.length)
  for (const [i, v] of result.data.entries())
    expect(Math.abs(v - expected.readUInt8(i))).toBeLessThanOrEqual(1)
})

it('blends only the intersection, preserves hidden colors, and clips raw and PNG identically', async () => {
  const base = rgba(255, 0, 0, 128, 22, 33, 44, 0, 42, 37, 29, 0)
  const stamp = rgba(1, 2, 3, 255, 0, 255, 0, 128, 5, 6, 7, 200, 19, 2, 5, 0)
  for (const layer of [rawOverlay(await stamp.toRaw()), await stamp.png().toUint8Array()]) {
    const options = { left: -1, opacity: 0.5 }
    const output = await base.composite(layer, { ...options, blend: blendMode('multiply') }).toRaw()
    expect([...output.data]).toEqual([153, 51, 0, 160, 5, 6, 7, 100, 42, 37, 29, 0])
  }
})

it('converts RGB to luma on gray bases and broadcasts gray on RGB bases', async () => {
  const gray = images.fromRaw(Uint8Array.of(128), { width: 1, height: 1, format: 'gray8' })
  const rgb = images.fromRaw(Uint8Array.of(255, 0, 0), { width: 1, height: 1, format: 'rgb8' })
  expect([
    ...(
      await gray.composite(rawOverlay(await rgb.toRaw()), { blend: blendMode('multiply') }).toRaw()
    ).data,
  ]).toEqual([27])
  expect([
    ...(await rgb.composite(rawOverlay(await gray.toRaw()), { blend: blendMode('screen') }).toRaw())
      .data,
  ]).toEqual([255, 128, 128])
})

it('rejects unknown blends and color modes on masks before rendering', async () => {
  const base = rgba(1, 2, 3, 4)
  const pixels = await base.toRaw()
  // @ts-expect-error untyped input
  expect(() => blendMode('constructor')).toThrow(/blend/)
  // @ts-expect-error untyped input
  expect(() => base.composite(rawOverlay(pixels), { blend: 'constructor' })).toThrow(/blend/)
  for (const mask of [circleMask(), pixelMask(pixels)])
    expect(() => base.composite(mask, { blend: blendMode('screen') })).toThrow(/mask/)
})

it('handles black and white at the color dodge and burn limits', async () => {
  const base = rgba(0, 255, 50, 255)
  const stamp = rawOverlay(await rgba(255, 0, 255, 255).toRaw())
  for (const [mode, expected] of [
    ['color-dodge', [0, 255, 255, 255]],
    ['color-burn', [0, 255, 50, 255]],
  ] as const) {
    const output = await base.composite(stamp, { blend: blendMode(mode) }).toRaw()
    expect([...output.data]).toEqual(expected)
  }
})

it.each([
  ['multiply', JimpBlend.MULTIPLY],
  ['screen', JimpBlend.SCREEN],
  ['overlay', JimpBlend.OVERLAY],
  ['hard-light', JimpBlend.HARD_LIGHT],
  ['lighten', JimpBlend.LIGHTEN],
  ['darken', JimpBlend.DARKEN],
  ['difference', JimpBlend.DIFFERENCE],
  ['exclusion', JimpBlend.EXCLUSION],
] as const)('checks opaque %s against Jimp within one byte', async (mode, jimpMode) => {
  const base = rgba(60, 195, 128, 255)
  const source = rgba(210, 44, 45, 255)
  const stamp = await source.toRaw()
  const reference = new Jimp({ width: 1, height: 1, data: Buffer.from((await base.toRaw()).data) })
  reference.composite(new Jimp({ width: 1, height: 1, data: Buffer.from(stamp.data) }), 0, 0, {
    mode: jimpMode,
  })
  const output = await base.composite(rawOverlay(stamp), { blend: blendMode(mode) }).toRaw()
  for (const [i, v] of output.data.entries())
    expect(Math.abs(v - reference.bitmap.data.readUInt8(i))).toBeLessThanOrEqual(1)
})

it('streams a tall image with a clipped stamp across rows and preserves the original branch', async () => {
  const data = new Uint8Array(4 * 2 * 4096).fill(255)
  const base = images.fromRaw(data, { width: 2, height: 4096, format: 'rgba8' })
  const pixels = await images
    .fromRaw(Uint8Array.of(0, 32, 64, 96, 128, 160), { width: 2, height: 3, format: 'gray8' })
    .toRaw()
  const pipeline = base.composite(rawOverlay(pixels), {
    left: -1,
    top: 2047,
    blend: blendMode('multiply'),
  })
  const plan = await explainImage(pipeline.png())
  expect(plan.precision.stages.find((stage) => stage.operation === 'composite')?.memoryClass).toBe(
    'streaming-rows',
  )
  const output = await pipeline.toRaw()
  const expected = data.slice()
  for (const [offset, gray] of [32, 96, 160].entries()) {
    const start = (2047 + offset) * 8
    expected.fill(gray, start, start + 3)
  }
  expect(output.data).toEqual(expected)
  expect((await base.toRaw()).data).toEqual(data)
})
