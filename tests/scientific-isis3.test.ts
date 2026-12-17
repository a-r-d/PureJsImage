import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createIsis3Reader, isis3Reader } from '../src/scientific/readers/isis3.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/scientific-containers/surface.cub')
const label = bytes.subarray(0, 4096).toString('ascii').trimEnd()
const raw = new ScientificReaderRegistry([isis3Reader])
const physical = new ScientificReaderRegistry([createIsis3Reader({ values: 'physical' })])
const context = (source: ImageSource) => ({ primary: { id: 'cube', name: 'surface.cub', source } })
const input = (text = label) =>
  context(
    new MemorySource(Buffer.concat([Buffer.from(`${text}\n`.padEnd(4096)), bytes.subarray(4096)])),
  )
const selection: ScientificPlaneReadRequest = {
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'band', index: 1 }],
  x: 1,
  y: 1,
  width: 2,
  height: 2,
}
const full: ScientificPlaneReadRequest = { displayAxes: ['x', 'y'], fixedIndices: [] }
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

const detached = (type: string, count: number, payload: Uint8Array): ScientificOpenContext => {
  const text = `Object = IsisCube
  Object = Core
    # Skip this comment, but keep the hash in hexadecimal values
    ^Core = payload.cub
    StartByte = 3
    Format = BandSequential
    Group = Dimensions
      Samples = ${count}
      Lines = 1
      Bands = 1
    End_Group
    Group = Pixels
      Type = ${type}
      ByteOrder = Msb
      Base = 5
      Multiplier = 2
    End_Group
  End_Object
End_Object
Object = History
  OriginalValue = 16#FF7FFFFB#
  ^History = unused
End_Object
End`
  return {
    primary: {
      name: 'mars/mapped.lbl',
      id: 'label',
      source: new MemorySource(new TextEncoder().encode(text)),
    },
    companions: {
      async resolve(r) {
        if (r.kind !== 'relative-name' || r.name !== 'mars/payload.cub')
          throw Error('Unexpected companion')
        return { id: 'body', source: new MemorySource(Buffer.concat([Buffer.from('xy'), payload])) }
      },
    },
  }
}

describe('USGS ISIS3 core images', () => {
  it('reads only the intersecting tile rows across both boundaries and skips padded cells', async () => {
    const calls: number[][] = []
    const doc = await raw.open(
      context({
        size: bytes.length,
        async read(at, length) {
          calls.push([at, length])
          return bytes.subarray(at, at + length)
        },
      }),
    )
    expect(doc.datasets.map((d) => [d.id, d.descriptor.sampleType])).toEqual([
      ['image', 'int16'],
      ['special', 'uint8'],
    ])
    const ds = await doc.openDataset('image')
    expect(ds.descriptor.axes).toMatchObject([
      { id: 'x', length: 5, unit: 'm', coordinates: { type: 'linear', origin: 101, step: 2 } },
      { id: 'y', length: 3, unit: 'm', coordinates: { type: 'linear', origin: 199, step: -2 } },
      { id: 'band', length: 2 },
    ])
    expect(ds.descriptor.noDataValue).toBe(-32768)
    expect(doc.metadata.isis3).toMatchObject({
      tileWidth: 2,
      tileHeight: 2,
      offset: 4096,
      mapping: { targetName: 'Mars', projectionName: 'Equirectangular' },
    })
    expect(calls.every(([at, length]) => at === 0 && length === 4096)).toBe(true)
    calls.length = 0
    expect(await read(ds)).toEqual([111, 112, 121, 122])
    expect(calls).toEqual([
      [4150, 2],
      [4156, 2],
      [4170, 2],
      [4176, 2],
    ])
    expect(await read(ds, { ...full, fixedIndices: selection.fixedIndices })).toEqual([
      100, 101, 102, 103, 104, 110, 111, 112, 113, 114, 120, 121, 122, 123, 124,
    ])
  })
  it('keeps each signed special class accessible alongside raw and scaled values', async () => {
    const source = input()
    const first = {
      ...selection,
      fixedIndices: [{ axisId: 'band', index: 0 }],
      x: 0,
      y: 0,
      width: 5,
    }
    const stored = await raw.open(source)
    const converted = await physical.open(source)
    expect(await read(await stored.openDataset('image'), first)).toEqual([
      -32768, -32767, -32766, -32765, -32764, 10, 11, 12, 13, 14,
    ])
    const image = await converted.openDataset('image')
    expect(image.descriptor.sampleType).toBe('float64')
    expect(image.descriptor.noDataValue).toBeNaN()
    expect(await read(image, first)).toEqual([NaN, NaN, NaN, NaN, NaN, 3, 3.5, 4, 4.5, 5])
    expect(await read(image)).toEqual([53.5, 54, 58.5, 59])
    for (const doc of [stored, converted]) {
      const special = await doc.openDataset('special')
      expect(special.descriptor.metadata?.isis3).toMatchObject({
        values: 'special',
        specialPixels: [
          { code: 1, name: 'null' },
          { code: 2, name: 'lowRepresentationSaturation' },
          { code: 3, name: 'lowInstrumentSaturation' },
          { code: 4, name: 'highInstrumentSaturation' },
          { code: 5, name: 'highRepresentationSaturation' },
        ],
      })
      expect(await read(special, first)).toEqual([1, 2, 3, 4, 5, 0, 0, 0, 0, 0])
    }
  })
  it('resolves a detached band-sequential core and reports collapsed byte categories', async () => {
    const doc = await physical.open(detached('UnsignedByte', 5, Uint8Array.of(0, 1, 129, 254, 255)))
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['body', 'label'])
    expect(doc.metadata.isis3).toMatchObject({
      specialPixels: [{ name: 'nullOrLowSaturation' }, { name: 'highSaturation' }],
    })
    expect(await read(await doc.openDataset('image'), full)).toEqual([NaN, 7, 263, 513, NaN])
    expect(await read(await doc.openDataset('special'), full)).toEqual([1, 0, 0, 0, 2])
  })
  it('classifies unsigned words and exact IEEE float bit patterns before applying the multiplier', async () => {
    for (const [type, hex] of [
      ['UnsignedWord', '000000010002fffeffff0008'],
      ['Real', 'ff7ffffbff7ffffcff7ffffdff7ffffeff7fffff41000000'],
    ] as const) {
      const doc = await physical.open(detached(type, 6, Buffer.from(hex, 'hex')))
      expect(await read(await doc.openDataset('image'), full)).toEqual([
        NaN,
        NaN,
        NaN,
        NaN,
        NaN,
        21,
      ])
      expect(await read(await doc.openDataset('special'), full)).toEqual([1, 2, 3, 4, 5, 0])
    }
  })
  it('rejects incomplete, overlapping, ambiguous or malformed cube labels', async () => {
    for (const source of [
      context(new MemorySource(bytes.subarray(0, -1))),
      input(label.replace('4097', '8')),
      input(label.replace('TileSamples = 2', 'TileSamples = 0')),
      input(label.replace('Base = -2', 'Base = -2\n Base = 0')),
      input(label.replace('Group = Pixels', 'Group = Dimensions')),
      input(label.replace('PixelResolution = 2', 'PixelResolution = -1')),
      input(label.replace('StartByte = 4097', 'StartByte = 1\n ^Core = ../payload.cub')),
    ])
      await expect(raw.open(source)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      raw.open(input(label.replace('TileSamples = 2', 'TileSamples = 9007199254740991'))),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it('fails explicitly on external GeoTIFF, unknown byte order and unsupported types', async () => {
    for (const text of [
      label.replace('Format = Tile', 'Format = GeoTIFF'),
      label.replace('Lsb', 'Middle'),
      label.replace('SignedWord', 'Complex'),
    ])
      await expect(raw.open(input(text))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    expect((await isis3Reader.probe(input('PDS_VERSION_ID = PDS3'))).confidence).toBe(0)
  })
})
