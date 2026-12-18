import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { controlRpc, rpcInput } from '../tests/helpers/rpc-geotiff.ts'
import { loadBundles } from './load-bundles.ts'

declare const oracle: typeof import('../tests/helpers/rpc-geotiff.ts')
declare const geo: typeof import('../src/geo/readers/geotiff.ts')
declare const sources: typeof import('../src/source.ts')

test('reads RPC-only strips as pixels in both byte orders', async ({ page }) => {
  await page.goto('/')
  await loadBundles(page, {
    oracle: 'tests/helpers/rpc-geotiff.ts',
    geo: 'src/geo/readers/geotiff.ts',
    sources: 'src/source.ts',
  })
  for (const little of [true, false]) {
    expect(
      await page.evaluate(async (little) => {
        const source = new sources.BlobSource(new Blob([oracle.rpcTiff(little)]))
        const doc = await geo.geoTiffReader.open({ primary: { id: 'rpc', source } })
        try {
          const ds = await doc.pixelSpace?.openDataset('series-0')
          if (!ds || ds.descriptor.spatialReference) throw Error('Expected pixel space')
          const [p] = (await doc.inspectStructure()).geospatialMetadata
          return {
            maps: doc.datasets.length,
            rpc: p?.rpcTag,
            crop: [...(await oracle.readRpcWindow(ds, 253, 511, 3, 2))],
          }
        } finally {
          await doc.close?.()
        }
      }, little),
    ).toEqual({ maps: 0, rpc: controlRpc, crop: [29, 30, 31, 32, 33, 34] })
  }
})

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  test('checks all original doubles and pixels of the pinned GDAL RPC TIFF', async ({ page }) => {
    await page.goto('/')
    await loadBundles(page, { oracle: 'tests/helpers/rpc-geotiff.ts' })
    const bytes = readFileSync(
      resolve(corpus, '.cache/blobs/sha256', rpcInput.slice(0, 2), rpcInput),
    )
    expect(bytes.length).toBe(1294)
    await page.evaluate(
      async (data) => oracle.checkRpcFile(new Blob([Uint8Array.from(data)])),
      Array.from(bytes),
    )
  })
