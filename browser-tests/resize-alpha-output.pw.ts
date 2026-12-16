import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')

test('matches a resized mask across changing transparent margins and empty rows', async ({
  page,
}) => {
  await loadBundles(page, { library: 'src/browser.ts' })
  const matches = await page.evaluate(async () => {
    const width = 99
    const height = 47
    const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
      const x = (i >> 2) % width
      const y = Math.floor(i / (width * 4))
      if (i % 4 !== 3) return (i * 53) & 255
      const band = y >> 1
      return band % 5 === 0 || x < 7 + band || x > 90 - band ? 0 : (x * 7 + band * 11) & 255
    })
    const image = library.createImageLibrary([]).fromRaw(pixels, { width, height, format: 'rgba8' })
    const target = { width: 65, height: 31, fit: 'fill' } as const
    const actual = await image.resize(target).extractChannel('alpha').toRaw()
    const mask = await image.extractChannel('alpha').resize(target).toRaw()
    return actual.data.length === 65 * 31 && actual.data.every((v, i) => v === mask.data[i])
  })
  expect(matches).toBe(true)
})

test('Lanczos resizing keeps a single color across a transparent edge', async ({ page }) => {
  await loadBundles(page, { library: 'src/browser.ts' })
  const pixels = await page.evaluate(async () => {
    const source = library
      .createImageLibrary([])
      .fromRaw(Uint8Array.of(231, 22, 77, 0, 100, 150, 200, 255), {
        width: 2,
        height: 1,
        format: 'rgba8',
      })
    const output = await source
      .resize({ width: 8, height: 1, fit: 'fill' })
      .flatten({ background: '#6496c8' })
      .toRaw()
    return Array.from(output.data)
  })
  expect(pixels).toEqual(Array.from({ length: 8 }, () => [100, 150, 200]).flat())
})
