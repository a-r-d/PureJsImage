import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { geoNetCdf4Reader as reader } from '../src/geo/readers/netcdf4.ts'
import { hdf5MetadataChecksum } from '../src/scientific/formats/hdf5.ts'
import { MemorySource } from '../src/source.ts'
import { readSubgroupWindow } from './helpers/netcdf4-subgroups.ts'

const context = (name = 'rectilinear.nc') => ({
  primary: {
    id: 'weather',
    name,
    source: new MemorySource(readFileSync(`tests/fixtures/scientific-containers/${name}`)),
  },
})

describe('NetCDF-4 CF grids', () => {
  it('links equal-sized subgroup axes in storage order and retains a missing cell in a transposed crop', async () => {
    const doc = await reader.open(context('nested.nc'))
    try {
      const ds = await doc.openDataset('/measure/temp')
      const { grid, bands, spatialReference, formatEvidence } = ds.descriptor
      expect(grid).toMatchObject({
        width: 4,
        height: 4,
        spatialDimensions: {
          x: { id: 'lon', dimensionIndex: 0 },
          y: { id: 'lat', dimensionIndex: 1 },
        },
        pixelToWorld: [2, 0, 10, 0, -10 / 3, 20],
        pixelRegistration: 'pixel-is-point',
        worldBounds: { minX: 10, minY: 10, maxX: 16, maxY: 20 },
        noData: { kind: 'scalar', value: -9999 },
      })
      expect(formatEvidence).toMatchObject({
        dimensions: [
          { scale: '/lon', coordinate: '/measure/lon' },
          { scale: '/lat', coordinate: '/measure/lat' },
        ],
        gridMappingPath: '/measure/crs',
      })
      expect(spatialReference.code).toBeUndefined()
      expect(bands[0]).toMatchObject({ dataType: 'int16', unit: 'K', noData: -9999 })
      expect([...(await readSubgroupWindow(ds, { x: 1, y: 1, width: 3, height: 2 }))]).toEqual([
        105, -9999, 113, 106, 110, 114,
      ])
      await expect(doc.openDataset('temp')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    } finally {
      await doc.close?.()
    }
  })

  it.each([
    'unlinked',
    'duplicate',
    'wrong-scale',
    'irregular',
    'multiple',
    'region-reference',
    'bad-index',
  ])('does not infer axes from equal sizes or names for %s subgroup metadata', async (fault) => {
    const bytes = readFileSync('tests/fixtures/scientific-containers/nested.nc')
    // Heap records 1 and 2 identify the vector dimensions. Records 4
    // and 5 identify the two dimensions of the temperature variable.
    if (fault === 'unlinked') bytes.writeBigUInt64LE(0n, 0x850)
    if (fault === 'duplicate') bytes.copy(bytes, 0x850, 0x868, 0x870)
    if (fault === 'wrong-scale') bytes.copy(bytes, 0x820, 0x838, 0x840)
    // Move just one coordinate one float32 ULP.
    if (fault === 'irregular') bytes.writeUInt32LE(bytes.readUInt32LE(6148) + 1, 6148)
    // Mutate only the temperature attribute, retaining a valid object header.
    const type = 8898 + 15
    const descriptor = type + 16 + 20
    if (fault === 'multiple') bytes.writeUInt32LE(2, descriptor)
    if (fault === 'bad-index') bytes.writeUInt32LE(99, descriptor + 12)
    if (fault === 'region-reference') bytes[type + 9] = 1
    bytes.writeUInt32LE(hdf5MetadataChecksum(bytes.subarray(8606, 9056)), 9056)
    const input = { primary: { id: 'bad', name: 'bad.nc', source: new MemorySource(bytes) } }
    await expect(reader.open(input)).rejects.toMatchObject({
      code: fault === 'bad-index' ? 'INVALID_INPUT' : 'UNSUPPORTED_OPERATION',
    })
  })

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
