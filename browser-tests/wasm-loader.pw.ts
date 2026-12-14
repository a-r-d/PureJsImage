import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Consumer = Pick<typeof import('../src/browser.ts'), 'createImageLibrary'> &
  Pick<typeof import('../src/codec-entries/png.ts'), 'pngCodec'> &
  Pick<typeof import('../src/accelerator-entries/wasm-png-browser.ts'), 'createWasmPngAccelerator'>

test('independent browser registrations retry a failed WASM fetch and share the retry', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { createImageLibrary } from './src/browser.ts'
        export { pngCodec } from './src/codec-entries/png.ts'
        export { createWasmPngAccelerator } from './src/accelerator-entries/wasm-png-browser.ts'
      `,
    },
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing browser bundle')
  const requests: string[] = []
  await page.route('/wasm-loader.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body }),
  )
  await page.route('/wasm-loader.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '' }),
  )
  await page.route('/png-codec*.wasm', (route) => {
    const name = new URL(route.request().url()).pathname
    requests.push(name)
    if (requests.length <= 2) return route.fulfill({ status: 503 })
    return route.fulfill({
      path: 'src/accelerator-entries/png-codec-simd.wasm',
      contentType: 'application/wasm',
    })
  })
  await page.goto('/wasm-loader.html')
  const match = await page.evaluate(async (url) => {
    const { createImageLibrary, pngCodec, createWasmPngAccelerator }: Consumer = await import(url)
    const data = Uint8Array.from({ length: 256 * 256 * 3 }, (_, i) => i % 239)
    const encode = () => {
      const lib = createImageLibrary({
        codecs: [pngCodec],
        accelerators: [createWasmPngAccelerator()],
      })
      return lib
        .fromRaw(data, { width: 256, height: 256, format: 'rgb8' })
        .png({ compressionLevel: 6 })
        .toUint8Array()
    }
    const fallback = await encode()
    const results = await Promise.all([encode(), encode()])
    return results.every(
      (bytes) => bytes.length === fallback.length && bytes.every((v, i) => v === fallback[i]),
    )
  }, '/wasm-loader.js')
  expect(match).toBe(true)
  expect(requests).toEqual(['/png-codec-simd.wasm', '/png-codec.wasm', '/png-codec-simd.wasm'])
})
