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

declare const cloud: typeof import('../src/geo/readers/geozarr/index.ts')
declare const srcs: typeof import('../src/source.ts')
test('selects a CF climate window from a v2 group without loading sibling fields', async ({
  page,
}) => {
  await loadBundles(page, { cloud: 'src/geo/readers/geozarr/index.ts', srcs: 'src/source.ts' })
  const result = await page.evaluate(async () => {
    const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))
    const blobs = new Map<string, Uint8Array>([['.zgroup', json({ zarr_format: 2 })]])
    for (const [name, dims, shape, unit, data] of [
      ['longitude', ['longitude'], [2], 'degrees_east', [0, 0.25]],
      ['latitude', ['latitude'], [2], 'degrees_north', [90, 89.75]],
      ['air', ['latitude', 'longitude'], [2, 2], 'K', [237, 258, 282, 291]],
    ] as const) {
      blobs.set(
        name + '/.zarray',
        json({
          zarr_format: 2,
          chunks: shape,
          shape,
          order: 'C',
          dtype: '<f4',
          compressor: null,
          filters: null,
          fill_value: 'NaN',
        }),
      )
      blobs.set(name + '/.zattrs', json({ _ARRAY_DIMENSIONS: dims, units: unit }))
      blobs.set(
        name + (name === 'air' ? '/0.0' : '/0'),
        new Uint8Array(Float32Array.from(data).buffer),
      )
    }
    const doc = await cloud.openGeoZarrObjectStore(
      {
        async resolve(id) {
          const bytes = blobs.get(id)
          return bytes ? { id, source: new srcs.MemorySource(bytes) } : undefined
        },
      },
      { primaryName: '.zgroup', selection: { kind: 'cf-latlon', variables: ['air'] } },
    )
    try {
      const ds = await doc.openDataset('air')
      const view = ds.createView({
        levelId: '0',
        spatialDimensions: ['longitude', 'latitude'],
        sourceBands: [0],
        nonSpatial: [],
      })
      const result = []
      for await (const tile of view.readPixelRegion({
        region: { x: 1, y: 1, width: 1, height: 1 },
      })) {
        try {
          result.push(Number(tile.data[0]))
        } finally {
          tile.release()
        }
      }
      return [result, ds.descriptor.grid.pixelToWorld]
    } finally {
      await doc.close?.()
    }
  })
  expect(result).toEqual([[291], [0.25, 0, 0, 0, -0.25, 90]])
})
