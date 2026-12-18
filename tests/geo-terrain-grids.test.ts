import { describe, expect, it } from 'vitest'
import type { GeoRasterDataset } from '../src/geo/contracts.ts'
import { geoReaders } from '../src/geo/readers/all.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { terrainExamples } from './helpers/terrain-grids.ts'

function readerFor(id: string) {
  const reader = geoReaders.find((r) => r.descriptor.id === `purejsimage/geo/${id}`)
  if (!reader) throw Error('Missing terrain reader')
  return reader
}

const context = (name: string, source: ImageSource) => ({
  primary: { name, source, id: 'terrain' },
})

async function values(ds: GeoRasterDataset, x = 1, y = 0, width = 2, height = 2) {
  const view = ds.createView({
    levelId: ds.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands: [0],
  })
  const output: number[] = []
  for await (const tile of view.readPixelRegion({ region: { x, y, width, height } })) {
    output.push(...Array.from(tile.data, Number))
    tile.release()
  }
  return output
}

describe('terrain grids', () => {
  it.each(terrainExamples)(
    'opens $name with the correct row order and registration',
    async ({ id, name, bytes, expected, transform }) => {
      const reader = readerFor(id)
      const input = context(name, new MemorySource(bytes))
      expect((await reader.probe(input)).confidence).toBeGreaterThan(0)
      const doc = await reader.open(input)
      const ds = await doc.openDataset('grid')
      const { grid, bands, spatialReference } = ds.descriptor
      expect(grid.pixelToWorld).toEqual(transform)
      expect(grid.pixelRegistration).toBe(
        ['dted', 'leveller', 'terragen', 'gtx', 'byn', 'ntv2'].includes(id)
          ? 'pixel-is-point'
          : 'pixel-is-area',
      )
      expect(await values(ds)).toEqual(expected)
      if (id === 'dted' || id === 'jdem') {
        expect(spatialReference).toMatchObject({
          authority: 'EPSG',
          code: id === 'dted' ? 4322 : 4301,
        })
      } else if (['gtx', 'byn', 'ntv2'].includes(id)) {
        expect(spatialReference).toMatchObject({
          coordinateSystemType: 'geographic',
          state: 'incomplete',
          horizontalUnit: { name: 'degree' },
        })
        expect(spatialReference.code).toBeUndefined()
      } else expect(spatialReference.state).toBe('unknown')
      if (id === 'gtx') {
        expect(bands[0]?.noData).toEqual(-88.8888)
        expect(await values(ds, 0, 0, 1, 1)).toEqual([Math.fround(-88.8888)])
      }
      if (id === 'byn') expect(bands[0]).toMatchObject({ unit: 'm', scale: 0.01, noData: 32767 })
      if (id === 'ntv2') {
        expect(ds.descriptor.formatEvidence).toMatchObject({
          sourceSystem: 'FROM',
          targetSystem: 'TO',
          longitudeOffsetPositive: 'west',
        })
        expect(bands.map((b) => b.unit)).toEqual(['arcsec', 'arcsec', 'arcsec', 'arcsec'])
        const view = ds.createView({
          levelId: ds.descriptor.primaryLevelId,
          spatialDimensions: ['x', 'y'],
          nonSpatial: [],
          sourceBands: [3, 1],
        })
        const samples: number[] = []
        for await (const tile of view.readPixelRegion({
          region: { x: 1, y: 0, width: 2, height: 2 },
        })) {
          samples.push(...Array.from(tile.data, Number))
          tile.release()
        }
        expect(samples).toEqual([32, 12, 33, 13, 35, 15, 24, 4])
      }
      if (id === 'dted') expect(bands[0]).toMatchObject({ noData: -32767, unit: 'm' })
      if (id === 'isg') expect(bands[0]).toMatchObject({ noData: -9999, unit: 'm' })
      if (id === 'leveller') expect(bands[0]).toMatchObject({ scale: 4, offset: 0 })
      if (id === 'terragen')
        expect(bands[0]).toMatchObject({ scale: 1 / 128, offset: -6, unit: 'm' })
      if (name === 'v7.grd') expect(grid.noData).toEqual({ kind: 'scalar', value: 999 })
      if (name === 'packed.gxf') expect(await values(ds, 0, 0, 1, 1)).toEqual([Math.fround(-1e12)])
      await expect(doc.openDataset('other')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(reader.open({ ...input, signal: AbortSignal.abort() })).rejects.toMatchObject({
        name: 'AbortError',
      })
    },
  )

  it.each(
    terrainExamples.filter((e) =>
      ['binary.grd', 'v7.grd', 'height.ter', 'square.ter'].includes(e.name),
    ),
  )('reads only one requested value from the $name payload', async ({ id, name, bytes }) => {
    const reads: number[][] = []
    const doc = await readerFor(id).open(
      context(name, {
        size: bytes.length,
        async read(offset, length) {
          reads.push([offset, length])
          return bytes.subarray(offset, offset + length)
        },
      }),
    )
    const ds = await doc.openDataset('grid')
    const size = name === 'v7.grd' ? 8 : id === 'terragen' ? 2 : 4
    const start = bytes.length - size * (id === 'terragen' ? 9 : 6)
    expect(reads.every(([offset = 0, length = 0]) => offset + length <= start)).toBe(true)
    reads.length = 0
    expect(await values(ds, 1, 0, 1, 1)).toEqual([2])
    expect(reads).toEqual([[id === 'leveller' ? start + size : bytes.length - 2 * size, size]])
  })

  it.each(terrainExamples.filter((e) => ['gtx', 'byn', 'ntv2'].includes(e.id)))(
    'ranges only the requested node in $name',
    async ({ name, id, bytes }) => {
      const reads: number[][] = []
      const doc = await readerFor(id).open(
        context(name, {
          size: bytes.length,
          async read(offset, length) {
            reads.push([offset, length])
            return bytes.subarray(offset, offset + length)
          },
        }),
      )
      expect(reads).toEqual(
        id === 'ntv2'
          ? [
              [0, 352],
              [448, 8],
            ]
          : id === 'byn'
            ? [[0, 80]]
            : [[0, 40]],
      )
      reads.length = 0
      expect(await values(await doc.openDataset('grid'), 0, 1, 1, 1)).toEqual([4])
      expect(reads).toEqual(id === 'ntv2' ? [[384, 16]] : id === 'byn' ? [[86, 2]] : [[40, 4]])
    },
  )

  it.each(terrainExamples)('rejects a short $name', async ({ id, name, bytes }) => {
    const truncated = bytes.subarray(0, bytes.length - 6)
    await expect(
      readerFor(id).open(context(name, new MemorySource(truncated))),
    ).rejects.toHaveProperty('code')
  })

  it.each([
    ['offset.gtx', 16, 192, 'spacing'],
    ['nodes.byn', 76, 1, 'point'],
    ['nodes.byn', 48, 2, 'storage'],
    ['little.gsb', 40, 2, 'single'],
    ['little.gsb', 344, 9, 'count'],
    ['big.gsb', 448, 0, 'end record'],
    ['sparse.dt0', 3436, 1, 'checksum'],
    ['sparse.dt0', 3433, 121, 'profile index'],
    ['v7.grd', 83, 63, 'unrotated'],
    ['mesh.mem', 1019, 50, 'row number'],
    ['square.ter', 20, 30, 'dimensions'],
    ['height.ter', 5, 255, 'tag length'],
  ])('rejects corrupt %s at byte %i', async (name, offset, value, reason) => {
    const example = terrainExamples.find((e) => e.name === name)
    if (!example) throw Error('Missing grid')
    const bytes = example.bytes.slice()
    bytes[offset] = value
    await expect(
      readerFor(example.id).open(context(name, new MemorySource(bytes))),
    ).rejects.toThrow(reason)
  })

  it.each([
    ['surfer', 'DSAA\n99999 99999\n0 2\n0 1\n0 1\n0', 'cell limit'],
    ['grass-ascii', 'north: 2 south: 1 east: 2 west: 1 rows: 1 cols: 1\n0.25', 'grid type'],
    ['gxf', '#POINTS\n1\n#ROWS\n2\n#GTYPE\n1\n#GRID\n"(%', 'run exceeds'],
    ['gxf', '#POINTS\n2\n#ROWS\n2\n#GTYPE\n1\n#GRID\n"(%\n%', 'run exceeds'],
    ['gxf', '#POINTS\n1\n#ROWS\n1\n#GTYPE\n2\n#GRID\n%\n%', 'digit'],
    ['gxf', '#POINTS\n1\n#ROWS\n1\n#GTYPE\n2\n#GRID\n!%', 'control code'],
    ['gxf', '#POINTS\n1\n#ROWS\n2\n#SENSE\n-2\n#GRID\n1 2', 'scan order'],
    ['gxf', '#POINTS\n1\n#ROWS\n2\n#GRID\n1 2 3', 'Extra'],
    ['isg', 'begin_of_head\nnrows=1\nnrows=2\nend_of_head\n4', 'Duplicate'],
  ])('rejects invalid %s grids', async (id, text, reason) => {
    await expect(
      readerFor(id).open(context(id, new MemorySource(new TextEncoder().encode(text)))),
    ).rejects.toThrow(reason)
  })
  it('bounds text input before reading or allocating a plane', async () => {
    await expect(
      readerFor('isg').open(
        context('large.isg', {
          size: 16777217,
          async read() {
            throw Error('unexpected read')
          },
        }),
      ),
    ).rejects.toThrow('16 MiB')
  })
})
