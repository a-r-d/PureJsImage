import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { dvReader } from '../src/scientific/readers/dv.ts'
import { mrcReader } from '../src/scientific/readers/mrc.ts'
import { MemorySource } from '../src/source.ts'

// Synthetic 4 × 3, three Z sections, two wavelengths and two time points.
// WZT and ZWT store eight integers then 32 floats per section and 128 bytes
// of nonzero padding. ZTW retains record sizes but no extended header.
const fixture = (file = 'stack.dv') => readFileSync(`tests/fixtures/scientific-containers/${file}`)
const context = (bytes: Uint8Array) => ({
  primary: { id: 'input', source: new MemorySource(bytes) },
})
const registry = new ScientificReaderRegistry([mrcReader, dvReader])
const crop = async (dataset: ScientificDataset, channel: number, z: number, time: number) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [
      { axisId: 'channel', index: channel },
      { axisId: 'z', index: z },
      { axisId: 'time', index: time },
    ],
    x: 1,
    y: 1,
    width: 2,
    height: 2,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y++) {
      const row = y * block.stride
      for (let x = 0; x < block.width; x++) {
        const type = block.format.sampleType
        values.push(
          type === 'uint8'
            ? view.getUint8(row + x)
            : type === 'int16'
              ? view.getInt16(row + x * 2)
              : type === 'uint16'
                ? view.getUint16(row + x * 2)
                : view.getFloat32(row + x * 4),
        )
      }
    }
    block.release?.()
  }
  return values
}

describe('DeltaVision DV', () => {
  it.each([
    ['stack.dv', 'WZT', 'uint16'],
    ['stack-be.dv', 'ZTW', 'int16'],
    ['stack-float.dv', 'ZWT', 'float32'],
  ])('maps every wavelength, depth and time for %s', async (file, sequence, type) => {
    const doc = await registry.open(context(fixture(file)))
    expect(doc.reader.id).toBe('purejsimage/dv')
    expect(doc.metadata.imageSequence).toBe(sequence)
    const dataset = await doc.openDataset('image-0')
    expect(dataset.descriptor.sampleType).toBe(type)
    expect(dataset.descriptor.axes.map((a) => a.length)).toEqual([4, 3, 3, 2, 2])
    for (let c = 0; c < 2; c++)
      for (let z = 0; z < 3; z++)
        for (let t = 0; t < 2; t++) {
          const base = t * 1000 + z * 100 + c * 10
          const expected = [5, 6, 9, 10].map((n) =>
            type === 'float32' ? base + n + 0.25 : type === 'int16' ? -(base + n) : base + n,
          )
          expect(await crop(dataset, c, z, t)).toEqual(expected)
        }
  })
  it('distinguishes a DV header from an MRC MAP signature or a suffix alone', async () => {
    const bytes = fixture()
    bytes.write('MAP ', 208)
    expect((await dvReader.probe(context(bytes))).confidence).toBe(0)
    const empty = new Uint8Array(1024)
    expect(
      (await dvReader.probe({ primary: { ...context(empty).primary, name: 'empty.dv' } }))
        .confidence,
    ).toBe(0)
    await expect(dvReader.open(context(bytes))).rejects.toThrow('header')
  })
  it('preserves descending Z coordinates, negative timestamps and wavelength calibration', async () => {
    const doc = await dvReader.open(context(fixture()))
    const { axes, metadata } = (await doc.openDataset('image-0')).descriptor
    expect(axes).toMatchObject([
      { id: 'x', unit: 'µm', coordinates: { step: 0.125 } },
      { id: 'y', unit: 'µm', coordinates: { step: 0.25 } },
      { id: 'z', unit: 'µm', coordinates: { type: 'lookup', values: [5, 4.5, 4] } },
      {
        id: 'channel',
        entries: [
          { spectral: { center: 525, unit: 'nm' } },
          { spectral: { center: 632, unit: 'nm' } },
        ],
      },
      { id: 'time', unit: 's', coordinates: { type: 'lookup', values: [-0.125, 1.625] } },
    ])
    expect(metadata).toMatchObject({
      sectionStrides: { z: 2, channel: 1, time: 6 },
      extendedBytes: 2048,
      extended: {
        exposureSeconds: [0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.25, 0.5],
        excitationNm: [480, 580, 480, 580, 480, 580, 480, 580, 480, 580, 480, 580],
      },
    })
  })
  it('keeps conflicting clocks per section and falls back to relative Z spacing', async () => {
    const bytes = fixture()
    bytes.writeFloatLE(9, 1024 + 160 + 32 + 4)
    bytes.writeFloatLE(7, 1024 + 160 + 32 + 16)
    const dataset = await (await dvReader.open(context(bytes))).openDataset('image-0')
    expect(dataset.descriptor.axes[2]?.coordinates).toEqual({
      type: 'linear',
      step: 0.5,
      origin: 0,
    })
    expect(dataset.descriptor.axes[4]?.coordinates).toEqual({ type: 'index' })
    expect(dataset.descriptor.metadata?.extended).toMatchObject({
      elapsedSeconds: expect.arrayContaining([9]),
      stageZUm: expect.arrayContaining([7]),
    })
  })
  it('skips padded bytes and reads only the requested row ranges', async () => {
    const bytes = fixture()
    const reads: number[][] = []
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        reads.push([offset, length])
        return bytes.subarray(offset, offset + length)
      },
    }
    const doc = await dvReader.open({ primary: { id: 'dv', source } })
    expect(reads).toEqual([
      [0, 1024],
      [1024, 1920],
    ])
    const data = await doc.openDataset('image-0')
    expect(await crop(data, 1, 2, 0)).toEqual([215, 216, 219, 220])
    const start = 1024 + 2048 + 5 * 24
    expect(reads.slice(2)).toEqual([
      [start + 10, 4],
      [start + 18, 4],
    ])
  })
  it('reads unsigned byte mode without a sign change', async () => {
    const bytes = fixture('stack-be.dv').subarray(0, 1024 + 12 * 12)
    bytes.writeInt32BE(0, 12)
    bytes.fill(251, 1024)
    const data = await (await dvReader.open(context(bytes))).openDataset('image-0')
    expect(await crop(data, 0, 0, 0)).toEqual([251, 251, 251, 251])
  })
  it('rejects invalid dimensions, unsupported sequences, complex data and malformed extended fields', async () => {
    for (const [offset, value] of [
      [0, 0],
      [8, 11],
      [12, 3],
      [64, 2],
      [92, -4],
      [92, 512],
      [128, -1],
      [130, 500],
      [180, 0],
      [182, 3],
      [196, 6],
    ] as const) {
      const bytes = fixture()
      if (offset < 128) bytes.writeInt32LE(value, offset)
      else bytes.writeInt16LE(value, offset)
      await expect(dvReader.open(context(bytes))).rejects.toThrow()
    }
    const bytes = fixture()
    await expect(dvReader.open(context(bytes.subarray(0, -1)))).rejects.toThrow('truncated')
    bytes.writeFloatLE(Number.NaN, 1024 + 32 + 4)
    await expect(dvReader.open(context(bytes))).rejects.toThrow('extended value')
    await expect(
      dvReader.open({ ...context(bytes), signal: AbortSignal.abort() }),
    ).rejects.toThrow()
  })
})
