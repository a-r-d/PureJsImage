import { describe, expect, it } from 'vitest'
import { irisReader } from '../src/geo/readers/iris.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { irisFixture } from './helpers/iris.ts'
import { checkIris, irisReferences } from './helpers/iris-oracle.ts'

function input(data = irisFixture()) {
  return { primary: { id: 'radar', name: 'radar.dat', source: new MemorySource(data) } }
}

describe('Vaisala IRIS reflectivity', () => {
  it('checks the complete byte range, geographic evidence and exact row reads against the independent control', async () => {
    await checkIris(new Blob([irisFixture()]), irisReferences[1])
  })
  it('distinguishes clipped echoes from missing and unscanned product codes', async () => {
    const doc = await irisReader.open(input())
    try {
      const ds = await doc.openDataset('grid')
      const { primaryLevelId, grid, formatEvidence, spatialReference } = ds.descriptor
      expect(grid.warnings).toContainEqual(
        expect.objectContaining({ code: 'unknown-pixel-registration' }),
      )
      expect(spatialReference.horizontalUnit?.symbol).toBe('m')
      expect(formatEvidence).toMatchObject({
        missingCode: 0,
        unscannedCode: 255,
        saturationCode: 254,
        storageOrder: 'south-first',
      })
      const view = ds.createView({
        levelId: primaryLevelId,
        spatialDimensions: ['x', 'y'],
        sourceBands: [0],
        nonSpatial: [],
      })
      const codes = async (x: number, y: number, width: number) => {
        const result: number[] = []
        for await (const tile of view.readPixelRegion({ region: { x, y, width, height: 1 } })) {
          try {
            for (let i = 0; i < tile.width; i++) result.push(Number(tile.data[i]))
          } finally {
            tile.release()
          }
        }
        return result
      }
      expect(await codes(0, 18, 2)).toEqual([-9999, -31.5])
      expect(await codes(13, 15, 1)).toEqual([0])
      expect(await codes(15, 4, 2)).toEqual([94.5, 95])
      expect(await codes(0, 3, 3)).toEqual([-9999, -9999, -31.5])
      await expect(doc.openDataset('missing')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(codes(16, 1, 2)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    } finally {
      await doc.close?.()
    }
  })
  // Spherical Mercator controls measured with GDAL, including a wrapped
  // western longitude and zero for the implicit 6,371 km radius.
  it.each([
    {
      latitude: 18,
      longitude: -78,
      radius: 0,
      transform: [
        683.4504455793649, 0, -8679013.595412686, 0, -757.0667029274628, 2042536.4139507632,
      ],
    },
    {
      latitude: 0,
      longitude: 0,
      radius: 637100000,
      transform: [650, 0, -5525, 0, -720.000001532608, 6912.000014713037],
    },
    {
      latitude: 68,
      longitude: 135,
      radius: 637100000,
      transform: [
        1735.1536177303642, 0, 14996566.294759817, 0, -1922.2852182500064, 10453761.280346232,
      ],
    },
  ])(
    'checks center and scale at $latitude, $longitude',
    async ({ latitude, longitude, radius, transform }) => {
      const doc = await irisReader.open(input(irisFixture(latitude, longitude, radius)))
      try {
        const ds = await doc.openDataset('grid')
        for (const [i, n] of transform.entries())
          expect(ds.descriptor.grid.pixelToWorld[i]).toBeCloseTo(n, 6)
      } finally {
        await doc.close?.()
      }
    },
  )
  it('avoids probing unrelated DAT files and rejects a short header', async () => {
    expect((await irisReader.probe(input(new Uint8Array(1024)))).confidence).toBe(0)
    await expect(irisReader.open(input(irisFixture().subarray(0, 639)))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })
  it.each([
    [0, 0x1b00],
    [2, 9],
    [12, 27],
    [14, 5],
    [16, 319],
    [24, 2],
    [120, 2],
    [142, 9],
    [156, 7],
    [158, 0],
    [544, 1],
    [548, 1],
    [552, 637813700],
    [556, 100],
    [572, 1],
    [576, 1],
    [618, 1],
    [632, 900],
    [440, -12345],
    [444, 2147483647],
  ])('rejects unsupported product or map field at byte %i', async (index, value) => {
    const data = irisFixture()
    new DataView(data.buffer).setInt32(index, value, true)
    await expect(irisReader.open(input(data))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it.each([
    [4, 800],
    [100, 0],
    [104, -1],
    [112, 0],
    [116, 20],
    [124, -1],
    [128, 19200],
  ])('validates dimensions, spacing and length at byte %i', async (index, value) => {
    const data = irisFixture()
    new DataView(data.buffer).setInt32(index, value, true)
    await expect(irisReader.open(input(data))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('bounds plane sizes before reading data and honors cancellation', async () => {
    const h = irisFixture().slice(0, 640)
    const v = new DataView(h.buffer)
    const size = 640 + 4096 * 4097
    v.setInt32(4, size, true)
    v.setInt32(112, 4096, true)
    v.setInt32(116, 4097, true)
    const source: ImageSource = {
      size,
      async read(offset, length) {
        if (offset !== 0 || length !== 640) throw Error('Unexpected payload read')
        return h
      },
    }
    const context = { primary: { id: 'radar', name: 'radar.dat', source } }
    await expect(
      irisReader.open({ ...context, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    const doc = await irisReader.open(context)
    try {
      const ds = await doc.openDataset('grid')
      const view = ds.createView({
        levelId: ds.descriptor.primaryLevelId,
        sourceBands: [0],
        nonSpatial: [],
        spatialDimensions: ['x', 'y'],
      })
      const full = view.readPixelRegion({ region: { x: 0, y: 0, width: 4096, height: 4097 } })
      await expect(full[Symbol.asyncIterator]().next()).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
      const cancelled = view.readPixelRegion({
        region: { x: 1, y: 1, width: 2, height: 2 },
        signal: AbortSignal.abort(),
      })
      await expect(cancelled[Symbol.asyncIterator]().next()).rejects.toMatchObject({
        name: 'AbortError',
      })
    } finally {
      await doc.close?.()
    }
  })
})
