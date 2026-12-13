import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const webpApi: typeof import('../src/browser.ts') &
  typeof import('../src/codec-entries/webp.ts')

test('lossless WebP preserves hidden RGB at default and maximum effort', async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `export * from './src/browser.ts'
                 export * from './src/codec-entries/webp.ts'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'webpApi',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing WebP browser bundle')
  await page.addScriptTag({ content })
  const results = await page.evaluate(async () => {
    const images = webpApi.createImageLibrary([webpApi.webpCodec])
    const width = 257
    const height = 97
    const pixels = new Uint8Array(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      const x = i % width
      const y = Math.floor(i / width)
      pixels.set([x, y, x * 17 + y * 31, (x + y) % 5 ? 255 : 0], i * 4)
    }
    const image = images.fromRaw(pixels, { width, height, format: 'rgba8' })
    const results = []
    for (const effort of [4, 6]) {
      const bytes = await image.webp({ lossless: true, effort }).toUint8Array()
      const raw = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
      results.push(
        raw.data.length === pixels.length && pixels.every((byte, i) => raw.data[i] === byte),
      )
    }
    return results
  })
  expect(results).toEqual([true, true])
})
