import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { createWasmPngAccelerator } from '../src/accelerator-entries/wasm-png-node.ts'
import { createPngCodec, pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { expectedIndexedRgba, indexedPng } from './helpers/indexed-png.ts'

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
