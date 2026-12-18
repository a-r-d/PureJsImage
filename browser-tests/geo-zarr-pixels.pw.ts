import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const oracle: typeof import('../tests/helpers/geozarr-pixels.ts')

test('keeps both Zarr map attributes unverified and reads the signed edge samples from Blobs', async ({
  page,
}) => {
  await page.goto('/')
  await loadBundles(page, { oracle: 'tests/helpers/geozarr-pixels.ts' })
  expect(await page.evaluate(() => oracle.checkZarrPixels())).toEqual({
    values: [7, 1, -1, 32767, -32768, 42],
    marker: 0,
    valid: [true, true, true, true, true, true],
    column: [-1, 42],
    edge: [-32768, 42],
    raw: { crs: 'EPSG:4326', transform: [10, 0.5, 0, 20, 0, -0.5] },
  })
})
