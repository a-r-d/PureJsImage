import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { matReader } from '../src/scientific/readers/mat.ts'
import { mat5Reader } from '../src/scientific/readers/mat5.ts'
import { MemorySource } from '../src/source.ts'

const fixture = (file = 'level5.mat') =>
  readFileSync(`tests/fixtures/scientific-containers/${file}`)
const context = (bytes: Uint8Array) => ({
  primary: { id: 'input', name: 'image.mat', source: new MemorySource(bytes) },
})
const open = (bytes: Uint8Array) => mat5Reader.open(context(bytes))
const tracked = async (bytes: Uint8Array) => {
  const reads: number[][] = []
  const source = new MemorySource(bytes)
  const doc = await mat5Reader.open({
    primary: {
      id: 'input',
      source: {
        size: source.size,
        async read(offset, length, options) {
          reads.push([offset, length])
          return source.read(offset, length, options)
        },
      },
    },
  })
  return { doc, reads }
}
const plane = async (dataset: ScientificDataset, signal?: AbortSignal) => {
  const values: number[] = []
  for await (const b of dataset.readPlane({
    displayAxes: ['column', 'row'],
    fixedIndices: [{ axisId: 'dim3', index: 1 }],
    x: 1,
    y: 1,
    width: 2,
    height: 2,
    ...(signal ? { signal } : {}),
  })) {
    expect([b.x, b.y, b.width, b.height, b.stride]).toEqual([1, 1, 2, 2, 4])
    const v = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let i = 0; i < 4; i++) values.push(v.getUint16(2 * i))
    b.release?.()
  }
  return values
}

// Level 5 sometimes encodes a double matrix using a smaller integer storage
// type. This big-endian example also puts its one-byte name in the tag.
const bigEndian = () => {
  const data = Buffer.alloc(192)
  data.write('MATLAB 5.0 MAT-file')
  data.writeUInt16BE(0x100, 124)
  data.write('MI', 126)
  const words = [14, 56, 6, 8, 6, 0, 5, 8, 2, 3, 0x10001, 0x41000000, 2, 6]
  for (const [i, value] of words.entries()) data.writeUInt32BE(value, 128 + 4 * i)
  data.set([1, 2, 3, 4, 5, 6], 184)
  return data
}

const compressed = (inner: Uint8Array) => {
  const payload = deflateSync(inner)
  const tag = Buffer.alloc(8)
  tag.writeUInt32LE(15, 0)
  tag.writeUInt32LE(payload.length, 4)
  return Buffer.concat([fixture().subarray(0, 128), tag, payload])
}

describe('MATLAB Level 5', () => {
  it('uses the version and byte order to separate Level 5 and HDF5 v7.3 files', async () => {
    const registry = new ScientificReaderRegistry([matReader, mat5Reader])
    for (const file of ['level5.mat', 'zlib5.mat'])
      await expect(registry.detect(context(fixture(file)))).resolves.toMatchObject({
        reader: { id: 'purejsimage/mat5' },
      })
    await expect(registry.detect(context(fixture('matrix.mat')))).resolves.toMatchObject({
      reader: { id: 'purejsimage/mat' },
    })
    const bytes = fixture()
    bytes.writeUInt16LE(0x200, 124)
    await expect(mat5Reader.probe(context(bytes))).resolves.toEqual({ confidence: 0 })
    bytes.writeUInt16LE(0x100, 124)
    bytes.write('II', 126)
    await expect(mat5Reader.probe(context(bytes))).resolves.toEqual({ confidence: 0 })
  })
  for (const file of ['level5.mat', 'zlib5.mat']) {
    it(`keeps dense real variables and native precision from SciPy ${file}`, async () => {
      const { doc, reads } = await tracked(fixture(file))
      expect(doc.datasets.map(({ id, descriptor }) => [id, descriptor.sampleType])).toEqual([
        ['A', 'uint16'],
        ['profile', 'float32'],
        ['offset', 'uint64'],
      ])
      const a = await doc.openDataset('A')
      expect(a.descriptor.axes.map((axis) => [axis.id, axis.length])).toEqual([
        ['row', 3],
        ['column', 4],
        ['dim3', 2],
      ])
      reads.length = 0
      expect(await plane(a)).toEqual([106, 107, 110, 111])
      expect(reads).toEqual(
        file === 'level5.mat'
          ? [
              [224, 4],
              [230, 4],
            ]
          : [[136, 78]],
      )
      await expect(plane(a, AbortSignal.abort(new Error('stop')))).rejects.toThrow('stop')
      const offset = await doc.openDataset('offset')
      for await (const b of offset.readPlane({
        displayAxes: ['column', 'row'],
        fixedIndices: [],
      })) {
        expect(new DataView(b.data.buffer, b.data.byteOffset).getBigUint64(0)).toBe(
          9007199254740993n,
        )
        b.release?.()
      }
      const profile = await doc.openDataset('profile')
      const series = profile.readSeries?.({
        axisId: 'column',
        fixedIndices: [{ axisId: 'row', index: 0 }],
      })
      if (!series) throw new Error('MAT series is missing')
      for await (const part of series) {
        const data = new DataView(part.data.buffer, part.data.byteOffset)
        expect([data.getFloat32(0), data.getFloat32(4), data.getFloat32(8)]).toEqual([-2, 0.5, 100])
        part.release?.()
      }
    })
  }
  it('restores MATLAB double precision from compact integer storage in a big-endian file', async () => {
    const doc = await open(bigEndian())
    const dataset = await doc.openDataset('A')
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'float64',
      metadata: { matlab: { class: 'double', storage: 'uint8' } },
    })
    const values: number[] = []
    for await (const b of dataset.readPlane({ displayAxes: ['column', 'row'], fixedIndices: [] })) {
      const data = new DataView(b.data.buffer, b.data.byteOffset)
      for (let i = 0; i < 6; i++) values.push(data.getFloat64(i * 8))
      b.release?.()
    }
    expect(values).toEqual([1, 3, 5, 2, 4, 6])
  })
  it('accepts a row-first request and strided series along the third axis', async () => {
    const dataset = await (await open(fixture())).openDataset('A')
    const values: number[] = []
    for await (const b of dataset.readPlane({
      displayAxes: ['row', 'column'],
      fixedIndices: [{ axisId: 'dim3', index: 0 }],
      height: 2,
    })) {
      const data = new DataView(b.data.buffer, b.data.byteOffset)
      for (let i = 0; i < 6; i++) values.push(data.getUint16(i * 2))
      b.release?.()
    }
    expect(values).toEqual([1, 5, 9, 2, 6, 10])
    const series = dataset.readSeries?.({
      axisId: 'dim3',
      fixedIndices: [
        { axisId: 'row', index: 1 },
        { axisId: 'column', index: 2 },
      ],
    })
    if (!series) throw new Error('MAT series is missing')
    for await (const part of series) {
      const view = new DataView(part.data.buffer, part.data.byteOffset)
      expect([view.getUint16(0), view.getUint16(2)]).toEqual([7, 107])
      part.release?.()
    }
  })
  it('lists a large compressed matrix from its prefix and transposes bounded column blocks', async () => {
    const raw = Buffer.alloc(64 + 2 * 256 * 256)
    fixture().copy(raw, 0, 128, 192)
    raw.writeUInt32LE(raw.length - 8, 4)
    raw.writeUInt32LE(256, 32)
    raw.writeUInt32LE(256, 36)
    raw.writeUInt32LE(1, 40)
    raw.writeUInt32LE(2 * 256 * 256, 60)
    for (let i = 0; i < 256 * 256; i++) raw.writeUInt16LE(i, 64 + 2 * i)
    const bytes = compressed(raw)
    const { doc, reads } = await tracked(bytes)
    expect(reads.reduce((sum, [, n]) => sum + (n ?? 0), 0)).toBeLessThan(bytes.length)
    const dataset = await doc.openDataset('A')
    const starts: number[] = []
    for await (const block of dataset.readPlane({
      displayAxes: ['column', 'row'],
      fixedIndices: [],
      x: 190,
      y: 253,
      width: 66,
      height: 3,
    })) {
      starts.push(block.x)
      const data = new DataView(block.data.buffer, block.data.byteOffset)
      expect(data.getUint16(0)).toBe(256 * block.x + 253)
      expect(data.getUint16(data.byteLength - 2)).toBe(256 * (block.x + block.width) - 1)
      block.release?.()
    }
    expect(starts).toEqual([190, 222, 254])
  })
  it('rejects incomplete or invalid matrix layouts, duplicate names and unsupported variables', async () => {
    for (const [offset, value] of [
      [132, 5000],
      [160, 99],
      [164, 0xffffffff],
      [176, 0x50001],
      [188, 8],
    ] as const) {
      const data = fixture()
      data.writeUInt32LE(value, offset)
      await expect(open(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(open(Buffer.concat([fixture(), fixture().subarray(128, 240)]))).rejects.toThrow(
      'Duplicate dataset A',
    )
    await expect(
      open(Buffer.concat([fixture().subarray(0, 128), fixture().subarray(392)])),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
  it('rejects corrupt zlib members and inconsistent compressed sizes', async () => {
    const bytes = fixture('zlib5.mat')
    bytes[136] = 0
    await expect(open(bytes)).rejects.toThrow('zlib')
    await expect(open(compressed(fixture().subarray(128, 230)))).rejects.toThrow('size mismatch')
    await expect(open(compressed(fixture().subarray(128, 246)))).rejects.toThrow('size mismatch')
    const oversized = fixture().subarray(128, 240)
    oversized.writeUInt32LE(64 * 1024 * 1024, 4)
    await expect(open(compressed(oversized))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
