import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { explainImage } from '../src/explain.ts'
import { inspectJpegXl } from '../src/jpegxl.ts'
import { variants } from '../src/variants.ts'
import { Image } from './image-library.ts'

// See scripts/generate-color-fixtures.ts. Reference values come from the source
// samples, not a round trip through our decoder. Sharp reads the rendered bytes.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/color/${name}`, import.meta.url))
const rgb = async (bytes: Uint8Array) => [...(await sharp(bytes).removeAlpha().raw().toBuffer())]
const window = { center: 32768, width: 8192 }

// Allow one level for rounding when converting between pixel formats.
const expectSimilar = (actual: number[], expected: number[]) => {
  expect(actual).toHaveLength(expected.length)
  for (const [i, value] of expected.entries()) {
    expect(actual[i]).toBeGreaterThanOrEqual(value - 1)
    expect(actual[i]).toBeLessThanOrEqual(value + 1)
  }
}

it('windows packed grayscale samples in the same units as unpacked samples', async () => {
  for (const [depth, samples] of [
    [1, [0, 1, 0, 1, 0, 1, 0, 1]],
    [2, [0, 1, 2, 3]],
    [4, [4, 8]],
  ] as const) {
    const packed = await Image.open(fixture(`gray${depth}.png`))
    const unpacked = Image.fromRaw(Uint8Array.from(samples), {
      format: 'gray8',
      width: samples.length,
      height: 1,
    })
    const range = { center: 2 ** (depth - 1), width: 2 ** depth }
    const expected = await unpacked.window(range).toRaw()
    expect((await packed.window(range).toRaw()).data).toEqual(expected.data)
    expect([...(await packed.toRaw()).data]).toEqual(
      samples.map((v) => (v * 255) / (2 ** depth - 1)),
    )
  }
})

it.each(['gray.png', 'gray.jxl'])(
  'maps the native ICC ramp in %s before rendering',
  async (name) => {
    const image = await Image.open(fixture(name))
    const display = image.window(window)
    const expected = [0, 0, 64, 128, 191, 255, 255]
    expect([...(await display.toRaw()).data]).toEqual(expected)
    const explicit = await Image.open(fixture(name), { colorOutput: 'srgb' })
    expect([...(await explicit.window(window).toRaw()).data]).toEqual(expected)
    expect((await explainImage(display.webp())).precision.outputColorSemantics).toBeUndefined()
    const expectedRgb = expected.flatMap((v) => [v, v, v])
    for (const [format, output] of Object.entries({
      webp: display.webp({ lossless: true }),
      avif: display.avif({ lossless: 'rgb' }),
      jpeg: display.jpeg({ quality: 100 }),
      gif: display.gif(),
      png: display.png(),
      tiff: display.convertPixelFormat({ format: 'rgb8' }).tiff(),
    })) {
      const pixels = await rgb(await output.toBuffer())
      expect(pixels, format).toEqual(expectedRgb)
    }
    for (const output of [display.bmp(), display.qoi()]) {
      const reopened = await Image.open(await output.toBuffer())
      expect([...(await reopened.toRaw()).data]).toEqual(expectedRgb)
    }
    // A window consumes the profile. Reattaching it would brighten the midpoint again.
    const mask = image.to8Bit().ensureAlpha(0.5).extractChannel('alpha')
    for (const output of [display, mask]) {
      const incompatible = output.keepIcc().png()
      await expect(explainImage(incompatible)).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
      await expect(incompatible.toBuffer()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  },
)

it.each([8, 16])(
  'orients and resizes %i-bit linear samples once per destination',
  async (depth) => {
    const image = (await Image.open(fixture(`linear${depth}.png`))).autoOrient()
    const size = { width: 2, height: 2, fit: 'fill', kernel: 'nearest' } as const
    const outputs = await variants(
      image,
      {
        web: { ...size, format: 'webp', options: { lossless: true } },
        native: { ...size, format: 'png' },
        avif: { ...size, format: 'avif', options: { lossless: 'rgb' } },
      },
      { maxBatchBytes: 1 },
    )
    // Linear sRGB values after a clockwise turn and nearest-neighbor reduction.
    const native = [180, 100, 40, 32, 128, 255, 0, 1, 64, 255, 0, 128]
    const display = [219, 168, 110, 99, 188, 255, 0, 13, 137, 255, 0, 188]
    expect(await rgb(outputs.web)).toEqual(display)
    expect(await rgb(outputs.avif)).toEqual(display)
    const single = image.resize(size)
    expect(outputs.web).toEqual(await single.webp({ lossless: true }).toBuffer())
    expect(outputs.native).toEqual(await single.png().toBuffer())
    expect(outputs.avif).toEqual(await single.avif({ lossless: 'rgb' }).toBuffer())
    const kept = await (await Image.open(outputs.native)).toRaw()
    expect(kept.colorSemantics?.transfer.kind).toBe('linear')
    expect([...kept.data]).toEqual(depth === 8 ? native : native.map((v) => v * 257))
  },
)

it('matches 8-bit and 16-bit display colors after orientation and resizing', async () => {
  // Use the same resampling math at both depths. Lanczos may pre-shrink byte rows.
  const thumbnail = async (name: string) =>
    (await Image.open(fixture(name)))
      .autoOrient()
      .resize({ width: 1, height: 2, fit: 'fill', kernel: 'bilinear' })
      .webp({ lossless: true })
      .toBuffer()
  const a = await rgb(await thumbnail('linear8.png'))
  const b = await rgb(await thumbnail('linear16.png'))
  expect(a).toHaveLength(6)
  expectSimilar(b, a)
})

it.each([
  ['linear8.png', [99, 188, 255]],
  ['linear16.png', [99, 188, 255]],
  ['gamma16.png', [34, 137, 255]],
  ['p3-16.png', [0, 130, 255]],
] as const)(
  'preserves displayed colors when a four-color %s becomes indexed',
  async (name, expected) => {
    const image = (await Image.open(fixture(name))).to8Bit()
    const indexed = await image.png({ quantize: { colors: 4 } }).toBuffer()
    expect(indexed[25]).toBe(3)
    const display = async (bytes: Uint8Array) => {
      const reopened = await Image.open(bytes, { colorOutput: 'srgb' })
      return (await reopened.toRaw({ format: 'rgba8' })).data
    }
    const pixels = await display(indexed)
    expect(pixels).toEqual(await display(await image.png().toBuffer()))
    // The same stored samples (32, 128, 255) display differently under each transfer curve.
    expect([...pixels.slice(4, 7)]).toEqual(expected)
  },
)

it.each(['gamma16.png', 'p3-16.png', 'linear16.png'])(
  'preserves the color of an opaque overlay and untouched canvas pixels on %s',
  async (name) => {
    const base = (await Image.open(fixture(name))).to8Bit()
    const overlay = fixture('overlay.webp')
    const combined = base.composite(overlay, { left: 0, top: 0 })
    const encoded = await combined.png().toBuffer()
    const before = await base.toRaw()
    const after = await combined.toRaw()
    expect(after.data.slice(6)).toEqual(before.data.slice(6))
    expect(after.colorSemantics).toEqual(before.colorSemantics)
    const display = await Image.open(encoded, { colorOutput: 'srgb' })
    const result = (await display.toRaw()).data
    const expected = await rgb(overlay)
    expectSimilar([...result.slice(0, 3)], expected.slice(0, 3))
    expect((await rgb(await combined.webp({ lossless: true }).toBuffer())).slice(0, 3)).toEqual(
      expected.slice(0, 3),
    )
  },
)

it('blends an sRGB overlay in the target transfer curve without changing alpha', async () => {
  const image = await Image.open(fixture('linear8.png'))
  const combined = image.composite(fixture('overlay.webp'), { left: 0, top: 0 })
  // sRGB 128 and 64 decode to linear 55 and 13. Pixel two has alpha 128.
  const kept = await (await Image.open(await combined.png().toBuffer())).toRaw()
  expect([...kept.data.slice(0, 6)]).toEqual([55, 13, 0, 144, 91, 127])
  expect((await rgb(await combined.webp({ lossless: true }).toBuffer())).slice(0, 6)).toEqual([
    128, 64, 0, 177, 158, 127,
  ])
})

it('renders a linear JPEG XL overlay on a display canvas', async () => {
  const overlay = fixture('../jpegxl/m4-color/linear-8.jxl')
  const canvas = await Image.open(fixture('overlay.webp'))
  const output = await canvas.composite(overlay, { left: 0, top: 0 }).png().toBuffer()
  // The first two pixels in the existing cjxl gradient are [0,115,230] and [88,204,61].
  expect(await rgb(output)).toEqual([0, 179, 244, 159, 231, 134])
  const linear = await Image.open(fixture('linear8.png'))
  const native = await linear.composite(overlay, { left: 0, top: 0 }).toRaw()
  expect([...native.data.slice(0, 6)]).toEqual([0, 115, 230, 88, 204, 61])
  const p3 = fixture('../jpegxl/m4-color/p3-8.jxl')
  const mixed = await linear.composite(p3, { left: 0, top: 0 }).toRaw()
  // Display P3 shares the gradient's samples. Convert the primaries to linear sRGB.
  expect([...mixed.data.slice(0, 6)]).toEqual([0, 45, 218, 0, 159, 0])
})

it('uses the previous linear canvas for OVER and PREVIOUS across partial frames', async () => {
  const input = fixture('over.png')
  const timeline = await Image.open(input, { animated: true })
  const web = await timeline.webp({ lossless: true }).toBuffer()
  const pixels = await sharp(web, { animated: true }).ensureAlpha().raw().toBuffer()
  const expected = [99, 137, 188, 137, 99, 188].flatMap((v) => [v, v, v, 255])
  expect([...pixels]).toEqual(expected)
  const saved = await timeline.png().toBuffer()
  for (const frame of [0, 1, 2]) {
    const selected = await Image.open(saved, { frame })
    const bytes = await selected.webp({ lossless: true }).toBuffer()
    expect(await sharp(bytes).ensureAlpha().raw().toBuffer()).toEqual(
      pixels.subarray(frame * 8, frame * 8 + 8),
    )
  }
})

it('does not apply the source transfer curve to an extracted mask', async () => {
  const image = await Image.open(fixture('linear8.png'))
  const mask = image.ensureAlpha(0.5).extractChannel('alpha').png()
  expect((await explainImage(mask)).precision.outputColorSemantics).toBeUndefined()
  const reopened = await Image.open(await mask.toBuffer(), { colorOutput: 'srgb' })
  expect([...(await reopened.toRaw()).data]).toEqual(Array(8).fill(128))
  const animation = await Image.open(fixture('over.png'), { animated: true })
  const frames = await animation.extractChannel(3).png().toBuffer()
  expect(frames.includes('cICP')).toBe(false)
})

it('keeps JPEG XL channel geometry but drops tone mapping on alpha masks', async () => {
  const rgba = await Image.open(fixture('overlay.webp'))
  const bytes = await rgba
    .jpegxl({
      orientation: 6,
      intrinsicSize: { width: 20, height: 10 },
      toneMapping: {
        intensityTarget: 1000,
        minNits: 0,
        relativeToMaxDisplay: false,
        linearBelow: 0,
      },
    })
    .toBuffer()
  const jxl = await Image.open(bytes)
  for (const channel of [0, 3] as const) {
    const extract = jxl.extractChannel(channel)
    const encoded = await extract.jpegxl().toBuffer()
    const saved = await Image.open(encoded)
    expect((await inspectJpegXl(encoded)).toneMapping.intensityTarget).toBe(
      channel === 3 ? 255 : 1000,
    )
    expect(await saved.metadata()).toMatchObject({
      orientation: 6,
      intrinsicWidth: 20,
      intrinsicHeight: 10,
    })
    const upright = await saved.autoOrient().toRaw()
    expect(upright).toMatchObject({ width: 1, height: 2 })
    expect(upright.data).toEqual((await jxl.autoOrient().extractChannel(channel).toRaw()).data)
    if (channel === 3) expect([...upright.data]).toEqual([255, 128])
  }
  const rotated = await Image.open(await jxl.autoOrient().extractChannel(3).jpegxl().toBuffer())
  expect(await rotated.metadata()).toMatchObject({ orientation: 1, width: 1, height: 2 })
  expect((await rotated.metadata()).intrinsicWidth).toBeUndefined()
})
