import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { legacyHash } from '../tests/helpers/netcdf4-legacy.ts'
import { loadBundles } from './load-bundles.ts'

declare const oracle: typeof import('../tests/helpers/netcdf4-legacy.ts')
declare const sources: typeof import('../src/source.ts')
declare const nc: typeof import('../src/geo/readers/netcdf4.ts')

test('reads both legacy records and the native missing code from a Blob', async ({ page }) => {
  await page.goto('/')
  await loadBundles(page, {
    oracle: 'tests/helpers/netcdf4-legacy.ts',
    nc: 'src/geo/readers/netcdf4.ts',
    sources: 'src/source.ts',
  })
  const data = readFileSync('tests/fixtures/scientific-containers/legacy.nc')
  const result = await page.evaluate(async (input) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(input)]))
    const doc = await nc.geoNetCdf4Reader.open({
      primary: { id: 'legacy', name: 'legacy.nc', source },
    })
    try {
      const ds = await doc.pixelSpace?.openDataset('counts')
      if (!ds || doc.datasets.length) throw Error('Expected pixel space only')
      const { values } = await oracle.legacyPlane(ds, {
        displayAxes: ['column', 'record'],
        fixedIndices: [],
        x: 1,
        y: 0,
        width: 2,
        height: 2,
      })
      return { values, marker: ds.descriptor.noDataValue }
    } finally {
      await doc.close?.()
    }
  }, Array.from(data))
  expect(result).toEqual({ values: [101, -32767, 0, 32767], marker: -32767 })
})

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  test('compares legacy record arrays with netCDF4 and h5py', async ({ page }) => {
    await page.goto('/')
    await loadBundles(page, { oracle: 'tests/helpers/netcdf4-legacy.ts' })
    const data = readFileSync(
      resolve(corpus, '.cache/blobs/sha256', legacyHash.slice(0, 2), legacyHash),
    )
    await page.evaluate(
      (input) => oracle.checkLegacyRecords(new Blob([Uint8Array.from(input)])),
      Array.from(data),
    )
  })
