import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const maps: typeof import('../tests/helpers/geo-compression.ts')
declare const sources: typeof import('../src/source.ts')
test('reads compressed GeoTIFF across tile and strip boundaries', async ({ page }) => {
  await page.goto('/')
  await loadBundles(page, { maps: 'tests/helpers/geo-compression.ts', sources: 'src/source.ts' })
  for (const id of await page.evaluate(() => maps.compressedMaps)) {
    const bytes = Array.from(readFileSync(`tests/fixtures/geo-compression/${id}.tif`))
    expect(
      await page.evaluate(
        ({ bytes, id }) =>
          maps.checkCompressedMap(
            new sources.BlobSource(new Blob([Uint8Array.from(bytes)])),
            id.endsWith('-8'),
          ),
        { bytes, id },
      ),
    ).toBe(35)
  }
})
