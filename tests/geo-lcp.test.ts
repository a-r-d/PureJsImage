import { describe, expect, it } from 'vitest'
import { lcpReader } from '../src/geo/readers/lcp.ts'
import { scalarNoData, usableScalar } from '../src/scientific/scalar-no-data.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { lcpBytes, lcpHeader } from './helpers/lcp.ts'

function context(source: ImageSource, name = 'land.LCP') {
  return { primary: { id: 'landscape', name, source } }
}
async function open(source: ImageSource) {
  const doc = await lcpReader.open(context(source))
  const ds = await doc.openDataset('grid')
  async function crop(
    sourceBands: number[],
    x: number,
    y: number,
    width: number,
    height: number,
    signal?: AbortSignal,
  ) {
    const view = ds.createView({
      spatialDimensions: ['x', 'y'],
      sourceBands,
      nonSpatial: [],
      levelId: ds.descriptor.primaryLevelId,
    })
    const values: number[] = []
    for await (const tile of view.readPixelRegion({
      region: { x, y, width, height },
      ...(signal ? { signal } : {}),
    })) {
      try {
        if (!(tile.data instanceof Int16Array)) throw Error('Expected native signed samples')
        expect(tile.componentCount).toBe(sourceBands.length)
        for (let row = 0; row < tile.height; row++) {
          const start = row * tile.rowStrideElements
          values.push(...tile.data.subarray(start, start + width * sourceBands.length))
        }
      } finally {
        tile.release()
      }
    }
    return values
  }
  return { doc, ds, crop }
}

describe('FARSITE v4 landscape themes', () => {
  const crown = ['Canopy height', 'Canopy base height', 'Canopy bulk density']
  const ground = ['Duff', 'Coarse woody debris']
  for (const [count, optional] of [
    [5, []],
    [7, ground],
    [8, crown],
    [10, [...crown, ...ground]],
  ] as const) {
    it(`reads ${count} native themes in GDAL order with no implicit mask`, async () => {
      const source = new MemorySource(lcpBytes(count))
      expect((await lcpReader.probe(context(source))).confidence).toBeGreaterThan(0)
      const { doc, ds, crop } = await open(source)
      expect(doc.metadata).toMatchObject({
        latitude: -30,
        linearUnit: 'm',
        interleave: 'bip',
        buffered: false,
      })
      expect(ds.descriptor.spatialReference.state).toBe('unknown')
      expect(ds.descriptor.grid).toMatchObject({
        pixelRegistration: 'pixel-is-area',
        pixelToWorld: [12.5, 0, 510000, 0, -7.5, 4200000],
        noData: { kind: 'none' },
      })
      const bands = ds.descriptor.bands
      expect(bands.map((b) => b.name)).toEqual([
        'Elevation',
        'Slope',
        'Aspect',
        'Fuel models',
        'Canopy cover',
        ...optional,
      ])
      expect(bands.every((b) => b.dataType === 'int16' && b.noData === undefined)).toBe(true)
      expect(bands[3]?.categorical).toBe(true)
      if (count === 8 || count === 10) {
        expect(bands[5]).toMatchObject({ unit: 'm', scale: 0.1 })
        expect(bands[6]).toMatchObject({ unit: 'm', scale: 0.1 })
        expect(bands[7]).toMatchObject({ unit: 'kg/m³', scale: 0.01 })
      }
      if (count === 7 || count === 10) {
        expect(bands.at(-2)).toMatchObject({ unit: 'Mg/ha', scale: 0.1 })
        expect(bands.at(-1)?.categorical).toBe(true)
      }
      const values = await crop([0], 0, 0, 5, 1)
      expect(values).toEqual([-32768, -9999, -1, 0, 32767])
      const marker = scalarNoData(ds.scientificDataset.descriptor, 0)
      expect(values.every((v) => usableScalar(v, marker))).toBe(true)
      expect(await crop([count - 1, 0, 3], 2, 1, 3, 2)).toEqual(
        [7, 8, 9, 12, 13, 14].flatMap((i) => [100 * (count - 1) + i, i, 300 + i]),
      )
    })
  }
  it('bounds row spans at the end of a 16 GB source across a block boundary', async () => {
    const header = lcpHeader(1000000, 1000, 8)
    const pair = lcpBytes(8).subarray(7316, 7348)
    const reads: number[][] = []
    const { crop } = await open({
      size: 16000007316,
      async read(offset, length) {
        reads.push([offset, length])
        if (offset === 0 && length === 7316) return header
        if (length !== 32) throw Error('Excessive LCP read')
        return pair
      },
    })
    expect(reads).toEqual([[0, 7316]])
    reads.length = 0
    expect(await crop([7, 0], 999998, 967, 2, 33)).toEqual(
      Array.from({ length: 33 }, () => [700, -32768, 701, -9999]).flat(),
    )
    expect(reads).toEqual(
      Array.from({ length: 33 }, (_, i) => [7316 + (968 + i) * 16000000 - 32, 32]),
    )
    await expect(crop([0], 0, 0, 1, 1, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(33)
  })
  it('requires the suffix and both v4 flags for detection', async () => {
    const bytes = lcpBytes(7)
    expect((await lcpReader.probe(context(new MemorySource(bytes), 'map.bin'))).confidence).toBe(0)
    expect(
      (await lcpReader.probe(context(new MemorySource(bytes.subarray(0, 11))))).confidence,
    ).toBe(0)
    new DataView(bytes.buffer).setInt32(4, 21, false)
    expect((await lcpReader.probe(context(new MemorySource(bytes)))).confidence).toBe(0)
  })
  it('rejects older flags, non-metric grids and unsupported active theme options', async () => {
    for (const offset of [0, 4, 4204, 4224, 4230, 4238, 4240, 4242]) {
      const bytes = lcpBytes(10)
      new DataView(bytes.buffer).setInt16(offset, 11, true)
      await expect(open(new MemorySource(bytes))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
    const bytes = lcpBytes(7)
    new DataView(bytes.buffer).setInt16(4234, 0, true)
    expect((await open(new MemorySource(bytes))).ds.descriptor.bands[5]?.name).toBe('Duff')
  })
  it('checks header, active payload length, dimensions and bounds', async () => {
    const data = lcpBytes(8)
    for (const bytes of [
      data.subarray(0, 7315),
      data.subarray(0, -1),
      new Uint8Array([...data, 0]),
    ])
      await expect(open(new MemorySource(bytes))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    for (const offset of [0, 8, 4164, 4168, 4172, 4180, 4188, 4196, 4208, 4216]) {
      const bytes = lcpBytes(8)
      const v = new DataView(bytes.buffer)
      if (offset === 0) v.setInt32(0, 20, true)
      else if (offset === 8) v.setInt32(8, 91, true)
      else if (offset < 4172) v.setInt32(offset, 0, true)
      else v.setFloat64(offset, offset === 4216 ? Number.NaN : 1, true)
      await expect(open(new MemorySource(bytes))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(open(new MemorySource(lcpHeader(50000, 50000, 10)))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })
})
