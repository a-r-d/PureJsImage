import { describe, expect, it } from 'vitest'
import { pcrasterReader } from '../src/geo/readers/pcraster.ts'
import { scalarNoData, usableScalar } from '../src/scientific/scalar-no-data.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { directions, pcrasterBytes } from './helpers/pcraster.ts'

function context(bytes: Uint8Array) {
  return { primary: { id: 'ldd', source: new MemorySource(bytes) } }
}
async function open(source: ImageSource) {
  const doc = await pcrasterReader.open({ primary: { id: 'map', source } })
  const ds = await doc.openDataset('grid')
  const view = ds.createView({
    spatialDimensions: ['x', 'y'],
    sourceBands: [0],
    nonSpatial: [],
    levelId: ds.descriptor.primaryLevelId,
  })
  async function crop(x: number, y: number, width: number, height: number, signal?: AbortSignal) {
    const values: number[] = []
    for await (const tile of view.readPixelRegion({
      region: { x, y, width, height },
      ...(signal ? { signal } : {}),
    })) {
      try {
        if (!(tile.data instanceof Uint8Array)) throw Error('Expected native bytes')
        for (let i = 0; i < tile.height; i++)
          values.push(
            ...tile.data.subarray(i * tile.rowStrideElements, i * tile.rowStrideElements + width),
          )
      } finally {
        tile.release()
      }
    }
    return values
  }
  return { doc, ds, crop }
}

describe('PCRaster local drain direction', () => {
  for (const little of [true, false]) {
    it(`preserves the keypad values and mask in a ${little ? 'little' : 'big'}-endian CSF 2 map`, async () => {
      const bytes = pcrasterBytes(little)
      expect((await pcrasterReader.probe(context(bytes))).confidence).toBeGreaterThan(0)
      const { doc, ds, crop } = await open(new MemorySource(bytes))
      expect(doc.metadata).toMatchObject({
        headerByteOrder: little ? 'little-endian' : 'big-endian',
        valueScale: 'VS_LDD',
        buffered: false,
      })
      expect(ds.descriptor.grid).toMatchObject({
        pixelRegistration: 'pixel-is-area',
        pixelToWorld: [2.5, 0, 500, 0, -2.5, 610],
        noData: { kind: 'scalar', value: 255 },
      })
      expect(ds.descriptor.spatialReference.state).toBe('unknown')
      expect(ds.descriptor.bands[0]).toMatchObject({
        dataType: 'uint8',
        categorical: true,
        noData: 255,
      })
      expect(ds.descriptor.bands[0]?.categories).toEqual(
        [
          'Southwest',
          'South',
          'Southeast',
          'West',
          'Pit',
          'East',
          'Northwest',
          'North',
          'Northeast',
        ].map((label, i) => ({ value: i + 1, label })),
      )
      const a = await crop(0, 0, 5, 3)
      expect(a).toEqual(directions)
      const missing = scalarNoData(ds.scientificDataset.descriptor, 0)
      expect(a.flatMap((v, i) => (usableScalar(v, missing) ? [] : [i]))).toEqual([9])
      expect(await crop(2, 1, 3, 2)).toEqual([8, 9, 255, 7, 6, 5])
    })
  }
  it('reads just the selected rows of a large map, including the lower right cell', async () => {
    const header = pcrasterBytes(true).subarray(0, 256)
    const h = new DataView(header.buffer)
    h.setUint32(100, 1000, true)
    h.setUint32(104, 2000000, true)
    const reads: number[][] = []
    const { crop } = await open({
      size: 2000000256,
      async read(offset, length) {
        reads.push([offset, length])
        if (offset === 0 && length === 256) return header
        if (length !== 3) throw Error('Excessive PCRaster read')
        return Uint8Array.of(1, 5, 255)
      },
    })
    expect(reads).toEqual([[0, 256]])
    reads.length = 0
    expect(await crop(1999997, 967, 3, 33)).toEqual(
      Array.from({ length: 33 }, () => [1, 5, 255]).flat(),
    )
    expect(reads).toEqual(Array.from({ length: 33 }, (_, i) => [256 + (i + 968) * 2000000 - 3, 3]))
    await expect(crop(0, 0, 3, 1, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(33)
  })
  it('rejects reserved codes only in selected cells', async () => {
    for (const value of [0, 10, 254]) {
      const data = pcrasterBytes(true)
      data[256] = value
      const { crop } = await open(new MemorySource(data))
      expect(await crop(1, 0, 2, 1)).toEqual([2, 3])
      await expect(crop(0, 0, 1, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
  it('rejects other encodings, rotations and orientations before reading the payload', async () => {
    for (const [offset, value] of [
      [32, 1],
      [38, 0],
      [40, 1],
      [44, 2],
      [64, 224],
      [64, 226],
      [64, 235],
      [66, 38],
      [66, 90],
      [124, 1],
    ] as const) {
      const data = pcrasterBytes(true)
      new DataView(data.buffer).setUint16(offset, value, true)
      const source = {
        size: data.length,
        async read(pos: number, n: number) {
          if (pos !== 0 || n !== 256) throw Error('Unexpected PCRaster payload read')
          return data.subarray(0, 256)
        },
      }
      await expect(open(source)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })
  it('checks signature, dimensions, cell spacing, byte order and raster extent', async () => {
    for (const offset of [0, 46, 100, 104, 108, 116]) {
      const data = pcrasterBytes(true)
      data.fill(0, offset, offset + 8)
      await expect(pcrasterReader.open(context(data))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    const data = pcrasterBytes(true)
    expect((await pcrasterReader.probe(context(data.subarray(0, 8)))).confidence).toBe(0)
    for (const length of [255, 270])
      await expect(pcrasterReader.open(context(data.subarray(0, length)))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
  })
})
