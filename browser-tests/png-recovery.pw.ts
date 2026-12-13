import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { expectedIndexedRgba, indexedPng, paletteRows } from '../tests/helpers/indexed-png.ts'

declare const pngApi: typeof import('../src/browser.ts') &
  typeof import('../src/codec-entries/png.ts')

test('PNG recovery is opt-in for invalid indices and bounded inflated padding', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `export * from './src/browser.ts'
                 export * from './src/codec-entries/png.ts'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'pngApi',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing PNG browser bundle')
  await page.addScriptTag({ content })
  const pixels = await page.evaluate(
    async (bytes) => {
      const image = await pngApi.createImageLibrary([pngApi.pngCodec]).open(Uint8Array.from(bytes))
      const result = await image.crop({ x: 1, y: 1, width: 7, height: 33 }).toRaw()
      return [...result.data]
    },
    [...paletteRows(8, 34, 256, false)],
  )
  expect(pixels).toEqual(
    Array.from({ length: 7 * 33 * 3 }, (_, i) => {
      const index = ((1 + (Math.floor(i / 3) % 7)) * 71 + (1 + Math.floor(i / 21)) * 109) % 256
      return ((index * 3 + (i % 3)) * 37 + 91) & 255
    }),
  )
  const cases = []
  for (const depth of [1, 2, 4, 8] as const) {
    for (const adam7 of [false, true]) {
      for (const alpha of [false, true]) {
        cases.push({ bytes: [...indexedPng(depth, adam7, alpha)], alpha })
      }
    }
  }
  const results = await page.evaluate(
    async ({ inputs, padded }) => {
      const plain = pngApi.createImageLibrary([pngApi.pngCodec])
      const library = pngApi.createImageLibrary([
        pngApi.createPngCodec({ invalidPaletteIndex: 'opaque-black' }),
      ])
      const decode = async (images: typeof plain, input: number[], tolerantDecoding: boolean) => {
        try {
          const image = await images.open(Uint8Array.from(input), { tolerantDecoding })
          return [...(await image.toRaw({ format: 'rgba8' })).data]
        } catch (error) {
          if (error instanceof pngApi.ImageError) return error.code
          throw error
        }
      }
      const outputs = []
      for (const bytes of inputs) {
        outputs.push([
          await decode(plain, bytes, true),
          await decode(library, bytes, false),
          await decode(library, bytes, true),
        ])
      }
      const withPadding = (maxExtraInflatedBytes: number) =>
        pngApi.createImageLibrary([
          pngApi.createPngCodec({ invalidPaletteIndex: 'opaque-black', maxExtraInflatedBytes }),
        ])
      const exact = withPadding(4)
      const short = withPadding(3)
      const recovered = []
      for (const bytes of padded) {
        recovered.push([
          await decode(library, bytes, true),
          await decode(exact, bytes, true),
          await decode(short, bytes, true),
        ])
      }
      return { outputs, recovered }
    },
    {
      inputs: cases.map(({ bytes }) => bytes),
      padded: [false, true].map((adam7) => [...indexedPng(8, adam7, true, 'extra-row')]),
    },
  )
  expect(results.outputs).toEqual(
    cases.map(({ alpha }) => ['INVALID_INPUT', 'INVALID_INPUT', expectedIndexedRgba(alpha)]),
  )
  expect(results.recovered).toEqual(
    [false, true].map(() => ['INVALID_INPUT', expectedIndexedRgba(true), 'LIMIT_EXCEEDED']),
  )
})
