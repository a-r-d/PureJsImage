import { describe, expect, it } from 'vitest'
import type { GeoRasterDataset } from '../src/geo/contracts.ts'
import { lanReader } from '../src/geo/readers/lan.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { lanBytes, lanHeader } from './helpers/lan.ts'

function context(bytes: Uint8Array) {
  return { primary: { id: 'lan', name: 'grid.lan', source: new MemorySource(bytes) } }
}

async function crop(
  ds: GeoRasterDataset,
  sourceBands: number[],
  x: number,
  y: number,
  width: number,
  height: number,
  signal?: AbortSignal,
) {
  const view = ds.createView({
    levelId: ds.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands,
  })
  const values: number[] = []
  for await (const tile of view.readPixelRegion({
    region: { x, y, width, height },
    ...(signal ? { signal } : {}),
  })) {
    try {
      if (!(tile.data instanceof Uint8Array)) throw Error('Expected native bytes')
      expect(tile.sourceBands).toEqual(sourceBands)
      for (let row = 0; row < tile.height; row++) {
        const offset = tile.rowStrideElements * row
        values.push(...tile.data.subarray(offset, offset + tile.width * sourceBands.length))
      }
    } finally {
      tile.release()
    }
  }
  return values
}

describe('ERDAS LAN HEAD74', () => {
  for (const packed of [true, false]) {
    for (const little of [true, false]) {
      it(`preserves all ${packed ? 4 : 8}-bit values, BIL order and pixel centers with a ${little ? 'little' : 'big'}-endian header`, async () => {
        const width = packed ? 6 : 5
        for (let count = 1; count <= 7; count++) {
          const input = context(lanBytes(packed, little, count))
          expect((await lanReader.probe(input)).confidence).toBeGreaterThan(0)
          const doc = await lanReader.open(input)
          const ds = await doc.openDataset('grid')
          expect(doc.metadata.headerByteOrder).toBe(little ? 'little-endian' : 'big-endian')
          expect(ds.descriptor.grid.pixelToWorld).toEqual([0.5, 0, 12, 0, -0.25, 48.625])
          expect(ds.descriptor.grid.pixelRegistration).toBe('pixel-is-area')
          expect(ds.descriptor.spatialReference.state).toBe('unknown')
          expect(ds.descriptor.spatialReference.code).toBeUndefined()
          expect(ds.descriptor.grid.noData.kind).toBe('none')
          expect(
            ds.descriptor.bands.every(
              (b) => b.noData === undefined && b.colorInterpretation === 'undefined',
            ),
          ).toBe(true)
          const all = Array.from({ length: count }, (_, i) => i)
          expect(ds.descriptor.bands.map((b) => b.sourceComponentIndex)).toEqual(all)
          const values = await crop(ds, all, 0, 0, width, 4)
          expect(values).toEqual(
            Array.from({ length: width * 4 * count }, (_, i) => {
              const cell = Math.floor(i / count)
              return (
                (37 * (i % count) + 23 * Math.floor(cell / width) + 5 * (cell % width)) %
                (packed ? 16 : 256)
              )
            }),
          )
          if (count === 3)
            expect(await crop(ds, [2, 0], 1, 1, 3, 2)).toEqual(
              packed
                ? [6, 12, 11, 1, 0, 6, 13, 3, 2, 8, 7, 13]
                : [102, 28, 107, 33, 112, 38, 125, 51, 130, 56, 135, 61],
            )
        }
      })
    }
    it(`keeps unregistered ${packed ? 4 : 8}-bit arrays in pixel space`, async () => {
      const bytes = lanBytes(packed, false, 3, false)
      const doc = await lanReader.open(context(bytes))
      expect(doc.datasets).toEqual([])
      await expect(doc.openDataset('grid')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      expect(doc.pixelSpace?.datasets.map((d) => d.id)).toEqual(['band-1', 'band-2', 'band-3'])
      const ds = await doc.pixelSpace?.openDataset('band-3')
      if (!ds) throw Error('Expected pixel array')
      expect(ds.descriptor.spatialReference).toBeUndefined()
      const values: number[] = []
      for await (const block of ds.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        x: 1,
        y: 1,
        width: 3,
        height: 2,
      })) {
        try {
          values.push(...block.data)
        } finally {
          block.release?.()
        }
      }
      expect(values).toEqual(packed ? [6, 11, 0, 13, 2, 7] : [102, 107, 112, 125, 130, 135])
    })
  }
  it('reads only intersecting bytes for every horizontal crop, including both partial nibbles', async () => {
    const data = lanBytes(true, true, 1)
    const calls: number[][] = []
    const source: ImageSource = {
      size: data.length,
      async read(pos, count) {
        calls.push([pos, count])
        return data.subarray(pos, pos + count)
      },
    }
    const ds = await (await lanReader.open({ primary: { id: 'lan', source } })).openDataset('grid')
    expect(calls).toEqual([[0, 128]])
    const row = [5, 10, 15, 4, 9, 14]
    for (let x = 0; x < 6; x++)
      for (let right = x + 1; right <= 6; right++) {
        calls.length = 0
        expect(await crop(ds, [0], x, 3, right - x, 1)).toEqual(row.slice(x, right))
        const first = Math.floor(x / 2)
        expect(calls).toEqual([[137 + first, Math.ceil(right / 2) - first]])
      }
  })
  it('reads the right edge beyond 4 GiB and stops when cancelled', async () => {
    const header = lanHeader(2000000, 1000, 5, true)
    const calls: number[][] = []
    const source: ImageSource = {
      size: 5000000128,
      async read(pos, n) {
        if (pos === 0 && n === 128) return header
        if (n !== 2) throw Error('Unexpected LAN read')
        calls.push([pos, n])
        return Uint8Array.of(0x1a, 0xf0)
      },
    }
    const ds = await (await lanReader.open({ primary: { id: 'lan', source } })).openDataset('grid')
    expect(calls).toEqual([])
    expect(await crop(ds, [4], 1999997, 998, 3, 2)).toEqual([10, 15, 0, 10, 15, 0])
    expect(calls).toEqual(
      Array.from({ length: 2 }, (_, i) => [128 + (4995 + 5 * i) * 1000000 - 2, 2]),
    )
    await expect(crop(ds, [0], 1, 1, 1, 1, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(calls).toHaveLength(2)
  })
  it('rejects odd-width packed rows instead of guessing padding at band and row boundaries', async () => {
    for (const bytes of [30, 36]) {
      const data = new Uint8Array(128 + bytes)
      data.set(lanHeader(5, 4, 3, true))
      await expect(lanReader.open(context(data))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
  })
  it('rejects unknown packing, pre-7.4 files, unsupported projections and invalid sizes', async () => {
    const bytes = lanBytes(false, true, 1)
    const change = (offset: number, value: number) => {
      const copy = bytes.slice()
      new DataView(copy.buffer).setUint16(offset, value, true)
      return copy
    }
    const old = bytes.slice()
    old.set(new TextEncoder().encode('HEADER'))
    for (const d of [old, change(6, 2), change(8, 8), change(88, 1)])
      await expect(lanReader.open(context(d))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    const broken = bytes.slice()
    new DataView(broken.buffer).setFloat32(116, NaN, true)
    for (const d of [
      broken,
      change(8, 0),
      change(16, 0),
      change(122, 0),
      bytes.subarray(0, 127),
      bytes.subarray(0, -1),
      new Uint8Array(129),
    ])
      await expect(lanReader.open(context(d))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await lanReader.probe(context(new Uint8Array(128)))).confidence).toBe(0)
  })
})
