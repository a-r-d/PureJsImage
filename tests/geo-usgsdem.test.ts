import { describe, expect, it } from 'vitest'
import { usgsDemReader } from '../src/geo/readers/usgsdem.ts'
import { MemorySource } from '../src/source.ts'
import { demBytes, demHeader, demProfile } from './helpers/usgsdem.ts'
import { demWindow } from './helpers/usgsdem-oracle.ts'

const encode = (text: string) => new TextEncoder().encode(text)
function edit(offset: number, text: string) {
  const data = demBytes()
  data.set(encode(text), offset)
  return data
}
function context(data: Uint8Array, name = 'tile.DEM') {
  return { primary: { id: 'dem', name, source: new MemorySource(data) } }
}
async function grid(data: Uint8Array) {
  return (await usgsDemReader.open(context(data))).openDataset('grid')
}
const blank = -32767
// Rasterio 1.5.2 / GDAL 3.12.2 on the generated, irregular five profiles.
const rows = [
  [7, blank, blank, 34, 77],
  [8, 10, blank, blank, blank],
  [-2, 9, blank, blank, 123],
  [23, 8, 0, blank, blank],
  [16, blank, -8, blank, blank],
]
const gap = [blank, blank, blank, blank, blank]
const corner = { x: 0, y: 4, width: 1, height: 1 }

describe('USGS DEM point elevations', () => {
  it('checks both the file extension and the type A fields', async () => {
    expect((await usgsDemReader.probe(context(demBytes()))).confidence).toBeGreaterThan(0)
    expect((await usgsDemReader.probe(context(demBytes(), 'tile.bin'))).confidence).toBe(0)
    expect((await usgsDemReader.probe(context(edit(144, 'x')))).confidence).toBe(0)
    expect((await usgsDemReader.probe(context(new Uint8Array(12)))).confidence).toBe(0)
  })
  for (const [separator, phase] of [
    ['', 0],
    ['\n', 0],
    ['\r\n', 0],
    ['\n', 9],
    ['\n', 15],
    ['\n', 21],
  ] as const) {
    it(`aligns posts at offset ${phase} with ${separator.length} separator bytes`, async () => {
      const ds = await grid(demBytes(separator, phase))
      const expected = phase === 0 ? rows : phase < 15 ? [gap, ...rows] : [...rows, gap]
      expect(ds.descriptor.grid).toMatchObject({
        width: 5,
        height: expected.length,
        pixelRegistration: 'pixel-is-point',
        pixelToWorld: [12.5, 0, 502000.25, 0, -30, phase ? 4100130 : 4100100],
        noData: { kind: 'scalar', value: blank },
      })
      expect(ds.descriptor.bands[0]).toMatchObject({ dataType: 'int16', unit: 'm', noData: blank })
      expect(ds.descriptor.spatialReference).toMatchObject({
        authority: 'EPSG',
        code: 26711,
        horizontalUnit: { symbol: 'm' },
      })
      const all = await demWindow(ds, { x: 0, y: 0, width: 5, height: expected.length })
      expect(all).toEqual(Int16Array.from(expected.flat()))
      expect(await demWindow(ds, { x: 2, y: expected.length - 2, width: 3, height: 2 })).toEqual(
        Int16Array.from(expected.slice(-2).flatMap((row) => row.slice(2))),
      )
    })
  }
  it('rounds fractional posting offsets relative to the southern grid point', async () => {
    // GDAL 3.12.2. Decimal half steps do not all round in the same
    // direction when a small interval is subtracted from a UTM northing.
    const data = edit(828, '0.1'.padStart(12))
    for (const offset of [570, 714, 1025 + 48, 3075 + 48])
      data.set(encode('4100099.65'.padStart(24)), offset)
    for (const offset of [618, 666, 4100 + 48]) data.set(encode('4100100.05'.padStart(24)), offset)
    data.set(encode('4100099.75'.padStart(24)), 2050 + 48)
    data.set(encode('4100099.85'.padStart(24)), 5125 + 48)
    const ds = await grid(data)
    expect(ds.descriptor.grid.pixelToWorld).toEqual([12.5, 0, 502000.25, 0, -0.1, 4100100.1])
    expect(await demWindow(ds, { x: 0, y: 0, width: 5, height: 6 })).toEqual(
      Int16Array.from(
        [
          [blank, blank, blank, blank, 77],
          [7, blank, blank, 34, blank],
          [8, 10, blank, blank, 123],
          [-2, 9, blank, blank, blank],
          [23, 8, 0, blank, blank],
          [16, blank, -8, blank, blank],
        ].flat(),
      ),
    )
  })
  it('keeps native int16 limits distinct from the void marker', async () => {
    const ds = await grid(edit(1025 + 144, '-32768 32767-32767'))
    expect(await demWindow(ds, { ...corner, y: 2, height: 3 })).toEqual(
      Int16Array.of(blank, 32767, -32768),
    )
  })
  it('keeps the transform but leaves unrecognized or absent datums unresolved', async () => {
    for (const field of ['  ', '99']) {
      const ds = await grid(edit(890, field))
      expect(ds.descriptor.spatialReference.state).toBe('unknown')
      expect(ds.descriptor.spatialReference.code).toBeUndefined()
      expect(ds.descriptor.grid.pixelToWorld).toEqual([12.5, 0, 502000.25, 0, -30, 4100100])
    }
    expect((await grid(edit(890, ' 3'))).descriptor.spatialReference.code).toBe(32611)
    expect((await grid(edit(890, ' 4'))).descriptor.spatialReference.code).toBe(26911)
  })
  it('bounds header and edge reads on a 900,000-column source', async () => {
    const header = encode(demHeader(900000))
    const spans: number[][] = []
    const source = {
      size: 900001 * 1025,
      async read(offset: number, length: number) {
        spans.push([offset, length])
        if (offset < 1025) return header.subarray(offset, offset + length)
        if (length > 64 * 1025) throw Error('Unbounded profile request')
        return encode(
          Array.from({ length: length / 1025 }, (_, i) =>
            demProfile(offset / 1025 - 1 + i, 1, [11, 22, 33]),
          ).join(''),
        )
      },
    }
    const doc = await usgsDemReader.open({ primary: { id: 'wide', source } })
    const ds = await doc.openDataset('grid')
    expect(spans).toEqual([
      [0, 1024],
      [1024, 1],
    ])
    spans.length = 0
    const edge = { x: 899933, y: 1, width: 67, height: 3 }
    expect(await demWindow(ds, edge)).toEqual(
      Int16Array.from([33, 22, 11].flatMap((n) => Array(67).fill(n))),
    )
    expect(spans).toEqual([
      [899934 * 1025, 64 * 1025],
      [899998 * 1025, 3 * 1025],
    ])
    spans.length = 0
    await expect(demWindow(ds, edge, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(doc.openDataset('other')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(spans).toEqual([])
  })
  it('rejects unsupported headers and malformed extents before reading profiles', async () => {
    for (const [offset, field] of [
      [144, '     2'],
      [150, '     2'],
      [156, '     0'],
      [162, '   -11'],
      [528, '     1'],
      [534, '     1'],
      [540, '     5'],
      [786, '1'.padStart(24)],
      [810, '     1'],
      [840, '2'.padStart(12)],
      [852, '     2'],
      [594, '502001'.padStart(24)],
    ] as const)
      await expect(grid(edit(offset, field))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    await expect(grid(demBytes().subarray(0, -1))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(grid(edit(1024, 'x'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(grid(edit(828, '0'.padStart(12)))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(grid(edit(828, '0.01'.padStart(12)))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(grid(edit(546, 'NaN'.padStart(24)))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })
  it('validates profile extents before rounding and parses only requested elevations', async () => {
    for (const [offset, field] of [
      [12, '   147'],
      [72, '1'.padStart(24)],
    ] as const) {
      const ds = await grid(edit(1025 + offset, field))
      await expect(demWindow(ds, corner)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
    for (const [offset, field] of [
      [6, '     2'],
      [12, '     0'],
      [18, '     2'],
      [24, '502001'.padStart(24)],
      [48, '4099979'.padStart(24)],
      [48, '4099981'.padStart(24)],
      [1024, ' '],
      [144, '      '],
      [144, '   -3x'],
      [144, ' 32768'],
      [144, '-32769'],
    ] as const) {
      const ds = await grid(edit(1025 + offset, field))
      expect(await demWindow(ds, { ...corner, x: 2 })).toEqual(Int16Array.of(-8))
      if (offset === 144) expect(await demWindow(ds, { ...corner, y: 0 })).toEqual(Int16Array.of(7))
      await expect(demWindow(ds, corner)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})
