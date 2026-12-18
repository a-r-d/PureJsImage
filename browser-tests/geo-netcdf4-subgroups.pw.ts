import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { subgroupFiles } from '../tests/helpers/netcdf4-subgroups.ts'
import { loadBundles } from './load-bundles.ts'

declare const oracle: typeof import('../tests/helpers/netcdf4-subgroups.ts')
declare const sources: typeof import('../src/source.ts')
declare const nc: typeof import('../src/geo/readers/netcdf4.ts')

test('reads a NetCDF-4 subgroup with equal dimensions and a fill value from a Blob', async ({
  page,
}) => {
  await page.goto('/')
  await loadBundles(page, {
    oracle: 'tests/helpers/netcdf4-subgroups.ts',
    nc: 'src/geo/readers/netcdf4.ts',
    sources: 'src/source.ts',
  })
  const data = readFileSync('tests/fixtures/scientific-containers/nested.nc')
  const values = await page.evaluate(async (input) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(input)]))
    const doc = await nc.geoNetCdf4Reader.open({
      primary: { id: 'nested', name: 'nested.nc', source },
    })
    try {
      const ds = await doc.openDataset('/measure/temp')
      return Array.from(await oracle.readSubgroupWindow(ds, { x: 1, y: 1, width: 3, height: 2 }))
    } finally {
      await doc.close?.()
    }
  }, Array.from(data))
  expect(values).toEqual([105, -9999, 113, 106, 110, 114])
})

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  test('checks native NetCDF-4 subgroup samples and coordinates against netCDF4 and h5py', async ({
    page,
  }) => {
    await page.goto('/')
    await loadBundles(page, { oracle: 'tests/helpers/netcdf4-subgroups.ts' })
    for (const ref of subgroupFiles) {
      const bytes = readFileSync(
        resolve(corpus, '.cache/blobs/sha256', ref.input.slice(0, 2), ref.input),
      )
      await page.evaluate(
        async ({ ref, data }) => {
          await oracle.checkSubgroupFile(ref, new Blob([Uint8Array.from(data)]))
        },
        { ref, data: Array.from(bytes) },
      )
    }
  })
