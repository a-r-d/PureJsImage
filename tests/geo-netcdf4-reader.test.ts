import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { geoNetCdf4Reader as reader } from '../src/geo/readers/netcdf4.ts'
import { MemorySource } from '../src/source.ts'

const context = (name = 'rectilinear.nc') => ({
  primary: {
    id: 'weather',
    name,
    source: new MemorySource(readFileSync(`tests/fixtures/scientific-containers/${name}`)),
  },
})

describe('NetCDF-4 CF grids', () => {
  it('associates equal-length dimension scales by ID and reads native values across chunk edges', async () => {
    const input = context()
    expect((await reader.probe(input)).confidence).toBeGreaterThan(0)
    const doc = await reader.open(input)
    try {
      expect(doc.datasets.map((d) => d.id)).toEqual(['height', 'temp'])
      const ds = await doc.openDataset('temp')
      const { grid, bands, axes, primaryLevelId, spatialReference } = ds.descriptor
      expect(grid).toMatchObject({
        width: 3,
        height: 3,
        pixelRegistration: 'pixel-is-point',
        pixelToWorld: [2, 0, 10, 0, -1, 4],
        noData: { kind: 'scalar', value: -9999 },
      })
      expect(spatialReference).toMatchObject({
        coordinateSystemType: 'geographic',
        state: 'incomplete',
        horizontalUnit: { name: 'degree' },
      })
      expect(spatialReference.code).toBeUndefined()
      expect(axes).toMatchObject([
        {
          id: 'time',
          kind: 'time',
          length: 2,
          unit: 'days since 2000-01-01',
          coordinates: { kind: 'linear', origin: 0, step: 7 },
        },
      ])
      expect(bands).toMatchObject([
        { unit: 'K', dataType: 'int16', scale: 0.25, offset: 240, noData: -9999 },
      ])
      const view = ds.createView({
        levelId: primaryLevelId,
        spatialDimensions: ['longitude', 'latitude'],
        nonSpatial: [{ kind: 'index', axisId: 'time', index: 1 }],
        sourceBands: [0],
      })
      const values: number[] = []
      for await (const tile of view.readPixelRegion({
        region: { x: 1, y: 1, width: 2, height: 2 },
      })) {
        try {
          expect(tile.data).toBeInstanceOf(Int16Array)
          for (let y = 0; y < tile.height; y++)
            for (let x = 0; x < tile.width; x++) {
              values[(tile.y + y - 1) * 2 + tile.x + x - 1] = Number(
                tile.data[y * tile.rowStrideElements + x],
              )
            }
        } finally {
          tile.release()
        }
      }
      expect(values).toEqual([4, 5, -9999, 8])
      await expect(doc.openDataset('/missing')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(doc.openDataset('temp', { signal: AbortSignal.abort() })).rejects.toMatchObject({
        name: 'AbortError',
      })
    } finally {
      await doc.close?.()
    }
  })
  it('uses the projected grid’s own X and Y scales, preserving positive Y and CRS evidence', async () => {
    const doc = await reader.open(context())
    try {
      const ds = await doc.openDataset('height')
      const { grid, spatialReference, primaryLevelId, formatEvidence } = ds.descriptor
      expect(grid.pixelToWorld).toEqual([60, 0, 440750, 0, 60, 3750150])
      expect(spatialReference).toMatchObject({
        authority: 'EPSG',
        code: '26711',
        coordinateSystemType: 'projected',
        horizontalUnit: { name: 'm' },
      })
      expect(formatEvidence).toMatchObject({
        gridMapping: 'utm',
        gridMappingName: 'transverse_mercator',
        xUnit: 'm',
        yUnit: 'm',
      })
      const view = ds.createView({
        levelId: primaryLevelId,
        spatialDimensions: ['x', 'y'],
        nonSpatial: [],
        sourceBands: [0],
      })
      const result: number[] = []
      for await (const t of view.readPixelRegion({ region: { x: 1, y: 0, width: 2, height: 2 } })) {
        try {
          expect(t.data).toBeInstanceOf(Uint8Array)
          for (let y = 0; y < t.height; y++)
            for (let x = 0; x < t.width; x++)
              result[(t.y + y) * 2 + t.x + x - 1] = Number(t.data[y * t.rowStrideElements + x])
        } finally {
          t.release()
        }
      }
      expect(result).toEqual([2, 3, 5, 6])
    } finally {
      await doc.close?.()
    }
  })

  it.each(['packed.nc', 'coordinates.nc'])(
    'does not fit an affine to irregular or absent dimension scales in %s',
    async (name) => {
      await expect(reader.open(context(name))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    },
  )
  it('requires a NetCDF hint and respects cancellation', async () => {
    const input = context()
    expect(
      (await reader.probe({ primary: { ...input.primary, name: 'image.h5' } })).confidence,
    ).toBe(0)
    await expect(reader.open({ ...input, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
