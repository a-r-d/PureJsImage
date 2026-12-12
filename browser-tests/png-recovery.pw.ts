import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { expectedIndexedRgba, indexedPng } from '../tests/helpers/indexed-png.ts'

declare const pngApi: typeof import('../src/browser.ts') &
  typeof import('../src/codec-entries/png.ts')

test('PNG recovery is opt-in for packed, 8-bit and Adam7 palette samples', async ({ page }) => {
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
  const cases = []
  for (const depth of [1, 2, 4, 8] as const) {
    for (const adam7 of [false, true]) {
      for (const alpha of [false, true]) {
        cases.push({ bytes: [...indexedPng(depth, adam7, alpha)], alpha })
      }
    }
  }
  const results = await page.evaluate(
    async (inputs) => {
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
      return outputs
    },
    cases.map(({ bytes }) => bytes),
  )
  expect(results).toEqual(
    cases.map(({ alpha }) => ['INVALID_INPUT', 'INVALID_INPUT', expectedIndexedRgba(alpha)]),
  )
})
