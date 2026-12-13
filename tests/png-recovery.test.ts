import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { createWasmPngAccelerator } from '../src/accelerator-entries/wasm-png-node.ts'
import { createPngCodec, pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { expectedIndexedRgba, indexedPng, paletteRows } from './helpers/indexed-png.ts'

const recovery = createPngCodec({ invalidPaletteIndex: 'opaque-black' })
const images = createImageLibrary([recovery])

describe('PNG palette index recovery', () => {
  it('rejects malformed codec options from JavaScript with INVALID_INPUT', () => {
    for (const options of [null, false, 0, '', [], { invalidPaletteIndex: 'ignore' }]) {
      expect(() => Reflect.apply(createPngCodec, undefined, [options])).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
    }
  })

  it('requires the opt-in codec even when tolerant decoding is on', async () => {
    const input = indexedPng(8, false, true)
    for (const codec of [
      pngCodec,
      createPngCodec(),
      createPngCodec({ invalidPaletteIndex: 'error' }),
    ]) {
      const library = createImageLibrary([codec])
      for (const options of [{}, { tolerantDecoding: true }, { tolerantDecoding: false }]) {
        const image = await library.open(input, options)
        await expect(image.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      }
    }
  })

  it.each([1, 2, 4, 8] as const)(
    'recovers %i-bit samples in both scanline paths',
    async (depth) => {
      const accelerated = createImageLibrary({
        codecs: [recovery],
        accelerators: [createWasmPngAccelerator({ minimumPixels: 1 })],
      })
      for (const interlaced of [false, true]) {
        for (const transparency of [false, true]) {
          const input = indexedPng(depth, interlaced, transparency)
          for (const library of [images, accelerated]) {
            const preview = await library.open(input)
            const raw = await preview.toRaw({ format: 'rgba8' })
            expect([...raw.data]).toEqual(expectedIndexedRgba(transparency))
            const strict = await library.open(input, { tolerantDecoding: false })
            await expect(strict.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
          }
        }
      }
    },
  )

  it('keeps the same policy for APNG frame selection and animation output', async () => {
    const input = indexedPng(8, false, true, 'animation')
    for (const selection of [{ frame: 0 }, { animated: true }]) {
      const image = await images.open(input, selection)
      const output = await image.png().toBuffer()
      expect([...PNG.sync.read(Buffer.from(output)).data]).toEqual(expectedIndexedRgba(true))
      const strict = await images.open(input, { ...selection, tolerantDecoding: false })
      await expect(strict.png().toBuffer()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it('rejects excess indexed alpha before reading the tRNS payload', async () => {
    const bytes = indexedPng(8, false, true, 'long-alpha')
    const start = bytes.indexOf('tRNS') + 4
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        if (offset + length > start) throw new Error('Read past the tRNS header')
        return bytes.subarray(offset, offset + length)
      },
    }
    for (const codec of [pngCodec, recovery]) {
      if (!codec.createDecoder) throw new Error('Missing PNG decoder')
      await expect(codec.createDecoder(source, defaultImageLimits)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Indexed PNG transparency exceeds its palette',
      })
      // Header inspection reports the presence of transparency without decoding pixels.
      const image = await createImageLibrary([codec]).open(bytes)
      await expect(image.metadata()).resolves.toMatchObject({ hasAlpha: true })
    }
  })

  it('still validates the original palette, scanline count and pixel limit', async () => {
    for (const interlaced of [false, true]) {
      for (const variant of ['missing', 'malformed', 'extra-row'] as const) {
        const bytes = indexedPng(8, interlaced, false, variant)
        const decode = async () => (await images.open(bytes)).toRaw()
        await expect(decode()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      }
    }
    const decode = async () =>
      (await images.open(indexedPng(8, false, true), { limits: { maxPixels: 5 } })).toRaw()
    await expect(decode()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})

describe('8-bit indexed scanlines', () => {
  const strict = createImageLibrary([pngCodec])
  it('expands each crop tail across block boundaries with full and partial palettes', async () => {
    for (const count of [3, 256])
      for (const alpha of [true, false]) {
        const input = paletteRows(19, 69, count, alpha)
        const reference = PNG.sync.read(input)
        const image = await strict.open(input)
        for (const width of [1, 2, 3, 4, 5, 6, 7, 16]) {
          const raw = await image.crop({ x: 3, y: 2, width, height: 67 }).toRaw({ format: 'rgba8' })
          const expected = Buffer.concat(
            Array.from({ length: 67 }, (_, row) => {
              const start = ((row + 2) * 19 + 3) * 4
              return reference.data.subarray(start, start + width * 4)
            }),
          )
          expect(expected.equals(Uint8Array.from(raw.data))).toBe(true)
        }
      }
  })

  it('reports the first invalid index inside a group or tail and respects the recovery policy', async () => {
    for (const alpha of [false, true])
      for (const position of [0, 1, 2, 3, 4, 8, 10]) {
        const bad = Array<number>(position).fill(0)
        bad.push(7, 251)
        const input = paletteRows(13, 1, 3, alpha, bad)
        await expect((await strict.open(input)).toRaw()).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          message: 'PNG palette index 7 is out of range',
        })
        const recovered = await (await images.open(input)).toRaw({ format: 'rgba8' })
        expect([...recovered.data.subarray(position * 4, position * 4 + 8)]).toEqual([
          0, 0, 0, 255, 0, 0, 0, 255,
        ])
      }
  })
})
