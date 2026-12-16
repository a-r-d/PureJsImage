import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const jxl: typeof import('../src/codec-entries/jpegxl.ts')
declare const webp: typeof import('../src/codec-entries/webp.ts')
declare const codecs: typeof import('../src/codec-entries/all.ts')
declare const filters: typeof import('../src/filters.ts')

test('rounds neutral colors and exact luma half steps consistently', async ({ page }) => {
  await loadBundles(page, { library: 'src/browser.ts', filters: 'src/filters.ts' })
  const result = await page.evaluate(async () => {
    const images = library.createImageLibrary([])
    const data = Uint8Array.of(5, 5, 5, 171, 30, 153, 162, 128)
    const image = images.fromRaw(data, { width: 2, height: 1, format: 'rgba8' })
    return {
      half: [...(await image.modulate({ brightness: 0.5 }).toRaw()).data],
      gray: [...(await image.grayscale().toRaw()).data],
      neutral: [...(await image.modulate({ saturation: 0, hue: 90 }).toRaw()).data],
      binary: [...(await image.filter(filters.threshold()).toRaw()).data],
    }
  })
  expect(result.half).toEqual([3, 3, 3, 171, 15, 77, 81, 128])
  expect(result.gray).toEqual([5, 128])
  expect(result.neutral).toEqual([5, 5, 5, 171, 128, 128, 128, 128])
  expect(result.binary).toEqual([0, 0, 0, 171, 255, 255, 255, 128])
})

test('uses source grayscale units across codecs before saving a thumbnail', async ({ page }) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    codecs: 'src/codec-entries/all.ts',
  })
  const result = await page.evaluate(
    async ({ ramps, jp2 }) => {
      const images = library.createImageLibrary(codecs.allCodecs)
      const outputs = []
      for (const ramp of ramps) {
        const image = await images.open(Uint8Array.from(ramp))
        const encoded = await image.window({ center: 2, width: 4 }).png().toUint8Array()
        outputs.push([...(await (await images.open(encoded)).toRaw()).data])
      }
      const deep = await images.open(Uint8Array.from(jp2))
      const crop = await deep
        .window({ center: 32768, width: 4 })
        .crop({ x: 3, y: 3, width: 2, height: 1 })
        .toRaw()
      return { outputs, crop: [...crop.data] }
    },
    {
      ramps: ['png', 'pgm', 'tif', 'jxl'].map((ext) => [
        ...readFileSync(`tests/fixtures/color/gray2.${ext}`),
      ]),
      jp2: [...readFileSync('benchmark/corpus/files/jp2/openjpeg-lossless-gray16.jp2')],
    },
  )
  for (const output of result.outputs) expect(output).toEqual([0, 63, 127, 191])
  expect(result.crop).toEqual([64, 128])
})

test('uses original samples for windows and matches overlays to the canvas', async ({ page }) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    png: 'src/codec-entries/png.ts',
    jxl: 'src/codec-entries/jpegxl.ts',
    webp: 'src/codec-entries/webp.ts',
  })
  const fixture = (name: string) => [...readFileSync(`tests/fixtures/color/${name}`)]
  const result = await page.evaluate(
    async ({ gray, canvas, overlay, gradient, packed, tagged }) => {
      const images = library.createImageLibrary([png.pngCodec, jxl.jpegxlCodec, webp.webpCodec])
      const image = await images.open(Uint8Array.from(gray))
      const ramp = await image
        .window({ center: 32768, width: 8192 })
        .webp({ lossless: true })
        .toUint8Array()
      const linear = await images.open(Uint8Array.from(canvas))
      const native = await linear.composite(Uint8Array.from(overlay), { left: 0, top: 0 }).toRaw()
      const display = await images.open(Uint8Array.from(overlay))
      const low = await images.open(Uint8Array.from(packed))
      const oriented = await images.open(await display.jpegxl({ orientation: 6 }).toUint8Array())
      const mask = await images.open(await oriented.extractChannel(3).jpegxl().toUint8Array())
      const colors = []
      for (const input of tagged) {
        const base = await images.open(Uint8Array.from(input))
        const output = await base
          .to8Bit()
          .composite(Uint8Array.from(overlay), { left: 0, top: 0 })
          .png()
          .toUint8Array()
        const reopened = await images.open(output, { colorOutput: 'srgb' })
        colors.push([...(await reopened.toRaw()).data.slice(0, 3)])
      }
      const logo = await display
        .composite(Uint8Array.from(gradient), { left: 0, top: 0 })
        .toRaw({ format: 'rgba8' })
      return {
        ramp: [...(await (await images.open(ramp)).toRaw({ format: 'rgba8' })).data].filter(
          (_, i) => i % 4 === 0,
        ),
        native: [...native.data.slice(0, 6)],
        logo: [...logo.data],
        packed: [...(await low.window({ center: 8, width: 16 }).toRaw()).data],
        mask: await mask.autoOrient().metadata(),
        colors,
      }
    },
    {
      gray: fixture('gray.jxl'),
      canvas: fixture('linear8.png'),
      overlay: fixture('overlay.webp'),
      gradient: fixture('../jpegxl/m4-color/linear-8.jxl'),
      packed: fixture('gray4.png'),
      tagged: [fixture('gamma16.png'), fixture('p3-16.png')],
    },
  )
  expect(result.ramp).toEqual([0, 0, 64, 128, 191, 255, 255])
  expect(result.native).toEqual([55, 13, 0, 144, 91, 127])
  expect(result.logo).toEqual([0, 179, 244, 255, 159, 231, 134, 255])
  expect(result.packed).toEqual([63, 127])
  expect(result.mask).toMatchObject({ width: 1, height: 2, orientation: 1 })
  expect(result.colors).toEqual([
    [128, 64, 0],
    [128, 64, 1],
  ])
})
