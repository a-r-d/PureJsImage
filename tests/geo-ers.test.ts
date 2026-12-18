import { describe, expect, it } from 'vitest'
import type { GeoRasterDataset } from '../src/geo/contracts.ts'
import { ersReader } from '../src/geo/readers/ers.ts'
import {
  getScientificDatasetIdentity,
  type ScientificOpenContext,
} from '../src/scientific/reader.ts'
import { scalarNoData, usableScalar } from '../src/scientific/scalar-no-data.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { demBytes, demLabel, rgbLabel, rgbRows } from './helpers/ers.ts'
import { verifyErsExamples } from './helpers/ers-oracle.ts'

function inputs(
  label: string,
  source: ImageSource = new MemorySource(Uint8Array.from(rgbRows)),
): ScientificOpenContext {
  return {
    primary: {
      name: 'scene.ERS',
      id: 'header',
      source: new MemorySource(new TextEncoder().encode(label)),
    },
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name' || request.name !== 'scene')
          throw Error('Unexpected ERS companion name')
        return { id: 'pixels', name: request.name, source }
      },
    },
  }
}
async function windowValues(
  ds: GeoRasterDataset,
  sourceBands: number[],
  x: number,
  y: number,
  width: number,
  height: number,
  signal?: AbortSignal,
) {
  const view = ds.createView({
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    levelId: ds.descriptor.primaryLevelId,
    sourceBands,
  })
  const values: number[] = []
  for await (const tile of view.readPixelRegion({
    region: { x, y, width, height },
    ...(signal ? { signal } : {}),
  })) {
    try {
      for (let row = 0; row < tile.height; row++)
        for (let i = 0; i < tile.width * sourceBands.length; i++)
          values.push(Number(tile.data[row * tile.rowStrideElements + i]))
    } finally {
      tile.release()
    }
  }
  return values
}

describe('ER Mapper rasters', () => {
  it('matches independent Rasterio samples, masks, centers and BIL row spans', async () => {
    await verifyErsExamples()
  })
  it('reads signed extremes, selects each named band and preserves source identity', async () => {
    const doc = await ersReader.open(inputs(rgbLabel))
    const ds = await doc.openDataset('grid')
    expect(getScientificDatasetIdentity(ds.scientificDataset)?.resources.map((r) => r.id)).toEqual([
      'header',
      'pixels',
    ])
    expect(ds.descriptor.spatialReference).toMatchObject({
      state: 'complete',
      authority: 'EPSG',
      code: 26711,
    })
    expect(ds.descriptor.bands.map((b) => b.name)).toEqual(['Red', 'Green', 'Blue'])
    for (let i = 0; i < 3; i++) {
      expect(await windowValues(ds, [i], 0, 0, 3, 2)).toEqual([
        ...rgbRows.slice(i * 3, i * 3 + 3),
        ...rgbRows.slice(9 + i * 3, 12 + i * 3),
      ])
    }
    expect(await windowValues(ds, [2, 0], 1, 0, 2, 2)).toEqual([5, -1, 10, 127, 90, -4, -110, 29])
    await expect(windowValues(ds, [3], 0, 0, 1, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(doc.openDataset('missing')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('uses the big-endian float32 payload after the prefix and retains the GDA94 label', async () => {
    const doc = await ersReader.open(inputs(demLabel, new MemorySource(demBytes())))
    const ds = await doc.openDataset('grid')
    expect(ds.descriptor.spatialReference).toMatchObject({ state: 'incomplete', name: 'GDA94' })
    expect(ds.descriptor.spatialReference.code).toBeUndefined()
    expect(ds.descriptor.grid.noData).toEqual({ kind: 'scalar', value: -9999 })
    expect(ds.descriptor.grid.pixelToWorld).toEqual([0.125, 0, 141.5, 0, -0.25, -38.25833333333333])
    expect(await windowValues(ds, [0], 0, 0, 3, 2)).toEqual([-9999, -1.25, 0, 8.375, -9999, 2048.5])
  })
  it('compares a decimal null marker at float32 precision and never assumes a sentinel', async () => {
    const data = demBytes().slice(512)
    new DataView(data.buffer).setFloat32(0, -2.3, false)
    for (const marker of ['', 'NullCellValue = -2.3']) {
      const label = demLabel
        .replace('HeaderOffset = 512', 'HeaderOffset = 0')
        .replace('NullCellValue = -9999.0', marker)
      const ds = await (await ersReader.open(inputs(label, new MemorySource(data)))).openDataset(
        'grid',
      )
      const missing = scalarNoData(ds.scientificDataset.descriptor, 0)
      const samples = await windowValues(ds, [0], 0, 0, 3, 2)
      expect(samples[0]).toBe(Math.fround(-2.3))
      expect(samples.map((v) => usableScalar(v, missing))).toEqual([
        !marker,
        true,
        true,
        true,
        true,
        true,
      ])
    }
  })
  for (const rgb of [true, false]) {
    it(`limits a 2 by 33 crop to narrow spans in a multi-GB ${rgb ? 'signed RGB' : 'DEM'} raster`, async () => {
      const calls: number[][] = []
      const label = (rgb ? rgbLabel : demLabel)
        .replace('NrOfLines = 2', 'NrOfLines = 1000')
        .replace('NrOfCellsPerLine = 3', 'NrOfCellsPerLine = 1000000')
      const bytes = rgb ? 2 : 8
      const payload = rgb ? Uint8Array.of(128, 255) : demBytes().subarray(512, 520)
      const source: ImageSource = {
        size: rgb ? 3000000000 : 4000000512,
        async read(pos, n) {
          if (n !== bytes) throw Error('Unexpected ERS read length')
          calls.push([pos, n])
          return payload
        },
      }
      const context = inputs(label, source)
      await ersReader.probe(context)
      const ds = await (await ersReader.open(context)).openDataset('grid')
      expect(calls).toEqual([])
      expect(await windowValues(ds, [0], 999998, 967, 2, 33)).toEqual(
        Array.from({ length: 33 }, () => (rgb ? [-128, -1] : [-9999, -1.25])).flat(),
      )
      const channels = rgb ? 3 : 1
      expect(calls).toEqual(
        Array.from({ length: 33 }, (_, i) => [
          (rgb ? 0 : 512) + ((967 + i) * channels + 1) * 1000000 * (bytes / 2) - bytes,
          bytes,
        ]),
      )
      await expect(windowValues(ds, [0], 0, 0, 1, 1, AbortSignal.abort())).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(calls).toHaveLength(33)
    })
  }
  it('checks the header signature, companion path, size and read limits', async () => {
    const { primary } = inputs(rgbLabel)
    expect(
      (await ersReader.probe(inputs('DatasetHeader Begin\nDatasetHeader End'))).confidence,
    ).toBe(0)
    await expect(ersReader.open({ primary })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      ersReader.open({ ...inputs(rgbLabel), primary: { ...primary, name: '../scene.ers' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      ersReader.open(inputs(rgbLabel, new MemorySource(new Uint8Array(19)))),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(ersReader.open(inputs(rgbLabel.padEnd(65537)))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const label = rgbLabel.replace('NrOfCellsPerLine = 3', 'NrOfCellsPerLine = 25000000')
    const large = await ersReader.open(
      inputs(label, {
        size: 150000000,
        async read() {
          throw Error('Unexpected large read')
        },
      }),
    )
    await expect(
      windowValues(await large.openDataset('grid'), [0, 1, 2], 0, 0, 25000000, 1),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it('rejects malformed or conflicting header fields and missing geometry', async () => {
    for (const label of [
      rgbLabel.replace('Eastings = 400000', ''),
      rgbLabel.replace('NrOfLines = 2', 'NrOfLines = 2\nNrOfLines = 1'),
      rgbLabel.replace('CellInfo End', 'RasterInfo End'),
      rgbLabel.replace('DatasetHeader End', ''),
      demLabel.replace('141:30:0.0', '141:60:0.0'),
      demLabel.replace('RegistrationCellX = 0', ''),
      demLabel.replace('-38:15:30.0', '-90:0:1'),
      demLabel.replace('HeaderOffset = 512', 'HeaderOffset = -1'),
      demLabel.replace('-9999.0', '1e50'),
      demLabel.replace('0.125', '-1'),
    ])
      await expect(
        ersReader.open({
          primary: inputs(label).primary,
          companions: {
            async resolve() {
              throw Error('Malformed label reached the payload resolver')
            },
          },
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('parses a 64 KiB field line with a stray quote in linear time', async () => {
    const line = ` Version =${' '.repeat(65536 - rgbLabel.length)}"`
    const label = rgbLabel.replace(' Version = "6.0"', line)
    expect(label.length).toBeGreaterThan(65500)
    const start = performance.now()
    await expect(ersReader.open({ primary: inputs(label).primary })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    // The quadratic regex took about 2.7 s on this line. The bound leaves room for loaded CI.
    expect(performance.now() - start).toBeLessThan(1000)
    // Unquoted values may contain spaces and drop the spaces after `=`.
    const dated = rgbLabel
      .replace(' Version = "6.0"', ' Version = "6.0"\n LastUpdated = Fri Sep 24 15:34:23 GMT 1999')
      .replace('CoordinateType = EN', 'CoordinateType =\t  EN')
    const doc = await ersReader.open(inputs(dated))
    expect((await doc.openDataset('grid')).descriptor.spatialReference.code).toBe(26711)
  })
  it('rejects unsupported layouts and coordinate spaces before fetching a payload', async () => {
    for (const label of [
      rgbLabel.replace('ERStorage', 'Algorithm'),
      rgbLabel.replace('6.0', '7.0'),
      rgbLabel.replace('Signed8BitInteger', 'Unsigned8BitInteger'),
      rgbLabel.replace('Red', 'Infrared'),
      rgbLabel.replace('0:0:0', '0:0:1'),
      rgbLabel.replace('NAD27', 'NAD83'),
      rgbLabel.replace('RasterInfo Begin', 'DataFile = "../other"\nRasterInfo Begin'),
      demLabel.replace('MSBFirst', 'LSBFirst'),
      demLabel.replace('-38:15:30.0', '-0:15:30.0'),
      demLabel.replace('RegistrationCellY = 0', 'RegistrationCellY = 1'),
      demLabel.replace('NrOfBands = 1', 'NrOfBands = 2'),
      demLabel.replace('GEODETIC', 'Unknown'),
    ])
      await expect(ersReader.open({ primary: inputs(label).primary })).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
  })
})
