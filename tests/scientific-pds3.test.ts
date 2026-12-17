import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createPds3Reader, pds3Reader } from '../src/scientific/readers/pds3.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const label = readFileSync('tests/fixtures/scientific-containers/lunar.lbl', 'utf8')
const bytes = readFileSync('tests/fixtures/scientific-containers/lunar.img')
const raw = new ScientificReaderRegistry([pds3Reader])
const physical = new ScientificReaderRegistry([createPds3Reader({ values: 'physical' })])
const context = (
  text = label,
  source: ImageSource = new MemorySource(bytes),
): ScientificOpenContext => ({
  primary: {
    id: 'header',
    name: 'images/lunar.lbl',
    source: new MemorySource(new TextEncoder().encode(text)),
  },
  companions: {
    async resolve(request) {
      if (request.kind === 'relative-name' && request.name === 'images/lunar.img')
        return { id: 'pixels', source }
      return undefined
    },
  },
})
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

describe('NASA PDS3 image objects', () => {
  it('resolves a detached one-based record pointer, odd line prefixes and suffixes', async () => {
    const calls: number[][] = []
    const doc = await raw.open(
      context(label, {
        size: bytes.length,
        async read(at, length) {
          calls.push([at, length])
          return bytes.subarray(at, at + length)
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
    expect(ds.descriptor.noDataValue).toBe(-32768)
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['header', 'pixels'])
    expect(doc.metadata.pds3).toMatchObject({
      targetName: 'MOON',
      offset: 12,
      filename: 'lunar.img',
      linePrefixBytes: 3,
      lineSuffixBytes: 1,
      unit: 'METER',
      values: 'raw',
    })
    expect(calls).toEqual([])
    expect(await read(ds)).toEqual([111, 112, 121, 122])
    expect(calls).toEqual([
      [65, 4],
      [77, 4],
    ])
    expect(
      await read(ds, { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'band', index: 0 }] }),
    ).toEqual([-32768, 1, 2, 3, 10, 11, 12, 13, 20, 21, 22, 23])
  })
  it('honors explicit byte pointers and masks before applying the declared scale and offset', async () => {
    const text = label
      .replace('", 2)', '",\n13 <BYTES>)')
      .replace('MISSING_CONSTANT = -32768', 'MISSING_CONSTANT = -32768\n VALID_MAXIMUM = 121')
    const doc = await physical.open(context(text))
    const ds = await doc.openDataset('image')
    expect(ds.descriptor.components[0]?.unit).toBe('METER')
    expect(ds.descriptor.sampleType).toBe('float64')
    expect(ds.descriptor.noDataValue).toBeNaN()
    expect(await read(ds)).toEqual([-4.5, -4, 0.5, Number.NaN])
    expect(await read(ds, { ...selection, x: 0, y: 0 })).toEqual([Number.NaN, -9.5, -5, -4.5])
  })
  it('reads attached ODL3 labels without taking IMAGE fields from descriptions or tables', async () => {
    const text = label
      .replace('PDS_VERSION_ID = PDS3', 'ODL_VERSION_ID = ODL3')
      .replace('("lunar.img", 2)', '1025 <BYTES>')
      .replace(
        'OBJECT = IMAGE',
        'DESCRIPTION = "First line\nEND\nLINES = 99"\n/* END */\nOBJECT = TABLE\n LINES = 123\nEND_OBJECT\nOBJECT = IMAGE',
      )
    const source = new MemorySource(
      Buffer.concat([Buffer.from(text.padEnd(1024)), bytes.subarray(12)]),
    )
    const doc = await raw.open({ primary: { id: 'body', source, name: 'probe.IMG' } })
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['body'])
    expect(doc.metadata.pds3).toMatchObject({ filename: null, offset: 1024 })
    expect(await read(await doc.openDataset('image'))).toEqual([111, 112, 121, 122])
  })
  it('supports line and sample interleaving, IEEE samples and nested file labels', async () => {
    for (const storage of ['LINE_INTERLEAVED', 'SAMPLE_INTERLEAVED']) {
      const data = Buffer.alloc(3 * 36, 255)
      for (let b = 0; b < 2; b++)
        for (let y = 0; y < 3; y++)
          for (let x = 0; x < 4; x++) {
            const index = storage === 'LINE_INTERLEAVED' ? 4 * b + x : 2 * x + b
            data.writeFloatBE(b * 100 + y * 10 + x + 0.25, 36 * y + 3 + index * 4)
          }
      const text = label
        .replace('RECORD_BYTES = 12', 'OBJECT = UNCOMPRESSED_FILE\nRECORD_BYTES = 36')
        .replace('("lunar.img", 2)', '"lunar.img"')
        .replace('BAND_SEQUENTIAL', storage)
        .replace('LSB_INTEGER', 'IEEE_REAL')
        .replace('SAMPLE_BITS = 16', 'SAMPLE_BITS = 32')
        .replace('\nEND\n', '\nEND_OBJECT\nEND\n')
      const ds = await (await raw.open(context(text, new MemorySource(data)))).openDataset('image')
      expect(await read(ds)).toEqual([111.25, 112.25, 121.25, 122.25])
    }
  })
  it('keeps a single-band image two-dimensional and supports big-endian unsigned samples', async () => {
    const text = label
      .replace('BANDS = 2', 'BANDS = 1')
      .replace('LSB_INTEGER', 'MSB_UNSIGNED_INTEGER')
      .replace('  MISSING_CONSTANT = -32768\n', '')
    const ds = await (await raw.open(context(text))).openDataset('image')
    expect(ds.descriptor.sampleType).toBe('uint16')
    expect(ds.descriptor.axes).toHaveLength(2)
    expect(await read(ds, { ...selection, fixedIndices: [] })).toEqual([2816, 3072, 5376, 5632])
  })
  it('rejects path traversal, absent payloads, label overlap and invalid pointers', async () => {
    for (const pointer of [
      '"../lunar.img"',
      '"/lunar.img"',
      '"wrong.img"',
      '0',
      '1',
      '("lunar.img",0 <BYTES>)',
      '("lunar.img", 2 <SECTORS>)',
    ])
      await expect(
        raw.open(context(label.replace('("lunar.img", 2)', pointer))),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      raw.open(context(label, new MemorySource(bytes.subarray(0, -1)))),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      raw.open(context(label.replace('", 2)', '", 9007199254740991)'))),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it('rejects malformed labels, duplicate layout fields and unsupported encoding', async () => {
    for (const text of [
      label.replace('\nEND\n', '\n'),
      label.replace('LINES = 3', 'LINES = 3\n LINES = 2'),
      label.replace('END_OBJECT = IMAGE', 'END_GROUP'),
      label.replace('OFFSET = -60', 'OFFSET = NaN'),
    ])
      await expect(raw.open(context(text))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    for (const text of [
      label.replace('FIXED_LENGTH', 'VARIABLE_LENGTH'),
      label.replace('LSB_INTEGER', 'VAX_REAL'),
      label.replace('LINES = 3', 'LINES = 3\n ENCODING_TYPE = JPEG'),
    ])
      await expect(raw.open(context(text))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    expect((await pds3Reader.probe(context('Object = IsisCube'))).confidence).toBe(0)
  })
})
