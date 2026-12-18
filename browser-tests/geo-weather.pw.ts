import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const sources: typeof import('../src/source.ts')
declare const nc: typeof import('../src/geo/readers/netcdf.ts')
declare const hdf: typeof import('../src/geo/readers/netcdf4.ts')

test('reads a CDF-5 record and NetCDF-4 linked root scales from Blobs', async ({ page }) => {
  await loadBundles(page, {
    sources: 'src/source.ts',
    nc: 'src/geo/readers/netcdf.ts',
    hdf: 'src/geo/readers/netcdf4.ts',
  })
  const result = await page.evaluate(
    async (inputs) => {
      const values: number[] = []
      for (const [index, input] of inputs.entries()) {
        const source = new sources.BlobSource(new Blob([Uint8Array.from(input)]))
        const reader = index === 0 ? nc.geoNetCdfReader : hdf.geoNetCdf4Reader
        const doc = await reader.open({ primary: { id: 'data', source } })
        try {
          const ds = await doc.openDataset(index === 0 ? 'code' : 'sst')
          const view = ds.createView({
            levelId: ds.descriptor.primaryLevelId,
            spatialDimensions: ['lon', 'lat'],
            nonSpatial: [{ kind: 'index', axisId: 'time', index: 1 }],
            sourceBands: [0],
          })
          for await (const tile of view.readPixelRegion({
            region: { x: 1, y: index + 1, width: 2, height: 1 },
          })) {
            try {
              values.push(...Array.from(tile.data, Number))
            } finally {
              tile.release()
            }
          }
        } finally {
          await doc.close?.()
        }
      }
      return values
    },
    ['cdf5-records.nc', 'scientific-containers/root-scales.nc'].map((file) =>
      Array.from(readFileSync('tests/fixtures/' + file)),
    ),
  )
  expect(result).toEqual([4294967295, 4000000011, -999, 17])
})
