import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { explainImage } from '../src/explain.ts'
import { variants } from '../src/variants.ts'
import { Image } from './image-library.ts'

// See scripts/generate-color-fixtures.ts. Reference values come from the source
// samples, not a round trip through our decoder. Sharp reads the rendered bytes.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/color/${name}`, import.meta.url))
const rgb = async (bytes: Uint8Array) => [...(await sharp(bytes).removeAlpha().raw().toBuffer())]
const window = { center: 32768, width: 8192 }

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
    const kept = await (await Image.open(outputs.native)).toRaw()
    expect(kept.colorSemantics?.transfer.kind).toBe('linear')
    expect([...kept.data]).toEqual(depth === 8 ? native : native.map((v) => v * 257))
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
  const last = await Image.open(input, { frame: 2 })
  expect(await rgb(await last.webp({ lossless: true }).toBuffer())).toEqual([
    99, 99, 99, 188, 188, 188,
  ])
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
  const rgba = await Image.open(fixture('overlay.webp'))
  const jxl = await Image.open(await rgba.jpegxl().toBuffer())
  const alpha = await jxl.extractChannel(3).jpegxl().toBuffer()
  expect([...(await (await Image.open(alpha)).toRaw()).data]).toEqual([255, 128])
})
