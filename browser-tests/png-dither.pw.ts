import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const png: typeof import('../src/codec-entries/png.ts')

test('dithered PNG pixels match Node at odd and nearly full palette sizes', async ({ page }) => {
  await loadBundles(page, { library: 'src/browser.ts', png: 'src/codec-entries/png.ts' })
  const layout = { width: 47, height: 19, format: 'rgba8' } as const
  const data = Uint8Array.from({ length: layout.width * layout.height * 4 }, (_, i) =>
    i % 4 === 3 ? 255 - ((i >> 2) % 7) * 30 : i * 71 + (i >> 4),
  )
  const image = createImageLibrary([pngCodec]).fromRaw(data, layout)
  for (const colors of [17, 240, 255]) {
    const options = { quantize: { colors, dither: 1 } }
    const expected = await image.png(options).toBuffer()
    const actual = await page.evaluate(
      async ({ pixels, layout, options }) => {
        const images = library.createImageLibrary([png.pngCodec])
        return [
          ...(await images.fromRaw(Uint8Array.from(pixels), layout).png(options).toUint8Array()),
        ]
      },
      { pixels: [...data], layout, options },
    )
    // Runtime compressors can legitimately produce different IDAT bytes.
    const browser = PNG.sync.read(Buffer.from(actual))
    expect(browser.data.equals(PNG.sync.read(Buffer.from(expected)).data), String(colors)).toBe(
      true,
    )
  }
})

declare const pngDither: typeof import('../src/codecs/png-encode.ts') &
  typeof import('../src/sink.ts') &
  typeof import('../src/browser-runtime.ts')

test('indexed PNG dithering matches the bounded exhaustive path in the browser', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `export { createPngEncoder } from './src/codecs/png-encode.ts'
      export { Uint8ArraySink } from './src/sink.ts'
      export { browserRuntime } from './src/browser-runtime.ts'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'pngDither',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing PNG browser bundle')
  await page.addScriptTag({ content })
  const equal = await page.evaluate(async () => {
    const width = 256,
      height = 128
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 ? 255 - (i >> 11) : i * 73 + (i >> 6),
    )
    const encode = async (maxWorkingBytes: number) => {
      const sink = new pngDither.Uint8ArraySink()
      const encoder = await pngDither.createPngEncoder(sink, {
        width,
        height,
        pixelFormat: 'rgba8',
        runtime: pngDither.browserRuntime,
        options: { quantize: { colors: 128, dither: 1, maxWorkingBytes } },
      })
      await encoder.write({ x: 0, y: 0, width, height, stride: width * 4, format: 'rgba8', data })
      await encoder.finish()
      return sink.toUint8Array()
    }
    const full = await encode(4 * 1024 * 1024 + data.length + 8 + width * 32 + (width + 2) * 32)
    const indexed = await encode(8 * 1024 * 1024)
    return (
      full[25] === 3 &&
      full.length === indexed.length &&
      full.every((byte, i) => byte === indexed[i])
    )
  })
  expect(equal).toBe(true)
})
