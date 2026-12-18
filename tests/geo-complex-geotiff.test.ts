import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { openTiffDocument } from '../src/codecs/tiff.ts'
import { geoTiffReader } from '../src/geo/readers/geotiff.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { MemorySource } from '../src/source.ts'
import { complexTiff } from './helpers/complex-geotiff.ts'
import { checkComplexGrid, complexControls } from './helpers/complex-geotiff-oracle.ts'

// Rasterio 1.5.2 / GDAL 3.12.2 files, including both signs of zero.
const files = [
  {
    type: 'int16',
    little: true,
    rows: 3,
    digest: '5519ef7253f9e851dd4bd4ba60fea39f6cbe46be84091dc8a8ced1a8b5061189',
  },
  {
    type: 'int16',
    little: false,
    rows: 3,
    digest: '122b1a9676c6d9298ade2cac7d0e71f940ec4ffef47ce9b9f5bde9b8e0d2ef03',
  },
  {
    type: 'float32',
    little: true,
    rows: 3,
    digest: '9e687d20763dc4273dda68554e43f7210640ce4ede38f6f007cb330b8fa64ea8',
  },
  {
    type: 'float32',
    little: false,
    rows: 3,
    digest: '20fbf10599ee7cfd4433ca0dfd5b9e02da92b79229825da76605deb6268fc951',
  },
  {
    type: 'int16',
    little: true,
    rows: 1,
    digest: '0ab5992d32b0d415c614f5406b2cbb436750c871f9a947104c9e77e7492aab9b',
  },
  {
    type: 'int16',
    little: false,
    rows: 1,
    digest: '2918e09881a1aa600c5b6979b82b97767f48b4466696824d697799820405c1bf',
  },
  {
    type: 'float32',
    little: true,
    rows: 1,
    digest: '4da040d8eac0771dab9e8ab2d3516d00654accdd47d89d684d7bd72a245202d0',
  },
  {
    type: 'float32',
    little: false,
    rows: 1,
    digest: 'e9c784c9bb75b78e7c2edaf82cd9c42088d1a63eb4fc41c834c3c96ad73e1452',
  },
] as const

describe('native complex TIFF', () => {
  for (const { type, little, rows, digest } of files) {
    it(`checks GDAL ${type} littleEndian=${little} rowsPerStrip=${rows}`, async () => {
      const data = complexTiff(type, little, rows)
      expect(createHash('sha256').update(data).digest('hex')).toBe(digest)
      const source = new MemorySource(data)
      const ref = complexControls.find((r) => r.type === type)
      if (!ref) throw Error('Missing independent reference')
      await checkComplexGrid(source, ref, little)
      const directory = (await openTiffDocument(source)).directories[0]
      if (!directory) throw Error('Missing IFD')
      const integer = type === 'int16'
      expect(directory).toMatchObject({
        samplesPerPixel: 1,
        bitsPerSample: [integer ? 32 : 64],
        sampleFormats: [integer ? 5 : 6],
      })
      expect((await directory.createRasterDecoder()).format).toEqual({
        sampleType: type,
        channels: 2,
        planar: false,
      })
      await expect(directory.createImageDecoder()).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
      const doc = await tiffReader.open({ primary: { id: 'pairs', source } })
      try {
        const ds = await doc.openDataset('series-0')
        expect(ds.descriptor.components.map(({ id }) => id)).toEqual(['real', 'imaginary'])
        const result: number[] = []
        for await (const t of ds.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          x: 1,
          y: 1,
          width: 2,
          height: 1,
        })) {
          const v = new DataView(t.data.buffer, t.data.byteOffset, t.data.byteLength)
          for (let j = 0; j < 4; j++) result.push(integer ? v.getInt16(2 * j) : v.getFloat32(4 * j))
        }
        expect(result).toEqual(integer ? [10, 0, 14, 47] : [2.5, -0, 3.5, 5.875])
      } finally {
        await doc.close?.()
      }
    })
  }

  it('loads only the intersecting strip beyond the TIFF metadata prefetch', async () => {
    const data = complexTiff('int16', true, 1)
    const header = data.slice(0, 376)
    const view = new DataView(header.buffer)
    const gap = 8 * 1024 * 1024
    for (let j = 0; j < 3; j++) view.setUint32(200 + 4 * j, (j + 1) * gap, true)
    const reads: number[][] = []
    const source = {
      size: 3 * gap + 20,
      async read(offset: number, length: number) {
        reads.push([offset, length])
        if (offset === 0 && length === 4096) {
          const start = new Uint8Array(length)
          start.set(header)
          return start
        }
        if (offset === 2 * gap && length === 20) return data.subarray(396, 416)
        throw Error('Unexpected strip read')
      },
    }
    const doc = await geoTiffReader.open({ primary: { id: 'strips', source } })
    try {
      const ds = await doc.openDataset('series-0')
      const band = ds.createView({
        spatialDimensions: ['x', 'y'],
        sourceBands: [1],
        nonSpatial: [],
        levelId: ds.descriptor.primaryLevelId,
      })
      const values: number[] = []
      for await (const t of band.readPixelRegion({ region: { x: 1, y: 1, width: 2, height: 1 } })) {
        try {
          values.push(...Array.from(t.data, Number))
        } finally {
          t.release()
        }
      }
      expect(values).toEqual([0, 47])
      expect(reads).toEqual([
        [0, 4096],
        [gap * 2, 20],
      ])
    } finally {
      await doc.close?.()
    }
  })

  it('rejects unverified component sizes, storage layouts and mask metadata', async () => {
    const wide = complexTiff('float32', true)
    new DataView(wide.buffer).setUint16(42, 128, true)
    await expect(
      geoTiffReader.open({ primary: { id: 'wide', source: new MemorySource(wide) } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    for (const [tag, value] of [
      [258, 16],
      [258, 64],
      [259, 5],
      [262, 0],
      [277, 2],
      [284, 2],
      [339, 6],
    ] as const) {
      const data = complexTiff('int16', true)
      const v = new DataView(data.buffer)
      for (let i = 10; i < 190; i += 12)
        if (v.getUint16(i, true) === tag) v.setUint16(i + 8, value, true)
      await expect(
        geoTiffReader.open({ primary: { id: 'bad', source: new MemorySource(data) } }),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
    for (const [tag, value] of [
      [254, 4],
      [266, 2],
      [274, 6],
      [317, 2],
      [338, 0],
      [42112, 1],
      [42113, 1],
    ] as const) {
      const data = complexTiff('float32', true)
      const v = new DataView(data.buffer)
      // Replace optional PlanarConfiguration with an unsupported attribute.
      v.setUint16(118, tag, true)
      v.setUint16(126, value, true)
      await expect(
        geoTiffReader.open({ primary: { id: 'bad', source: new MemorySource(data) } }),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })
})
