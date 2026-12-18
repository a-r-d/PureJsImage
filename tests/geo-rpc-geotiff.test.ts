import { describe, expect, it } from 'vitest'
import { createGeoTiffReader, geoTiffReader } from '../src/geo/readers/geotiff.ts'
import { MemorySource } from '../src/source.ts'
import { geoTiffProfile, openTiffDocument } from '../src/tiff/index.ts'
import {
  controlRpc,
  readRpcWindow,
  rpcEntry,
  rpcOffset,
  rpcTiff,
  stripBytes,
} from './helpers/rpc-geotiff.ts'

const open = (bytes: Uint8Array) =>
  geoTiffReader.open({ primary: { id: 'rpc', source: new MemorySource(bytes) } })

describe('GeoTIFF RPCCoefficientTag', () => {
  it('detects an RPC-only TIFF profile without a coordinate model', async () => {
    const document = await openTiffDocument(new MemorySource(rpcTiff(true)))
    expect(await geoTiffProfile.detect({ document })).toBe(true)
    const profile = await geoTiffProfile.open({ document })
    expect(profile.rpcTag).toEqual(controlRpc)
    expect(profile.model).toBeUndefined()
    expect(profile.boundingBox).toBeUndefined()
  })
  for (const little of [true, false]) {
    const order = little ? 'little' : 'big'
    it(`retains the ${order}-endian doubles and fetches only the two intersecting strips`, async () => {
      const bytes = rpcTiff(little)
      const reads: [number, number][] = []
      const doc = await geoTiffReader.open({
        primary: {
          id: 'rpc',
          source: {
            size: bytes.length,
            async read(offset, length) {
              reads.push([offset, length])
              return bytes.subarray(offset, offset + length)
            },
          },
        },
      })
      try {
        expect(doc.datasets).toHaveLength(0)
        await expect(doc.openDataset('series-0')).rejects.toThrow('Unknown GeoTIFF')
        const [profile] = (await doc.inspectStructure()).geospatialMetadata
        expect(profile?.rpcTag).toEqual(controlRpc)
        expect(Object.isFrozen(profile?.rpcTag)).toBe(true)
        expect(profile?.affine).toBeUndefined()
        expect(profile?.bounds).toBeUndefined()
        expect(profile?.geographicCrs).toBeUndefined()
        expect(profile?.projectedCrs).toBeUndefined()
        const ds = await doc.pixelSpace?.openDataset('series-0')
        if (!ds) throw Error('No pixel dataset')
        expect(ds.descriptor.spatialReference).toBeUndefined()
        expect(ds.descriptor.noDataValue).toBeUndefined()
        for (const [offset, length] of reads)
          expect(offset + length).toBeLessThanOrEqual(stripBytes)
        reads.length = 0
        await expect(readRpcWindow(ds, 254, 0, 3, 1)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
        expect(reads).toHaveLength(0)
        expect([...(await readRpcWindow(ds, 253, 511, 3, 2))]).toEqual([29, 30, 31, 32, 33, 34])
        expect(reads).toEqual([
          [2 * stripBytes, stripBytes],
          [3 * stripBytes, stripBytes],
        ])
        expect([...(await readRpcWindow(ds, 253, 1022, 3, 2))]).toEqual([56, 57, 58, 59, 60, 61])
      } finally {
        await doc.close?.()
      }
    })
    it(`keeps independent ${order}-endian affine tags usable alongside RPC metadata`, async () => {
      const doc = await open(rpcTiff(little, true))
      try {
        expect(doc.pixelSpace).toBeUndefined()
        expect(doc.datasets[0]?.descriptor.grid.pixelToWorld).toEqual([2, 0, 100, 0, -3, 200])
        expect((await doc.inspectStructure()).geospatialMetadata[0]).toMatchObject({
          rpcTag: controlRpc,
          affine: [2, 0, 100, 0, -3, 200],
        })
      } finally {
        await doc.close?.()
      }
    })
  }
  it('keeps distinct RPC tags on separate pages and charges invalid payloads to the budget', async () => {
    const bytes = rpcTiff(true)
    const v = new DataView(bytes.buffer)
    // A second IFD uses the same strips but has its own RPC tag.
    bytes.copyWithin(2048 + 8, 8, rpcEntry + 16)
    v.setUint32(rpcEntry + 12, 2048 + 8, true)
    v.setUint32(2048 + rpcEntry + 8, 2048 + rpcOffset, true)
    bytes.copyWithin(2048 + rpcOffset, rpcOffset, rpcOffset + 736)
    v.setFloat64(2048 + rpcOffset + 8 * 2, 513, true)
    const doc = await open(bytes)
    try {
      expect(doc.pixelSpace?.datasets).toHaveLength(2)
      expect((await doc.inspectStructure()).geospatialMetadata.map((p) => p.rpcTag?.[2])).toEqual([
        512, 513,
      ])
    } finally {
      await doc.close?.()
    }
    v.setFloat64(rpcOffset, Number.NaN, true)
    // Only one tag fits. A second valid tag cannot reuse the first allocation.
    await expect(
      createGeoTiffReader({ maxMetadataBytes: 3000, maxMetadataTagBytes: 736 }).open({
        primary: { id: 'rpc', source: new MemorySource(bytes) },
      }),
    ).rejects.toThrow('finite')
  })
  it('does not promote plain TIFF when the RPC tag is absent', async () => {
    const bytes = rpcTiff(true)
    new DataView(bytes.buffer).setUint16(rpcEntry, 50845, true)
    const document = await openTiffDocument(new MemorySource(bytes))
    expect(await geoTiffProfile.detect({ document })).toBe(false)
    await expect(open(bytes)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })
  it.each([
    ['wrong type', (v: DataView) => v.setUint16(rpcEntry + 2, 11, true)],
    ['short vector', (v: DataView) => v.setUint32(rpcEntry + 4, 91, true)],
    ['long vector', (v: DataView) => v.setUint32(rpcEntry + 4, 93, true)],
    ['truncated payload', (v: DataView) => v.setUint32(rpcEntry + 8, v.byteLength - 728, true)],
    ['nonfinite final term', (v: DataView) => v.setFloat64(rpcOffset + 8 * 91, Number.NaN, true)],
    ['zero scale', (v: DataView) => v.setFloat64(rpcOffset + 8 * 11, 0, true)],
    [
      'zero line denominator',
      (v: DataView) => new Uint8Array(v.buffer, rpcOffset + 32 * 8, 160).fill(0),
    ],
    [
      'zero sample denominator',
      (v: DataView) => new Uint8Array(v.buffer, rpcOffset + 72 * 8, 160).fill(0),
    ],
  ] as const)('rejects %s', async (_, change) => {
    const bytes = rpcTiff(true)
    change(new DataView(bytes.buffer))
    await expect(open(bytes)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it.each([{ maxMetadataTagBytes: 735 }, { maxMetadataBytes: 736, maxMetadataTagBytes: 736 }])(
    'respects %j before fetching coefficients',
    async (options) => {
      const bytes = rpcTiff(true)
      const payload = 32_768
      bytes.copyWithin(payload, rpcOffset, rpcOffset + 736)
      new DataView(bytes.buffer).setUint32(rpcEntry + 8, payload, true)
      const reads: number[] = []
      await expect(
        createGeoTiffReader(options).open({
          primary: {
            id: 'rpc',
            source: {
              size: bytes.length,
              async read(offset, length) {
                reads.push(offset + length)
                return bytes.subarray(offset, offset + length)
              },
            },
          },
        }),
      ).rejects.toThrow(/GeoTIFF .*exceeds TIFF reader maxMetadata/)
      expect(reads.length).toBeGreaterThan(0)
      expect(Math.max(...reads)).toBeLessThanOrEqual(payload)
    },
  )
})
