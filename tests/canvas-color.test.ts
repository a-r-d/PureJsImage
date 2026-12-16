import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { affine, extend } from '../src/geometry.ts'
import { layers, rawOverlay } from '../src/rgba.ts'
import { variants } from '../src/variants.ts'
import { Image } from './image-library.ts'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/color/${name}`, import.meta.url))
const display = async (bytes: Uint8Array) =>
  (await (await Image.open(bytes, { colorOutput: 'srgb' })).toRaw({ format: 'rgba8' })).data

it.each(['linear8.png', 'linear16.png', 'gamma16.png', 'p3-16.png'])(
  'renders %s consistently through lossless display formats',
  async (name) => {
    const native = await Image.open(fixture(name))
    const expected = await display(await native.to8Bit().png().toBuffer())
    for (const source of [native, native.to8Bit()]) {
      for (const format of ['bmp', 'tiff', 'tga', 'ppm', 'pam', 'qoi'] as const) {
        const output = await source[format]().toBuffer()
        const pixels = await display(output)
        expect(pixels, format).toHaveLength(expected.length)
        // Converting before depth reduction can change the last bit.
        for (const [i, sample] of expected.entries())
          expect(Math.abs(Number(pixels[i]) - sample), `${format} sample ${i}`).toBeLessThanOrEqual(
            1,
          )
      }
    }
  },
)

it('preserves linear QOI color and alpha through a default re-encode', async () => {
  const image = (await Image.open(fixture('linear8.png'))).ensureAlpha(0.5)
  const encoded = await image.qoi({ colorspace: 'linear' }).toBuffer()
  const reopened = await Image.open(encoded)
  const copy = await reopened.qoi().toBuffer()
  const srgb = await reopened.qoi({ colorspace: 'srgb' }).toBuffer()
  expect([encoded[13], copy[13], srgb[13]]).toEqual([1, 1, 0])
  expect(await display(srgb)).toEqual(await display(copy))
  expect(await display(await reopened.png().toBuffer())).toEqual(await display(copy))
  expect((await reopened.toRaw()).data).toEqual((await image.toRaw()).data)
  expect(await display(copy)).toEqual(await display(await image.png().toBuffer()))
  expect(await reopened.webp({ lossless: true }).toBuffer()).toEqual(
    await image.webp({ lossless: true }).toBuffer(),
  )
  const size = { width: 2, height: 1, kernel: 'nearest' } as const
  const outputs = await variants(reopened, {
    native: { ...size, format: 'png' },
    web: { ...size, format: 'webp', options: { lossless: true } },
  })
  const single = reopened.resize(size)
  expect(outputs.native).toEqual(await single.png().toBuffer())
  expect(outputs.web).toEqual(await single.webp({ lossless: true }).toBuffer())
})

it.each(['linear8.png', 'linear16.png', 'gamma16.png', 'p3-16.png'])(
  'matches raw and encoded overlays in both directions for %s',
  async (name) => {
    const tagged = (await Image.open(fixture(name))).to8Bit()
    const plain = await Image.open(fixture('overlay.webp'))
    for (const [canvas, label] of [
      [plain, tagged],
      [tagged, plain],
    ] as const) {
      const pixels = await label.toRaw()
      const position = { left: -1, top: 0 }
      const raw = canvas.composite(rawOverlay(pixels), position)
      const encoded = canvas.composite(await label.png().toBuffer(), position)
      const original = pixels.data.slice()
      const expected = await encoded.toRaw()
      expect((await raw.toRaw()).data).toEqual(expected.data)
      expect(await raw.webp({ lossless: true }).toBuffer()).toEqual(
        await encoded.webp({ lossless: true }).toBuffer(),
      )
      expect((await raw.toRaw()).data).toEqual(expected.data)
      expect(pixels.data).toEqual(original)
    }
  },
)

it.each(['linear8.png', 'linear16.png', 'gamma16.png', 'p3-16.png'])(
  'keeps the same display background for %s through PNG and WebP',
  async (name) => {
    const base = (await Image.open(fixture(name))).to8Bit().ensureAlpha(0)
    const background = '#b48060'
    for (const job of [
      base.flatten({ background }),
      base.resize({ width: 8, height: 2, fit: 'contain', background }),
      base.rotate(45, { background }),
      base.warp(extend({ left: 1, background })),
      base.warp(affine([1, 0, 0, 1], { dx: 1, background })),
    ]) {
      const png = await display(await job.png().toBuffer())
      const web = await sharp(await job.webp({ lossless: true }).toBuffer())
        .ensureAlpha()
        .raw()
        .toBuffer()
      expect([...web.slice(0, 3)]).toEqual([180, 128, 96])
      expect(png[3]).toBe(255)
      for (let c = 0; c < 3; c++)
        expect(Math.abs(Number(png[c]) - Number(web[c]))).toBeLessThanOrEqual(1)
    }
  },
)

it('tiles linear raw layers without recoloring a matching canvas or its alpha', async () => {
  const image = (await Image.open(fixture('linear8.png'))).ensureAlpha(0.5)
  const input = await image.toRaw()
  const tiled = layers([{ input, tile: true, operation: 'source' }])
  expect((await image.composite(tiled).toRaw()).data).toEqual(input.data)
  const plain = Image.create({ width: 8, height: 4 })
  const actual = await plain.composite(tiled).toRaw()
  const expected = await display(await image.png().toBuffer())
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 8; x += 4) {
      const offset = (y * 8 + x) * 4
      const start = (y % 2) * 16
      expect(actual.data.slice(offset, offset + 16)).toEqual(expected.slice(start, start + 16))
    }
})

it('retains dark background precision and untouched samples on a native linear canvas', async () => {
  const image = await Image.open(fixture('linear16.png'))
  const padded = image.resize({ width: 8, height: 2, fit: 'contain', background: '#01020380' })
  const data = await padded.toRaw()
  expect(data.format).toBe('rgba16')
  const rendered = await display(await padded.png().toBuffer())
  expect([...rendered.slice(0, 4)]).toEqual([1, 2, 3, 128])
  const center = await padded.crop({ x: 2, y: 0, width: 4, height: 2 }).toRaw()
  expect(center.data).toEqual(
    (await image.convertPixelFormat({ format: 'rgba16', alpha: 1 }).toRaw()).data,
  )
})
