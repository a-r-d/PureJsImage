import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { complexTiff } from '../tests/helpers/complex-geotiff.ts'
import { complexControls, complexFiles } from '../tests/helpers/complex-geotiff-oracle.ts'
import { loadBundles } from './load-bundles.ts'

declare const oracle: typeof import('../tests/helpers/complex-geotiff-oracle.ts')
declare const sources: typeof import('../src/source.ts')

test('reads real and imaginary components in both byte orders from Blobs', async ({ page }) => {
  await page.goto('/')
  await loadBundles(page, {
    oracle: 'tests/helpers/complex-geotiff-oracle.ts',
    sources: 'src/source.ts',
  })
  for (const ref of complexControls)
    for (const little of [true, false]) {
      const data = Array.from(complexTiff(ref.type, little, 1))
      await page.evaluate(
        async ({ ref, little, data }) => {
          const source = new sources.BlobSource(new Blob([Uint8Array.from(data)]))
          await oracle.checkComplexGrid(source, ref, little)
        },
        { ref, little, data },
      )
    }
})

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  test('checks the pinned GDAL complex GeoTIFFs', async ({ page }) => {
    await page.goto('/')
    await loadBundles(page, { oracle: 'tests/helpers/complex-geotiff-oracle.ts' })
    for (const ref of complexFiles) {
      const bytes = readFileSync(
        resolve(corpus, '.cache/blobs/sha256', ref.input.slice(0, 2), ref.input),
      )
      expect(bytes.length).toBe(ref.type === 'int16' ? 1936 : 3536)
      await page.evaluate(
        async ({ ref, data }) => {
          await oracle.checkComplexFile(ref, new Blob([Uint8Array.from(data)]))
        },
        { ref, data: Array.from(bytes) },
      )
    }
  })
