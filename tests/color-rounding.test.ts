import { expect, it } from 'vitest'
import { linear, threshold } from '../src/filters.ts'
import { createImageLibrary } from '../src/index.ts'
import { blendMode, rawOverlay } from '../src/rgba.ts'
import { histogram } from '../src/statistics.ts'

const images = createImageLibrary([])

it.each(['rgb8', 'rgba8'] as const)(
  'scales %s channels like a linear filter at half steps',
  async (format) => {
    const channels = format === 'rgb8' ? 3 : 4
    const input = Uint8Array.from(
      { length: 256 * channels },
      (_, i) => i + Math.floor(i / channels),
    )
    const image = images.fromRaw(input, { width: 256, height: 1, format })
    for (const [brightness, lightness] of [
      [0.5, 0],
      [1.5, -4],
    ] as const) {
      const expected = await image.filter(linear(brightness, lightness)).toRaw()
      const actual = await image.modulate({ brightness, lightness }).toRaw()
      expect(actual.data).toEqual(expected.data)
    }
  },
)

it('keeps a gray ramp neutral under brightness, hue and saturation changes', async () => {
  const data = Uint8Array.from({ length: 256 * 4 }, (_, i) => (i % 4 === 3 ? 171 : i >> 2))
  const image = images.fromRaw(data, { width: 256, height: 1, format: 'rgba8' })
  const expected = data.map((v, i) => (i % 4 === 3 ? v : Math.round(v / 2)))
  for (const options of [{}, { hue: 90 }, { saturation: 0 }, { saturation: 1.5, hue: 72 }]) {
    const actual = await image.modulate({ brightness: 0.5, ...options }).toRaw()
    expect(actual.data).toEqual(expected)
  }
})

it('rounds tiny offsets on both sides of the first half step and clips extreme chroma', async () => {
  const image = images.fromRaw(Uint8Array.of(0, 0, 0, 37, 0, 0, 255, 71), {
    width: 2,
    height: 1,
    format: 'rgba8',
  })
  // Adding 0.5 directly to the preceding float rounds it to 1.
  for (const lightness of [0.49999999999999994, 0.5, 0.5000000000000001]) {
    const gray = Math.round(lightness)
    const linear = await image.modulate({ lightness }).toRaw()
    expect([...linear.data]).toEqual([gray, gray, gray, 37, gray, gray, 255, 71])
    const rotated = await image
      .modulate({ brightness: 10, saturation: 10, hue: 90, lightness })
      .toRaw()
    expect([...rotated.data]).toEqual([gray, gray, gray, 37, 255, 0, 255, 71])
  }
})

it('rounds Rec. 709 luma consistently just below, on and above the 127.5 threshold', async () => {
  // Exact luma values are 127.4998, 127.5 and 127.5002.
  const data = Uint8Array.of(12, 153, 215, 30, 153, 162, 0, 160, 181)
  const image = images.fromRaw(data, { width: 3, height: 1, format: 'rgb8' })
  const gray = await image.grayscale().toRaw()
  expect([...gray.data]).toEqual([127, 128, 128])
  const desaturated = await image.modulate({ saturation: 0 }).toRaw()
  expect([...desaturated.data]).toEqual([127, 127, 127, 128, 128, 128, 128, 128, 128])
  const bins = (await histogram(image)).luma
  expect([bins[127], bins[128]]).toEqual([1, 2])
  const binary = await image.filter(threshold()).toRaw()
  expect([...binary.data]).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 255])
  const base = images.fromRaw(new Uint8Array(3), { width: 3, height: 1, format: 'gray8' })
  const overlay = rawOverlay(await image.toRaw())
  expect((await base.composite(overlay).toRaw()).data).toEqual(gray.data)
  const screened = await base.composite(overlay, { blend: blendMode('screen') }).toRaw()
  expect(screened.data).toEqual(gray.data)
})
