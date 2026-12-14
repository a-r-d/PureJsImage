import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const browserImages: typeof import('../src/browser.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const output: typeof import('../src/output.ts')
declare const geometry: typeof import('../src/geometry.ts')
declare const rgba: typeof import('../src/rgba.ts')
declare const cropping: typeof import('../src/smart-crop.ts')

test('creates, extends, trims and exports a rounded canvas with separate browser bundles', async ({
  page,
}) => {
  for (const [entry, globalName] of [
    ['src/browser.ts', 'browserImages'],
    ['src/codec-entries/png.ts', 'png'],
    ['src/output.ts', 'output'],
    ['src/geometry.ts', 'geometry'],
    ['src/rgba.ts', 'rgba'],
    ['src/smart-crop.ts', 'cropping'],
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
    const images = browserImages.createImageLibrary([png.pngCodec])
    const canvas = images.create({ width: 10, height: 8, background: '#ff000080' })
    const framed = canvas
      .warp(geometry.extend({ left: 2, bottom: 5 }))
      .warp(geometry.border(1, 'transparent'))
    const cut = await cropping.trim(framed)
    const rounded = cut.image.composite(rgba.roundedMask({ radius: 4 }))
    const alpha = await rounded.extractChannel('alpha').toRaw()
    const flat = await rounded.flatten({ background: '#ffffff' }).ensureAlpha(0.25).toImageData()
    const image = rounded.png()
    const { info, data } = await image.toBuffer({ resolveWithObject: true })
    const url = await output.toDataURL(image)
    const binary = await output.toBase64(image)
    const read = await images.open(data)
    return {
      region: cut.region,
      edge: alpha.data[0],
      center: alpha.data[45],
      flat: [...flat.data.slice(0, 4)],
      info,
      bytes: data.length,
      url: url === `data:image/png;base64,${binary}`,
      matches: atob(binary) === String.fromCharCode(...data),
      decoded: [...(await read.removeAlpha().toRaw()).data.slice(0, 3)],
    }
  })
  expect(result).toMatchObject({
    region: { x: 3, y: 1, width: 10, height: 8 },
    edge: 0,
    center: 128,
    flat: [255, 255, 255, 64],
    info: { width: 10, height: 8, channels: 4, format: 'png', size: result.bytes },
    url: true,
    matches: true,
    decoded: [255, 0, 0],
  })
})
