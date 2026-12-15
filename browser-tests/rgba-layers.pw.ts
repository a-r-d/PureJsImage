import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const rowImages: typeof import('../src/browser.ts')
declare const rowLayers: typeof import('../src/rgba.ts')

test('composite uses raw and alpha layers from an independent browser bundle', async ({ page }) => {
  for (const [entry, name] of [
    ['src/browser.ts', 'rowImages'],
    ['src/rgba.ts', 'rowLayers'],
  ] as const) {
    const bundle = await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'browser',
      format: 'iife',
      globalName: name,
      write: false,
    })
    const content = bundle.outputFiles[0]?.text
    if (!content) throw new Error('Missing browser bundle')
    await page.addScriptTag({ content })
  }
  const actual = await page.evaluate(async () => {
    const images = rowImages.createImageLibrary([])
    const stamp = await images
      .fromRaw(Uint8Array.of(7, 21, 74, 255), { width: 1, height: 1, format: 'rgba8' })
      .toRaw()
    const mask = await images
      .fromRaw(Uint8Array.of(128), { width: 1, height: 1, format: 'gray8' })
      .toRaw()
    const output = await images
      .fromRaw(new Uint8Array(17 * 17 * 3).fill(88), { width: 17, height: 17, format: 'rgb8' })
      .convertPixelFormat({ format: 'rgba8', alpha: 1 })
      .composite(rowLayers.rawOverlay(stamp), { gravity: 'center' })
      .composite(rowLayers.pixelMask(mask), { gravity: 'center' })
      .composite(rowLayers.circleMask())
      .toImageData()
    const blended = await images
      .fromRaw(Uint8Array.of(255, 0, 255), { width: 1, height: 1, format: 'rgb8' })
      .composite(rowLayers.rawOverlay(stamp), { blend: rowLayers.blendMode('multiply') })
      .toRaw()
    const sum = await images
      .fromRaw(stamp.data, { width: 1, height: 1, format: 'rgba8' })
      .composite(rowLayers.rawOverlay(stamp), { blend: rowLayers.blendMode('add') })
      .toRaw()
    const center = (8 * 17 + 8) * 4
    return [
      Array.from(sum.data),
      Array.from(blended.data),
      Array.from(output.data.subarray(center, center + 4)),
      output.data[3],
      output.data.at(-1),
    ]
  })
  expect(actual).toEqual([[14, 42, 148, 255], [7, 0, 74], [7, 21, 74, 128], 0, 0])
})
