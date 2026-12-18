import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rmfReader } from '../src/geo/readers/rmf.ts'
import { MemorySource } from '../src/source.ts'
import { rmfBytes } from './helpers/rmf.ts'

const open = (b: Uint8Array) =>
  rmfReader.open({ primary: { id: 'sample', source: new MemorySource(b) } })
async function read(b: Uint8Array, id = 'palette') {
  const doc = await open(b)
  expect(doc.datasets).toEqual([])
  const ds = await doc.pixelSpace?.openDataset(id)
  if (!ds) throw Error('Missing native array')
  const output = []
  for await (const block of ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
    output.push(...block.data)
  return Uint8Array.from(output)
}

describe('Raster Matrix Format', () => {
  it('reads bits high first and nibbles low first without inventing a transform', async () => {
    expect(await read(rmfBytes(1, 8, 1, [Uint8Array.of(0x9a)]))).toEqual(
      Uint8Array.of(1, 0, 0, 1, 1, 0, 1, 0),
    )
    expect(await read(rmfBytes(4, 4, 1, [Uint8Array.of(0x32, 0x10)]))).toEqual(
      Uint8Array.of(2, 3, 0, 1),
    )
  })
  it('reads chained address codes, rejecting an unknown code or overrun', async () => {
    const run = Uint8Array.of(0x12, 0xf1, 0x11, 0x88, 0x40)
    expect(await read(rmfBytes(4, 12, 1, [run], 1))).toEqual(new Uint8Array(12).fill(15))
    await expect(
      read(rmfBytes(4, 16, 1, [Uint8Array.of(0x12, 0xf1, 0x11, 0x88, 0x42, 0x31)], 1)),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(
      read(rmfBytes(4, 12, 1, [Uint8Array.of(0x12, 0xf3, 0x76)], 1)),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('uses only the requested tile and ignores the padding byte of big-endian BGRX', async () => {
    const b = rmfBytes(32, 3, 1, [new Uint8Array(8), Uint8Array.of(8, 7, 6, 99)], 0, false, true)
    const ranges: number[][] = []
    const doc = await rmfReader.open({
      primary: {
        id: 'bytes',
        source: {
          size: b.length,
          async read(x, n) {
            ranges.push([x, n])
            return b.subarray(x, x + n)
          },
        },
      },
    })
    const ds = await doc.openDataset('grid')
    expect(ds.descriptor.grid.pixelToWorld).toEqual([2, 0, 30, 0, -2, 12])
    const view = ds.createView({
      levelId: ds.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [0, 2],
    })
    const samples: number[] = []
    for await (const tile of view.readPixelRegion({
      region: { x: 2, y: 0, width: 1, height: 1 },
    })) {
      samples.push(...Array.from(tile.data, Number))
      tile.release()
    }
    expect(samples).toEqual([6, 8])
    expect(ranges).toEqual([
      [0, 320],
      [1344, 16],
      [1368, 4],
    ])
  })
  it('decodes little-endian MTW twice without modifying shared source bytes', async () => {
    const data = new Uint8Array(16)
    new DataView(data.buffer).setFloat64(0, -53.625, true)
    const file = Buffer.from(rmfBytes(64, 2, 1, [data]))
    const before = Uint8Array.from(file)
    const expected = new Uint8Array(16)
    new DataView(expected.buffer).setFloat64(0, -53.625)
    for (let i = 0; i < 2; i++) expect(await read(file, 'elevation')).toEqual(expected)
    expect(Uint8Array.from(file)).toEqual(before)
  })
  it('matches independent Pillow 13.0.0 reconstruction in all three bands', async () => {
    const tile = readFileSync('tests/fixtures/geo/synthetic-rmf-tile.jpg')
    const b = rmfBytes(24, 84, 69, [tile], 2)
    const rgb = new Uint8Array(84 * 69 * 3)
    for (const [band, name] of ['red', 'green', 'blue'].entries()) {
      const a = await read(b, name)
      for (let i = 0; i < a.length; i++) rgb[i * 3 + band] = a[i] ?? 0
    }
    expect(createHash('sha256').update(rgb).digest('hex')).toBe(
      'b7bb2c3275c1e1a1488cf2f17f4174ad80e4b56dbf136eafd2237dc7f3fbf44e',
    )
  })
  it('rejects unsupported compression, invalid extents and excessive tiles', async () => {
    await expect(open(rmfBytes(1, 7, 1, [new Uint8Array(1)]))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(
      read(rmfBytes(24, 4, 1, [Uint8Array.of(1, 2, 3)], 2), 'red'),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(open(rmfBytes(24, 2, 1, [new Uint8Array(4)], 32))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(open(rmfBytes(1, 1025, 1024, [new Uint8Array(4)]))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const b = rmfBytes(1, 8, 1, [new Uint8Array(1)])
    new DataView(b.buffer).setUint32(1344, 0, true)
    await expect(read(b)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
