import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const jxl: typeof import('../src/codec-entries/jpegxl.ts')
declare const webp: typeof import('../src/codec-entries/webp.ts')

test('uses original samples for windows and matches overlays to the canvas', async ({ page }) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    png: 'src/codec-entries/png.ts',
    jxl: 'src/codec-entries/jpegxl.ts',
    webp: 'src/codec-entries/webp.ts',
  })
  const fixture = (name: string) => [...readFileSync(`tests/fixtures/color/${name}`)]
  const result = await page.evaluate(
    async ({ gray, canvas, overlay, gradient }) => {
      const images = library.createImageLibrary([png.pngCodec, jxl.jpegxlCodec, webp.webpCodec])
      const image = await images.open(Uint8Array.from(gray))
      const ramp = await image
        .window({ center: 32768, width: 8192 })
        .webp({ lossless: true })
        .toUint8Array()
      const linear = await images.open(Uint8Array.from(canvas))
      const native = await linear.composite(Uint8Array.from(overlay), { left: 0, top: 0 }).toRaw()
      const display = await images.open(Uint8Array.from(overlay))
      const logo = await display
        .composite(Uint8Array.from(gradient), { left: 0, top: 0 })
        .toRaw({ format: 'rgba8' })
      return {
        ramp: [...(await (await images.open(ramp)).toRaw({ format: 'rgba8' })).data].filter(
          (_, i) => i % 4 === 0,
        ),
        native: [...native.data.slice(0, 6)],
        logo: [...logo.data],
      }
    },
    {
      gray: fixture('gray.jxl'),
      canvas: fixture('linear8.png'),
      overlay: fixture('overlay.webp'),
      gradient: fixture('../jpegxl/m4-color/linear-8.jxl'),
    },
  )
  expect(result.ramp).toEqual([0, 0, 64, 128, 191, 255, 255])
  expect(result.native).toEqual([55, 13, 0, 144, 91, 127])
  expect(result.logo).toEqual([0, 179, 244, 255, 159, 231, 134, 255])
})
