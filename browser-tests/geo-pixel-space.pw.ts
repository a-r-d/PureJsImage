import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { createNetCdfClassicFixture } from '../tests/helpers/netcdf-classic-fixture.ts'
import { loadBundles } from './load-bundles.ts'

declare const sources: typeof import('../src/source.ts')
declare const nc4: typeof import('../src/geo/readers/netcdf4.ts')
declare const cf: typeof import('../src/geo/readers/netcdf.ts')
declare const hgt: typeof import('../src/geo/readers/srtm-hgt.ts')
declare const zarr: typeof import('../src/geo/readers/geozarr/index.ts')

test('preserves NetCDF-4 stored values and scale metadata across compressed chunks', async ({
  page,
}) => {
  const bytes = readFileSync('tests/fixtures/scientific-containers/rectilinear.nc')
  await loadBundles(page, { sources: 'src/source.ts', nc4: 'src/geo/readers/netcdf4.ts' })
  const result = await page.evaluate(async (input) => {
    const doc = await nc4.geoNetCdf4Reader.open({
      primary: {
        id: 'weather',
        name: 'weather.nc',
        source: new sources.BlobSource(new Blob([Uint8Array.from(input)])),
      },
    })
    try {
      const ds = await doc.openDataset('temp')
      const { grid, bands, primaryLevelId } = ds.descriptor
      const view = ds.createView({
        levelId: primaryLevelId,
        spatialDimensions: ['longitude', 'latitude'],
        nonSpatial: [{ kind: 'index', axisId: 'time', index: 1 }],
        sourceBands: [0],
      })
      const values: number[] = []
      for await (const t of view.readPixelRegion({ region: { x: 1, y: 1, width: 2, height: 2 } })) {
        try {
          for (let y = 0; y < t.height; y++)
            for (let x = 0; x < t.width; x++)
              values[(t.y + y - 1) * 2 + t.x + x - 1] = Number(t.data[y * t.rowStrideElements + x])
        } finally {
          t.release()
        }
      }
      return { values, band: bands[0], transform: grid.pixelToWorld }
    } finally {
      await doc.close?.()
    }
  }, Array.from(bytes))
  expect(result).toMatchObject({
    values: [4, 5, -9999, 8],
    band: { dataType: 'int16', scale: 0.25, offset: 240, noData: -9999 },
    transform: [2, 0, 10, 0, -1, 4],
  })
})

test('reads an X-first NetCDF plane in pixel space from a Blob', async ({ page }) => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: [
      { name: 'x', length: 3 },
      { name: 'y', length: 2 },
    ],
    variables: [
      { name: 'height', type: 'short', dimensions: ['x', 'y'], values: [1, 4, 2, 5, 3, -6] },
    ],
  })
  if (!bytes) throw Error('Missing fixture')
  await loadBundles(page, { sources: 'src/source.ts', cf: 'src/geo/readers/netcdf.ts' })
  const result = await page.evaluate(async (input) => {
    const doc = await cf.geoNetCdfReader.open({
      primary: { id: 'index', source: new sources.BlobSource(new Blob([Uint8Array.from(input)])) },
    })
    const ds = await doc.pixelSpace?.openDataset('height')
    if (!ds) throw Error('Missing index plane')
    const data: number[] = []
    for await (const block of ds.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 1,
      y: 0,
      width: 2,
      height: 2,
    }))
      data.push(...block.data)
    return {
      data,
      grids: doc.datasets.length,
      coords: ds.descriptor.axes.map((a) => a.coordinates.type),
    }
  }, Array.from(bytes))
  expect(result).toEqual({
    data: [0, 2, 0, 3, 0, 5, 255, 250],
    grids: 0,
    coords: ['index', 'index'],
  })
})

test('reads an irregular CF grid by record and pixel without creating an affine', async ({
  page,
}) => {
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    numRecords: 2,
    dimensions: [
      { name: 'time', length: 0, unlimited: true },
      { name: 'lat', length: 2 },
      { name: 'lon', length: 3 },
    ],
    variables: [
      {
        name: 'lat',
        dimensions: ['lat'],
        type: 'float',
        attributes: [{ name: 'units', type: 'char', values: 'degrees_north' }],
        values: [51, 50],
      },
      {
        name: 'lon',
        dimensions: ['lon'],
        type: 'float',
        attributes: [{ name: 'units', type: 'char', values: 'degrees_east' }],
        values: [-4, -3, 1],
      },
      {
        name: 'rain',
        dimensions: ['time', 'lat', 'lon'],
        type: 'short',
        values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      },
    ],
  })
  if (!bytes) throw new Error('Expected in-memory NetCDF')
  await loadBundles(page, { sources: 'src/source.ts', cf: 'src/geo/readers/netcdf.ts' })
  const result = await page.evaluate(
    async (input) => {
      const doc = await cf.geoNetCdfReader.open({
        primary: {
          id: 'cf',
          name: 'rain.nc',
          source: new sources.MemorySource(Uint8Array.from(input)),
        },
      })
      try {
        if (!doc.pixelSpace) throw new Error('Missing pixel arrays')
        const d = await doc.pixelSpace.openDataset('rain')
        const data: number[] = []
        for await (const block of d.readPlane({
          displayAxes: ['lon', 'lat'],
          fixedIndices: [{ axisId: 'time', index: 1 }],
          x: 1,
          y: 0,
          width: 2,
          height: 2,
        }))
          data.push(...block.data)
        return {
          grids: doc.datasets.length,
          longitudes: d.descriptor.axes.find((a) => a.id === 'lon')?.coordinates,
          data,
        }
      } finally {
        await doc.close?.()
      }
    },
    [...bytes],
  )
  expect(result).toEqual({
    grids: 0,
    longitudes: { type: 'lookup', values: [-4, -3, 1] },
    data: [0, 8, 0, 9, 0, 11, 0, 12],
  })
})

test('distinguishes explicit bad geo inputs from unrelated files', async ({ page }) => {
  await loadBundles(page, {
    sources: 'src/source.ts',
    hgt: 'src/geo/readers/srtm-hgt.ts',
    zarr: 'src/geo/readers/geozarr/index.ts',
  })
  expect(
    await page.evaluate(async () => {
      const values: (number | string)[] = []
      for (const [reader, name, bytes] of [
        [hgt.srtmHgtReader, 'N00E000.hgt', new Uint8Array(1000)],
        [zarr.geoZarrReader, 'zarr.json', new TextEncoder().encode('["zarr_format":3}')],
      ] as const) {
        const primary = { id: 'input', name, source: new sources.MemorySource(bytes) }
        values.push((await reader.probe({ primary })).confidence)
        try {
          await reader.probe({ primary, readerId: reader.descriptor.id })
        } catch (e) {
          if (!(e instanceof Error) || !('code' in e) || typeof e.code !== 'string') throw e
          values.push(e.code)
        }
      }
      return values
    }),
  ).toEqual([0, 'INVALID_INPUT', 0, 'INVALID_INPUT'])
})
