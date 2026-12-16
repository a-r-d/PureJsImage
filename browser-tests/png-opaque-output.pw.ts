import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const png: typeof import('../src/codec-entries/png.ts')

test('PNG gradients drop only fully opaque alpha and preserve the last hidden color', async ({
  page,
}) => {
  await loadBundles(page, { library: 'src/browser.ts', png: 'src/codec-entries/png.ts' })
  const layout = { width: 257, height: 107, format: 'rgba8' } as const
  const { width, height } = layout
  const results = await page.evaluate(async (layout) => {
    const { width, height } = layout
    const images = library.createImageLibrary([png.pngCodec])
    const pixels = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        pixels[i] = x
        pixels[i + 1] = y
        pixels[i + 2] = (x + y) >>> 1
        pixels[i + 3] = 255
      }
    const results = []
    for (const alpha of [255, 254, 0]) {
      pixels[pixels.length - 1] = alpha
      const image = images.fromRaw(pixels, layout)
      const output = await image.png().toUint8Array()
      const reference = await image.png({ palette: false }).toUint8Array()
      results.push({ alpha, output: [...output], reference: [...reference] })
    }
    return {
      comparisons: results,
      multiCpu: typeof Worker === 'function' && navigator.hardwareConcurrency > 1,
    }
  }, layout)
  for (const { alpha, output, reference } of results.comparisons) {
    const encoded = Buffer.from(output)
    const rgba = Buffer.from(reference)
    const rgb = alpha === 255 && results.multiCpu
    expect(encoded[25]).toBe(rgb ? 2 : 6)
    if (rgb) expect(encoded.length).toBeLessThan(rgba.length)
    else expect(encoded.equals(rgba)).toBe(true)
    const decoded = PNG.sync.read(encoded)
    expect(decoded.data.equals(PNG.sync.read(rgba).data)).toBe(true)
    expect([...decoded.data.subarray(-4)]).toEqual([
      (width - 1) & 255,
      height - 1,
      (width + height - 2) >>> 1,
      alpha,
    ])
  }
})
