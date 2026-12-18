import { describe, expect, it } from 'vitest'
import type { GeoRasterDataset } from '../src/geo/contracts.ts'
import { ehdrReader } from '../src/geo/readers/ehdr.ts'
import {
  getScientificDatasetIdentity,
  type ScientificOpenContext,
} from '../src/scientific/reader.ts'
import { scalarNoData, usableScalar } from '../src/scientific/scalar-no-data.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { bilBytes, centerLabel, cornerLabel, ehdrSamples, indexLabel } from './helpers/ehdr.ts'

function inputs(
  header: string,
  source: ImageSource = new MemorySource(bilBytes(true)),
  prj?: string,
): ScientificOpenContext {
  return {
    primary: { id: 'data', name: 'tile.bil', source },
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name') throw Error('Unexpected request')
        const name = request.name
        const text = name === 'tile.hdr' ? header : name === 'tile.prj' ? prj : undefined
        return text !== undefined
          ? { id: name, name, source: new MemorySource(new TextEncoder().encode(text)) }
          : undefined
      },
    },
  }
}
async function windowValues(
  ds: GeoRasterDataset,
  x: number,
  y: number,
  width: number,
  height: number,
  signal?: AbortSignal,
) {
  const view = ds.createView({
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands: [0],
    levelId: ds.descriptor.primaryLevelId,
  })
  const values: number[] = []
  for await (const tile of view.readPixelRegion({
    region: { x, y, width, height },
    ...(signal ? { signal } : {}),
  })) {
    try {
      if (!(tile.data instanceof Float32Array)) throw Error('Expected float32')
      for (let i = 0; i < tile.height; i++)
        values.push(
          ...tile.data.subarray(
            i * tile.rowStrideElements,
            i * tile.rowStrideElements + tile.width,
          ),
        )
    } finally {
      tile.release()
    }
  }
  return values
}

describe('EHdr BIL', () => {
  for (const [header, little, corner] of [
    [centerLabel, true, false],
    [centerLabel.replace('ORDER I', 'ORDER M'), false, false],
    [cornerLabel, false, true],
    [cornerLabel.replace('msbfirst', 'lsbfirst'), true, true],
  ] as const) {
    it(`keeps ${little ? 'little' : 'big'}-endian samples and the ${corner ? 'corner' : 'center'} origin`, async () => {
      const context = inputs(header, new MemorySource(bilBytes(little)))
      expect((await ehdrReader.probe(context)).confidence).toBeGreaterThan(0)
      const doc = await ehdrReader.open(context)
      const ds = await doc.openDataset('grid')
      const d = ds.descriptor
      expect(d.grid.pixelRegistration).toBe('pixel-is-area')
      expect(d.grid.pixelToWorld).toEqual(
        corner ? [2.5, 0, 10, 0, -2.5, -12.5] : [2.5, 0, 8.75, 0, -4, 22],
      )
      expect(d.levels[0]?.storage).toMatchObject({
        byteOrder: little ? 'little-endian' : 'big-endian',
        organization: 'contiguous',
      })
      expect(d.spatialReference.state).toBe('unknown')
      expect(d.grid.noData).toEqual({ kind: 'scalar', value: -9999 })
      const a = await windowValues(ds, 0, 0, 5, 3)
      expect(a).toEqual(ehdrSamples.map(Math.fround))
      const missing = scalarNoData(ds.scientificDataset.descriptor, 0)
      expect(a.flatMap((v, i) => (usableScalar(v, missing) ? [] : [i]))).toEqual([5])
      expect(await windowValues(ds, 3, 1, 2, 2)).toEqual([8.5, 9.125, 13.75, 14])
    })
  }
  it('preserves the decimal no-data label and PRJ text and includes both sidecars in the identity', async () => {
    const wkt = 'PROJCS["Example",UNIT["Meter",1]]'
    const doc = await ehdrReader.open(inputs(centerLabel.replace('-9999', '-2.3'), undefined, wkt))
    const ds = await doc.openDataset('grid')
    expect(ds.descriptor.spatialReference).toMatchObject({
      coordinateSystemType: 'projected',
      state: 'incomplete',
    })
    expect(ds.descriptor.spatialReference.code).toBeUndefined()
    expect(ds.descriptor.spatialReference.evidence[1]?.metadata?.originalWkt).toBe(wkt)
    expect(getScientificDatasetIdentity(ds.scientificDataset)?.resources.map((r) => r.id)).toEqual([
      'data',
      'tile.hdr',
      'tile.prj',
    ])
    expect(ds.descriptor.bands[0]?.noData).toBe(-2.3)
    const mask = scalarNoData(ds.scientificDataset.descriptor, 0)
    expect(
      (await windowValues(ds, 0, 0, 5, 3)).flatMap((v, i) => (usableScalar(v, mask) ? [] : [i])),
    ).toEqual([12])
  })
  it('reads no raster bytes on open and only selected row spans across a 32-row boundary', async () => {
    const calls: number[][] = []
    const source = {
      size: 4 * 1000000 * 1000,
      async read(p: number, n: number) {
        calls.push([p, n])
        if (n !== 8) throw Error('Excessive read')
        return bilBytes(true).subarray(0, 8)
      },
    }
    const context = inputs(
      centerLabel.replace('NCOLS 5', 'NCOLS 1000000').replace('NROWS 3', 'NROWS 1000'),
      source,
    )
    await ehdrReader.probe(context)
    const ds = await (await ehdrReader.open(context)).openDataset('grid')
    expect(calls).toEqual([])
    const a = await windowValues(ds, 999998, 967, 2, 33)
    expect(a).toEqual(Array.from({ length: 33 }, () => [0.25, -1.5]).flat())
    expect(calls).toEqual(Array.from({ length: 33 }, (_, i) => [(968 + i) * 4000000 - 8, 8]))
    await expect(windowValues(ds, 0, 0, 2, 2, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(calls.length).toBe(33)
  })
  it('keeps pixel indices when the header lacks map geometry, even with a PRJ', async () => {
    const doc = await ehdrReader.open(
      inputs(indexLabel, new MemorySource(bilBytes(false)), 'GEOGCS["Test"]'),
    )
    expect(doc.datasets).toEqual([])
    await expect(doc.openDataset('grid')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const ds = await doc.pixelSpace?.openDataset('band-1')
    if (!ds) throw Error('Expected pixel array')
    expect(ds.descriptor.spatialReference).toBeUndefined()
    expect(ds.descriptor.noDataValue).toBe(-9999)
    for await (const t of ds.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 4,
      y: 2,
      width: 1,
      height: 1,
    })) {
      try {
        expect(new DataView(t.data.buffer, t.data.byteOffset).getFloat32(0)).toBe(14)
      } finally {
        t.release?.()
      }
    }
  })
  it('requires the matching HDR label and leaves ENVI to its reader', async () => {
    const { primary } = inputs(centerLabel)
    expect((await ehdrReader.probe({ primary })).confidence).toBe(0)
    await expect(ehdrReader.open({ primary })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await ehdrReader.probe(inputs(`ENVI\n${centerLabel}`))).confidence).toBe(0)
    await expect(
      ehdrReader.open({ ...inputs(centerLabel), primary: { ...primary, name: '../escape.bil' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('rejects ambiguous, partial and mismatched labels before a sample read', async () => {
    for (const label of [
      `${centerLabel}\ncellsize 3`,
      `${centerLabel}\nncols 5`,
      cornerLabel.replace('cellsize 2.5', 'cellsize -1'),
      centerLabel.replace('ULYMAP 20', ''),
      `${centerLabel}\nNODATA_VALUE 12`,
      centerLabel.replace('NCOLS 5', 'NCOLS 4'),
    ])
      await expect(ehdrReader.open(inputs(label))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    for (const label of [
      centerLabel.replace('LAYOUT BIL', 'LAYOUT BIP'),
      centerLabel.replace('FLOAT', 'SIGNEDINT'),
      centerLabel.replace('PIXELTYPE FLOAT', ''),
      centerLabel.replace('BYTEORDER I', ''),
      centerLabel.replace('NBANDS 1', 'NBANDS 2'),
      `${centerLabel}\nBANDROWBYTES 32`,
      `${centerLabel}\nSKIPBYTES 16`,
    ])
      await expect(ehdrReader.open(inputs(label))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    await expect(ehdrReader.open(inputs(' '.repeat(65537)))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })
})
