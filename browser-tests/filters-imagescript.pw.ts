import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const browserImages: typeof import('../src/browser.ts')
declare const filters: typeof import('../src/filters.ts')
declare const avif: typeof import('../src/codec-entries/avif.ts')

test('removes a matte, recolors a cutout and inverts HSL lightness and HSV value', async ({
  page,
}) => {
  for (const [entry, globalName] of [
    ['src/browser.ts', 'browserImages'],
    ['src/filters.ts', 'filters'],
    ['src/codec-entries/avif.ts', 'avif'],
  ] as const) {
    const result = await build({
      entryPoints: [entry],
      globalName,
      platform: 'browser',
      bundle: true,
      write: false,
      format: 'iife',
    })
    const content = result.outputFiles[0]?.text
    if (!content) throw new Error('Missing browser bundle')
    await page.addScriptTag({ content })
  }
  const result = await page.evaluate(async () => {
    const images = browserImages.createImageLibrary([avif.avifCodec])
    const size = { width: 1, height: 2, format: 'rgba8' } as const
    const photo = images.fromRaw(Uint8Array.of(255, 255, 255, 255, 255, 128, 128, 128), size)
    const cutout = photo.filter(filters.colorToAlpha())
    const paint = await images
      .fromRaw(Uint8Array.of(255, 255, 255, 10, 10, 30, 40, 0), size)
      .toRaw()
    const light = await cutout
      .filter(filters.recolor(paint))
      .filter(filters.invertLightness())
      .toRaw()
    const value = await cutout
      .filter(filters.recolor('#0a1e28'))
      .filter(filters.invertValue())
      .toRaw()
    const file = await photo.removeAlpha().avif({ lossless: 'rgb' }).toUint8Array()
    const opaque = await images.open(file)
    const output = opaque.avif({ lossless: 'rgb' }).filter(filters.colorToAlpha())
    const masked = opaque.avif({ lossless: 'rgb' }).filter(filters.boolean(paint, 'and'))
    const reopened = await images.open(await output.toUint8Array())
    return {
      light: [...light.data],
      value: [...value.data],
      planned: await output.metadata(),
      masked: await masked.metadata(),
      decoded: [...(await reopened.toRaw()).data],
    }
  })
  expect(result).toMatchObject({
    light: [0, 0, 0, 0, 215, 235, 245, 64],
    value: [54, 161, 215, 0, 54, 161, 215, 64],
    planned: { hasAlpha: true, channels: 4, chromaSubsampling: '444' },
    masked: { hasAlpha: true, channels: 4 },
    decoded: [255, 255, 255, 0, 255, 0, 0, 127],
  })
})
