import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { grib2Reader } from '../src/scientific/readers/grib2.ts'
import { HostileSource } from './hostile-source.ts'

// A 5 × 3, five-bit, alternating GRIB2 forecast. Independently checked with
// ecCodes 2.41 grib_set -s swapScanningAlternativeRows=1 and grib_get_data.
const fixture = readFileSync('tests/fixtures/scientific-containers/weather.grib2')
const registry = new ScientificReaderRegistry([grib2Reader])
const input = (bytes: Uint8Array = fixture) => ({
  primary: { id: 'forecast', source: new HostileSource(bytes) },
})
const open = async (bytes: Uint8Array = fixture) =>
  (await registry.open(input(bytes))).openDataset('field/0')
const read = async (ds: ScientificDataset, x = 0, y = 0, width = 5, height = 3) => {
  const out = new Array<number>(width * height)
  for await (const block of ds.readPlane({
    displayAxes: ['longitude', 'latitude'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
    for (let j = 0; j < block.height; j++)
      for (let i = 0; i < block.width; i++)
        out[(block.y - y + j) * width + block.x - x + i] = view.getFloat64(j * block.stride + i * 8)
    block.release?.()
  }
  return out
}
const patched = (offset: number, value: number) => {
  const data = Buffer.from(fixture)
  data[offset] = value
  return data
}

const section = (id: number, payload: Uint8Array) => {
  const bytes = Buffer.alloc(5 + payload.length)
  bytes.writeUInt32BE(bytes.length)
  bytes[4] = id
  bytes.set(payload, 5)
  return bytes
}

const message = (...parts: Uint8Array[]) => {
  const bytes = Buffer.concat([...parts, Buffer.from('7777')])
  bytes.writeBigUInt64BE(BigInt(bytes.length), 8)
  return bytes
}

// Write individual bits, most significant first, independently of the reader.
const pack = (values: number[], bits: number) => {
  const bytes = Buffer.alloc(Math.ceil((values.length * bits) / 8))
  let index = 0
  for (const value of values) {
    for (let bit = bits - 1; bit >= 0; bit--) {
      if ((value >>> bit) & 1) bytes[index >> 3] = (bytes[index >> 3] ?? 0) | (128 >> (index % 8))
      index++
    }
  }
  return bytes
}

const make = (scan: number, bits: number, width = 5, height = 3, masked = true) => {
  const prefix = Buffer.from(fixture.subarray(0, 164))
  const signed = (n: number) => (n < 0 ? 0x80000000 - n : n)
  prefix.writeUInt32BE(width * height, 37 + 6)
  prefix.writeUInt32BE(width, 37 + 30)
  prefix.writeUInt32BE(height, 37 + 34)
  prefix.writeUInt32BE(0, 37 + 46)
  prefix.writeUInt32BE(0, 37 + 50)
  prefix.writeUInt32BE(signed((height - 1) * (scan & 64 ? 1e6 : -1e6)), 37 + 55)
  prefix.writeUInt32BE(signed((width - 1) * (scan & 128 ? -1e6 : 1e6)), 37 + 59)
  prefix[37 + 71] = scan
  const values = Array.from({ length: width * height }, (_, i) =>
    masked && i % 7 === 1 ? NaN : 2 ** bits - 1 - ((i * 67) % 2 ** bits),
  )
  const rows = scan & 32 ? width : height
  const cols = scan & 32 ? height : width
  const ordered: number[] = []
  for (let j = 0; j < rows; j++) {
    const row = Array.from(
      { length: cols },
      (_, i) => values[scan & 32 ? i * width + j : j * width + i] ?? NaN,
    )
    ordered.push(...(scan & 16 && j % 2 ? row.reverse() : row))
  }
  const present = ordered.filter(Number.isFinite)
  prefix.writeUInt32BE(present.length, 143 + 5)
  prefix[143 + 19] = bits
  const mask = masked
    ? Buffer.concat([
        Buffer.of(0),
        pack(
          ordered.map((v) => (Number.isFinite(v) ? 1 : 0)),
          1,
        ),
      ])
    : Buffer.of(255)
  const data = message(prefix, section(6, mask), section(7, pack(present, bits)))
  return { data, expected: values.map((v) => 270 + v * (bits ? 0.5 : 1)) }
}

describe('GRIB2 regular latitude/longitude simple packing', () => {
  it('reads IEEE samples and derives projected steps relative to the first grid point', async () => {
    const prefix = make(0, 1, 5, 3, false).data.subarray(0, 143)
    const rep = section(5, Buffer.alloc(7))
    rep.writeUInt32BE(15, 5)
    rep.writeUInt16BE(4, 9)
    rep[11] = 1
    const payload = Buffer.alloc(15 * 4)
    for (let i = 0; i < 15; i++) payload.writeFloatBE(i - 6.5, i * 4)
    const field = () => message(prefix, rep, section(6, Buffer.of(255)), section(7, payload))
    expect(await read(await open(field()), 1, 1, 3, 2)).toEqual([-0.5, 0.5, 1.5, 4.5, 5.5, 6.5])
    prefix.writeUInt16BE(10, 37 + 12)
    prefix.writeUInt32BE(0, 37 + 38)
    prefix.writeUInt32BE(0, 37 + 42)
    prefix[37 + 59] = 128
    prefix.writeUInt32BE(1250, 37 + 64)
    prefix.writeUInt32BE(2500, 37 + 68)
    expect((await open(field())).descriptor.axes).toMatchObject([
      { unit: 'm', coordinates: { origin: 0, step: -1.25 } },
      { unit: 'm', coordinates: { origin: 0, step: -2.5 } },
    ])
  })

  it('decodes aligned complex groups and rejects inconsistent group lengths', async () => {
    const prefix = make(0, 1, 5, 3, false).data.subarray(0, 143)
    const rep = section(5, Buffer.alloc(42))
    rep.writeUInt32BE(15, 5)
    rep.writeUInt16BE(2, 9)
    rep[19] = 4
    rep[21] = 1
    rep.writeUInt32BE(2, 31)
    rep[35] = 1
    rep.writeUInt32BE(5, 37)
    rep.writeUInt32BE(10, 42)
    const field = () =>
      message(prefix, rep, section(6, Buffer.of(255)), section(7, Buffer.of(0x38, 0xaa, 0xaa)))
    expect(await read(await open(field()))).toEqual([4, 3, 4, 3, 4, 8, 9, 8, 9, 8, 9, 8, 9, 8, 9])
    rep.writeUInt32BE(11, 42)
    await expect(open(field())).rejects.toThrow(/group shape/)
  })

  it('preserves signed axis steps, pressure scale and forecast across a leap day', async () => {
    const ds = await open()
    expect(ds.descriptor).toMatchObject({
      sampleType: 'float64',
      noDataValue: NaN,
      components: [{ name: 'Temperature', unit: 'K' }],
      axes: [
        { id: 'longitude', unit: 'degrees_east', length: 5, coordinates: { origin: 4, step: -1 } },
        { id: 'latitude', unit: 'degrees_north', length: 3, coordinates: { origin: -1, step: 1 } },
      ],
      metadata: {
        grib2: {
          referenceTime: '2024-02-29T18:30:00.000Z',
          forecastTime: 6,
          forecastTimeUnit: 1,
          validTime: '2024-03-01T00:30:00.000Z',
          firstFixedSurface: { type: 100, unit: 'Pa', value: 85000 },
          secondFixedSurface: null,
          scanningMode: 208,
          bitsPerValue: 5,
          numberOfMissing: 2,
        },
      },
    })
    expect(await read(ds)).toEqual([
      270.5,
      NaN,
      271.5,
      272,
      272.5,
      273,
      273.5,
      274,
      274.5,
      275,
      NaN,
      276,
      276.5,
      277,
      277.5,
    ])
  })

  it('fetches the requested coded spans and maps the alternating row back to its grid positions', async () => {
    const { primary } = input()
    const spans: number[][] = []
    const doc = await registry.open({
      primary: {
        ...primary,
        source: {
          size: primary.source.size,
          read(offset, length) {
            spans.push([offset, length])
            return primary.source.read(offset, length)
          },
        },
      },
    })
    const ds = await doc.openDataset('field/0')
    spans.length = 0
    expect(await read(ds, 2, 0, 3, 2)).toEqual([271.5, 272, 272.5, 274, 274.5, 275])
    expect(spans).toEqual([
      [177, 3],
      [179, 3],
    ])
  })

  it('handles all sixteen regular scan modes with non-byte-aligned bitmap selections', async () => {
    for (let mode = 0; mode < 256; mode += 16) {
      const { data, expected } = make(mode, 9)
      const ds = await open(data)
      expect(await read(ds)).toEqual(expected)
      expect(await read(ds, 1, 1, 3, 2)).toEqual([
        ...expected.slice(6, 9),
        ...expected.slice(11, 14),
      ])
    }
  })

  it.each([0, 1, 5, 14, 24, 31, 32])(
    'reads %i-bit fields with and without a bitmap',
    async (bits) => {
      for (const masked of [true, false]) {
        const { data, expected } = make(0, bits, 5, 3, masked)
        const ds = await open(data)
        expect(await read(ds)).toEqual(expected)
        expect(await read(ds, 2, 2, 3, 1)).toEqual(expected.slice(12))
      }
    },
  )

  it('seeks into a large bitmap and applies both binary and decimal scale factors', async () => {
    const { data, expected } = make(0, 14, 145, 15)
    data.writeUInt16BE(0x8001, 143 + 17)
    const ds = await open(data)
    expect(await read(ds, 80, 13, 5, 1)).toEqual(expected.slice(1965, 1970).map((v) => v * 10))
  })

  it('scopes bitmap reuse to one message and indexes concatenated and zero-padded messages', async () => {
    const field = Buffer.from(fixture.subarray(109, 164))
    field[21] = 12
    const repeated = message(
      fixture.subarray(0, -4),
      field,
      section(6, Buffer.of(254)),
      fixture.subarray(172, -4),
    )
    const doc = await registry.open(input(Buffer.concat([fixture, Buffer.alloc(50), repeated])))
    expect(doc.datasets.map((d) => d.id)).toEqual(['field/0', 'field/1', 'field/2'])
    const ds = await doc.openDataset('field/2')
    expect(ds.descriptor.metadata).toMatchObject({
      grib2: { message: 1, bitmapIndicator: 254, forecastTime: 12 },
    })
    expect(await read(ds)).toEqual(await read(await doc.openDataset('field/0')))
    const bad = message(
      fixture.subarray(0, 164),
      section(6, Buffer.of(254)),
      fixture.subarray(172, -4),
    )
    await expect(open(Buffer.concat([fixture, bad]))).rejects.toThrow('earlier')
  })

  it('retains the ensemble identity and reads all-missing fields without data bytes', async () => {
    const head = Buffer.from(fixture.subarray(0, 143))
    head.writeUInt32BE(37, 109)
    head.writeUInt16BE(1, 109 + 7)
    const packing = Buffer.from(fixture.subarray(143, 164))
    packing.writeUInt32BE(0, 5)
    const ds = await open(
      message(
        head,
        Buffer.of(3, 5, 10),
        packing,
        section(6, Buffer.alloc(3)),
        section(7, Buffer.alloc(0)),
      ),
    )
    expect(ds.descriptor.metadata).toMatchObject({
      grib2: { numberOfMissing: 15, ensemble: { type: 3, perturbationNumber: 5, size: 10 } },
    })
    expect(await read(ds)).toEqual(Array(15).fill(NaN))
  })

  it.each([
    [15, 189, 'section 7'],
    [20, 2, 'section 1'],
    [31, 30, 'reference time'],
    [37 + 13, 1, 'regular latitude'],
    [37 + 9, 14, 'grid dimensions'],
    [37 + 71, 209, 'Staggered'],
    [37 + 71, 0, 'endpoints'],
    [109 + 8, 8, 'product definition length'],
    [109 + 8, 9, 'product template'],
    [109 + 17, 3, 'forecast time unit'],
    [143 + 10, 2, 'simple packing'],
    [143 + 19, 33, '32 bits'],
    [143 + 8, 14, 'packed count'],
    [171, 255, 'bitmap padding'],
    [185, 1, 'data padding'],
    [189, 1, 'end marker'],
  ] as const)('rejects malformed byte %i set to %i', async (offset, value, reason) => {
    await expect(open(patched(offset, value))).rejects.toThrow(reason)
  })

  it('excludes other editions and rejects unsafe lengths and appended data', async () => {
    await expect(grib2Reader.probe(input(patched(7, 1)))).resolves.toEqual({ confidence: 0 })
    await expect(grib2Reader.open(input(patched(8, 1)))).rejects.toThrow('message length')
    await expect(open(Buffer.concat([fixture, Buffer.alloc(3)]))).rejects.toThrow('record padding')
  })
})

describe('GRIB2 spatial differencing', () => {
  // ecCodes 2.50.2 independently packed and reread these fields. Both omit
  // group references but have nonzero residual widths and binary scaling.
  const expected = [22, 24, 27, 28, 23, 26, 29, 24, 25, 27, 22, 24, 23, 22, 27]
  const field = (order: number) =>
    readFileSync(`tests/fixtures/scientific-containers/order${order}.grib2`)
  it.each([1, 2])('reconstructs order %i across row boundaries and crops', async (order) => {
    const ds = await open(field(order))
    expect(ds.descriptor.metadata).toMatchObject({
      grib2: {
        dataRepresentationTemplateNumber: 3,
        orderOfSpatialDifferencing: order,
        numberOfMissing: 0,
      },
    })
    expect(await read(ds)).toEqual(expected)
    expect(await read(ds, 2, 1, 3, 2)).toEqual([24, 25, 27, 23, 22, 27])
  })
  it('uses the explicit interval end for a minimum, retaining the forecast lead', async () => {
    const ds = await open(field(1))
    expect(ds.descriptor.metadata).toMatchObject({
      grib2: {
        productDefinitionTemplateNumber: 8,
        forecastTime: 3,
        validTime: '2007-03-24T03:00:00.000Z',
        interval: { statisticalProcess: 3, duration: 12, durationUnit: 1 },
      },
    })
  })
  it.each([
    [109 + 36, 13, 'time'],
    [109 + 41, 2, 'one statistical time range'],
    [167 + 47, 3, 'spatial differencing descriptors'],
    [167 + 48, 0, 'spatial differencing descriptors'],
    [167 + 48, 5, 'spatial differencing descriptors'],
    [167 + 48, 4, 'group bit span'],
    [167 + 45, 14, 'group'],
    [167 + 35, 33, 'group shape'],
  ] as const)(
    'rejects malformed interval or group fields at %i (%i)',
    async (offset, value, reason) => {
      const data = field(1)
      data[offset] = value
      await expect(open(data)).rejects.toThrow(reason)
    },
  )
})
