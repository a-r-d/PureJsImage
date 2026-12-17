import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { vicarReader } from '../src/scientific/readers/vicar.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const sample = readFileSync('tests/fixtures/scientific-containers/multiband.vic')
const registry = new ScientificReaderRegistry([vicarReader])
const context = (source: ImageSource) => ({ primary: { id: 'image', name: 'raster.vic', source } })
const input = (bytes: Uint8Array) => context(new MemorySource(bytes))
const changed = (from: string, to: string) =>
  input(
    Buffer.concat([
      Buffer.from(
        sample.subarray(0, 250).toString('ascii').replace(from, to).trimEnd().padEnd(250),
      ),
      sample.subarray(250),
    ]),
  )
const selection: ScientificPlaneReadRequest = {
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'band', index: 1 }],
  x: 1,
  y: 1,
  width: 2,
  height: 2,
}
const read = async (ds: ScientificDataset, request = selection) => {
  const result: number[] = []
  for await (const b of ds.readPlane(request)) {
    const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let i = 0; i < view.byteLength; i += rasterSampleBytes(b.format.sampleType))
      result.push(readRasterSample(b.data, view, i, b.format.sampleType))
    b.release?.()
  }
  return result
}

describe('VICAR system labels and binary records', () => {
  it('reads a pixel-interleaved region with binary headers and one prefix byte per pixel', async () => {
    const calls: number[][] = []
    const doc = await registry.open(
      context({
        size: sample.length,
        async read(at, length) {
          calls.push([at, length])
          return sample.subarray(at, at + length)
        },
      }),
    )
    const ds = await doc.openDataset('image')
    expect(ds.descriptor.sampleType).toBe('int16')
    expect(ds.descriptor.axes.map((a) => [a.id, a.length])).toEqual([
      ['x', 4],
      ['y', 3],
      ['band', 2],
    ])
    expect(doc.metadata.vicar).toMatchObject({
      format: 'HALF',
      organization: 'BIP',
      byteOrder: 'HIGH',
      offset: 260,
      binaryHeaderRecords: 2,
      prefixBytes: 1,
    })
    expect(calls.every(([at]) => at === 0)).toBe(true)
    calls.length = 0
    expect(await read(ds)).toEqual([111, 112, 121, 122])
    expect(calls).toEqual([
      [288, 7],
      [308, 7],
    ])
    expect(
      await read(ds, { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'band', index: 0 }] }),
    ).toEqual([-1, 1, 2, 3, -11, 11, 12, 13, -21, 21, 22, 23])
  })
  it('distinguishes line interleaving from band-sequential records, skips binary prefixes and trailing labels', async () => {
    for (const org of ['BIL', 'BSQ']) {
      const header = `LBLSIZE=180 FORMAT='REAL' TYPE='IMAGE' ORG='${org}' NL=3 NS=4 NB=2 NBB=2 NLB=1 RECSIZE=18 EOL=1 REALFMT='RIEEE' TASK='PROCESS' NS=9`
      const pixels = Buffer.alloc(7 * 18, 255)
      for (let y = 0; y < 3; y++)
        for (let b = 0; b < 2; b++)
          for (let x = 0; x < 4; x++) {
            const record = org === 'BIL' ? y * 2 + b : b * 3 + y
            pixels.writeFloatLE(100 * b + 10 * y + x + 0.25, 18 * (1 + record) + 2 + 4 * x)
          }
      const bytes = Buffer.concat([
        Buffer.from(header.padEnd(180)),
        pixels,
        Buffer.from("LBLSIZE=36 NS=23 TASK='CROP'".padEnd(36)),
      ])
      const doc = await registry.open(input(bytes))
      expect(doc.metadata.vicar).toMatchObject({
        eolBytes: 36,
        organization: org,
        byteOrder: 'RIEEE',
      })
      const ds = await doc.openDataset('image')
      expect(ds.descriptor.sampleType).toBe('float32')
      expect(await read(ds)).toEqual([111.25, 112.25, 121.25, 122.25])
      await expect(registry.open(input(bytes.subarray(0, -2)))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
  })
  it('returns unsigned bytes and preserves signed integers and IEEE doubles', async () => {
    const cases = [
      [
        'COMP',
        8,
        "REALFMT='VAX'",
        Buffer.from('8040000020c100000000000000400000', 'hex'),
        'float32',
        [1, -2.5, 0, 0.5],
      ],
      [
        'DOUB',
        8,
        "REALFMT='VAX'",
        Buffer.from('804000000000000020c1000000000000', 'hex'),
        'float64',
        [1, -2.5],
      ],
      ['BYTE', 1, '', Buffer.from([9, 209]), 'uint8', [9, 209]],
      [
        'FULL',
        4,
        "INTFMT='LOW'",
        Buffer.from('00000080ffff007f', 'hex'),
        'int32',
        [-2147483648, 2130771967],
      ],
      [
        'DOUB',
        8,
        "REALFMT='IEEE'",
        Buffer.from('3ff0000000000000c004000000000000', 'hex'),
        'float64',
        [1, -2.5],
      ],
    ] as const
    for (const [format, size, order, pixels, type, values] of cases) {
      const label = `LBLSIZE=128 FORMAT='${format}' NL=1 NS=2 RECSIZE=${size * 2} ${order}`
      const doc = await registry.open(
        input(Buffer.concat([Buffer.from(label.padEnd(128)), pixels])),
      )
      const ds = await doc.openDataset('image')
      expect(ds.descriptor.axes).toHaveLength(2)
      expect(ds.descriptor.sampleType).toBe(type)
      expect(await read(ds, { displayAxes: ['x', 'y'], fixedIndices: [] })).toEqual(values)
    }
  })
  it('rejects ambiguous organization, VAX integers, compression and unsupported types', async () => {
    for (const source of [
      changed("ORG='BIP'", ''),
      changed("'BIP'", "'BAD'"),
      changed("'HIGH'", "'VAX'"),
      changed("'NONE'", "'BASIC'"),
      changed("'HALF'", "'TEXT'"),
    ])
      await expect(registry.open(source)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
  it('rejects contradictory system fields, incomplete records and oversized labels', async () => {
    for (const source of [
      changed("'HALF'", "'COMP'"),
      changed('N1=2', 'N1=3'),
      changed('NL=3', 'NL=3 NL=4'),
      changed('NBB=1', 'NBB=2'),
      changed('NLB=2', 'NLB=3'),
      changed('NLB=2', 'NLB=-1'),
      changed('EOL=0', 'EOL=1'),
      input(sample.subarray(0, -1)),
    ])
      await expect(registry.open(source)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      registry.open(
        context({
          size: 4200000,
          async read(_at, length) {
            if (length !== 64) throw Error('Unbounded VICAR header read')
            return Buffer.from('LBLSIZE=4200000 '.padEnd(length))
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect((await vicarReader.probe(input(Buffer.from('PDS_VERSION_ID = PDS3')))).confidence).toBe(
      0,
    )
  })
})
