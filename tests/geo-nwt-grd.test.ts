import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { nwtGrdReader } from '../src/geo/readers/nwt-grd.ts'
import { MemorySource } from '../src/source.ts'
import { codes, grcBytes, grdBytes, grdHeader, northwoodWindow } from './helpers/northwood.ts'

function context(bytes: Uint8Array) {
  return { primary: { id: 'numeric', source: new MemorySource(bytes) } }
}
const open = (data: Uint8Array) => nwtGrdReader.open(context(data))
const full = { x: 0, y: 0, width: 5, height: 3 }
const marker = Math.fround(-1e37)
describe('Northwood numeric grids', () => {
  it('keeps measurements, raw codes and rendered colors separate', async () => {
    const data = grdBytes()
    expect((await nwtGrdReader.probe(context(data))).confidence).toBeGreaterThan(0)
    expect((await nwtGrdReader.probe(context(grcBytes()))).confidence).toBe(0)
    const doc = await open(data)
    expect(doc.datasets.map((d) => d.id)).toEqual(['grid', 'codes', 'display'])
    const ds = await doc.openDataset('grid')
    expect(ds.descriptor.spatialReference.state).toBe('unknown')
    expect(ds.descriptor.grid).toMatchObject({
      pixelRegistration: 'pixel-is-area',
      pixelToWorld: [0.25, 0, -12.125, 0, -0.25, 43.625],
      noData: { kind: 'scalar', value: marker },
    })
    expect(ds.descriptor.bands[0]?.scale).toBeUndefined()
    expect(await northwoodWindow(ds, [0], full)).toEqual([
      marker,
      -300,
      -299.99237060546875,
      -299.8931884765625,
      -299.88555908203125,
      -50.00762939453125,
      -50,
      -49.99237060546875,
      199.99237060546875,
      200,
      -296.1851806640625,
      marker,
      -50,
      -185.56321716308594,
      173.03689575195312,
    ])
    const raw = await doc.openDataset('codes')
    expect(raw.descriptor.bands[0]).toMatchObject({
      scale: 500 / 65534,
      offset: -300 - 500 / 65534,
      noData: 0,
    })
    expect(await northwoodWindow(raw, [0], full)).toEqual(codes)
    const display = await doc.openDataset('display')
    expect(display.descriptor.grid.noData.kind).toBe('none')
    expect(await northwoodWindow(display, [0, 1, 2], full)).toEqual([
      255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 255, 100, 255, 155, 100,
      255, 155, 100, 255, 155, 255, 0, 0, 255, 0, 0, 0, 6, 255, 255, 255, 255, 100, 255, 155, 0,
      182, 255, 255, 134, 0,
    ])
    await expect(doc.openDataset('height')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('matches GDAL float32 values, masks and display colors for all 65,536 codes', async () => {
    // Exercise stop positions that round up to a bin edge only at float32 precision.
    const data = new Uint8Array(1024 + 65536 * 2 + 4)
    data.set(grdHeader(256, 256))
    const v = new DataView(data.buffer)
    for (let i = 0; i < 65536; i++) v.setUint16(1024 + 2 * i, i, true)
    const stops = [
      [-54.18522644042969, 121, 69, 172],
      [-8.138202667236328, 40, 47, 181],
      [37.90882110595703, 36, 108, 73],
      [83.95584106445312, 228, 32, 69],
      [130.00286865234375, 13, 208, 91],
    ] as const
    for (const [i, [z, r, g, b]] of stops.entries()) {
      v.setFloat32(518 + 7 * i, z, true)
      data.set([r, g, b], 522 + 7 * i)
    }
    for (const i of [45, 53]) {
      v.setFloat32(i, stops[0][0], true)
      v.setFloat32(i + 4, stops[4][0], true)
    }
    const doc = await open(data)
    const region = { x: 0, y: 0, width: 256, height: 256 }
    const values = await northwoodWindow(await doc.openDataset('grid'), [0], region)
    const bytes = new Uint8Array(65536 * 5)
    const out = new DataView(bytes.buffer)
    for (const [i, value] of values.entries()) {
      out.setFloat32(4 * i, value)
      bytes[65536 * 4 + i] = value === marker ? 0 : 255
    }
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      '540b0775dab59c8ec444e5b4a7d8f56f8b239a5e46bf95720aebe5dece97d91d',
    )
    const rgb = await northwoodWindow(await doc.openDataset('display'), [0, 1, 2], region)
    expect(createHash('sha256').update(Uint8Array.from(rgb)).digest('hex')).toBe(
      'de105cf860e70fae3e8579c0dfebd38fdc97dc341a6a8f408604b90f69bf8cc8',
    )
  })
  it('requires the full embedded definition for a WGS 84 UTM zone', async () => {
    for (const [meridian, northing, code] of [
      [-81, 0, 32617],
      [-111, 10000000, 32712],
      [147, 10000000, 32755],
      [15, 0, 32633],
      [15, 50, undefined],
      [14, 0, undefined],
    ] as const) {
      const doc = await open(
        grdBytes(
          `CoordSys Earth Projection 8, 104, "m", ${meridian}, 0, 0.9996, 500000, ${northing}`,
        ),
      )
      for (const { descriptor } of doc.datasets) expect(descriptor.spatialReference.code).toBe(code)
    }
  })
  it('reads only the requested 16-bit spans across the last 33 rows of a 3.84 GB grid', async () => {
    const header = grdHeader(64000, 30000),
      tail = 1024 + 2 * 64000 * 30000
    const reads: number[][] = []
    const doc = await nwtGrdReader.open({
      primary: {
        id: 'map',
        source: {
          size: tail + 4,
          async read(offset, length) {
            reads.push([offset, length])
            if (offset === 0 && length === 1024) return header
            if (offset === tail && length === 4) return new Uint8Array(4)
            if (length !== 6) throw Error('Unexpected source span')
            return Uint8Array.of(0, 0, 0, 128, 255, 255)
          },
        },
      },
    })
    expect(reads).toEqual([
      [0, 1024],
      [tail, 4],
    ])
    for (const [name, bands, values] of [
      ['grid', [0], [marker, -50, 200]],
      ['codes', [0], [0, 32768, 65535]],
      ['display', [2, 0], [255, 255, 155, 100, 0, 255]],
    ] as const) {
      const ds = await doc.openDataset(name)
      reads.length = 0
      const region = { x: 63997, y: 29967, width: 3, height: 33 }
      expect(await northwoodWindow(ds, bands, region)).toEqual(
        Array.from({ length: 33 }, () => values).flat(),
      )
      expect(reads).toEqual(Array.from({ length: 33 }, (_, i) => [tail - 6 - (32 - i) * 128000, 6]))
      await expect(northwoodWindow(ds, bands, region, AbortSignal.abort())).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(reads).toHaveLength(33)
    }
  })
  it('rejects unsupported encodings, alternate ranges and ambiguous color bins', async () => {
    for (const offset of [8, 53, 512, 516, 518, 1023, 1057]) {
      const data = grdBytes()
      if (offset === 518) new DataView(data.buffer).setFloat32(offset, -299, true)
      else data[offset] = offset === 516 ? 33 : 1
      await expect(open(data)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
    const data = grdBytes()
    new DataView(data.buffer).setFloat32(525, -299.99, true)
    await expect(open(data)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
  it('checks payload size, bounds and finite scaling', async () => {
    const bytes = grdBytes()
    for (const n of [1023, 1053, 1057])
      await expect(open(bytes.subarray(0, n))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    for (const offset of [45, 49, 525]) {
      const data = grdBytes()
      new DataView(data.buffer).setFloat32(offset, Number.NaN, true)
      await expect(open(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})
