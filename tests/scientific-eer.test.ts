import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createEerReader, type EerReaderOptions, eerReader } from '../src/scientific/readers/eer.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { HostileSource } from './hostile-source.ts'

// A little-endian BigTIFF, 32 × 10 detector, two strips in each of three
// frames. The 4× locations were checked with imagecodecs.eer_decode.
const fixture = readFileSync('tests/fixtures/scientific-containers/falcon.eer')
const input = (data: Uint8Array = fixture) => ({
  primary: { id: 'detector', name: 'movie.eer', source: new HostileSource(data) },
})
const open = async (options: EerReaderOptions = {}, bytes: Uint8Array = fixture) => {
  const reader = createEerReader(options)
  return (await reader.open(input(bytes))).openDataset('events')
}

const plane = async (ds: ScientificDataset, group: number, x = 0, y = 0, width = 4, height = 2) => {
  const data = new Array<number>(width * height)
  for await (const b of ds.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'group', index: group }],
    x,
    y,
    width,
    height,
  })) {
    const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.length)
    for (let j = 0; j < b.height; j++)
      for (let i = 0; i < b.width; i++)
        data[(b.y - y + j) * width + b.x - x + i] = view.getUint16(j * b.stride + i * 2)
    b.release?.()
  }
  return data
}

const classic = () => {
  // Big-endian classic TIFF framing, still an LSB-first event stream.
  const entries = [
    [256, 8],
    [257, 3],
    [259, 65001],
    [262, 1],
    [273, 8],
    [278, 3],
    [279, 3],
  ]
  const b = Buffer.alloc(12 + 2 + entries.length * 12 + 4)
  b.write('MM')
  b.writeUInt16BE(42, 2)
  b.writeUInt32BE(12, 4)
  // Five skips, subpixel (0,3), then an 18-pixel terminal run.
  b.set([5, 147, 0], 8)
  b.writeUInt16BE(entries.length, 12)
  for (const [i, [tag, value]] of entries.entries()) {
    if (tag === undefined || value === undefined) throw new Error('Incomplete classic TIFF tag')
    b.writeUInt16BE(tag, 14 + i * 12)
    b.writeUInt16BE(3, 16 + i * 12)
    b.writeUInt32BE(1, 18 + i * 12)
    b.writeUInt16BE(value, 22 + i * 12)
  }
  return b
}

describe('Falcon 4 EER frame groups', () => {
  it('requires the EER compression tag and file hint, ahead of the generic TIFF reader', async () => {
    const registry = new ScientificReaderRegistry([tiffReader, eerReader])
    const doc = await registry.open(input())
    expect(doc.reader.id).toBe('purejsimage/eer')
    expect((await doc.openDataset('events')).descriptor).toMatchObject({
      sampleType: 'uint16',
      axes: [
        { id: 'group', length: 3 },
        { id: 'y', length: 10 },
        { id: 'x', length: 32 },
      ],
      metadata: {
        eer: { orientation: 2, compression: 65001, framesPerGroup: 1, superResolution: 1 },
      },
    })
    const bytes = Buffer.from(fixture)
    bytes.writeUInt16LE(1, 236)
    expect(await eerReader.probe(input(bytes))).toEqual({ confidence: 0 })
    expect(await eerReader.probe({ primary: { ...input().primary, name: 'image.tif' } })).toEqual({
      confidence: 0,
    })
    await expect(open({}, bytes)).rejects.toThrow('compression 65001')
  })

  it('groups consecutive frames without dropping the final partial group or reusing a cache identity', async () => {
    const native = await open()
    expect(await plane(native, 0)).toEqual([1, 1, 0, 0, 0, 0, 1, 0])
    const grouped = createEerReader({ framesPerGroup: 2 })
    expect(grouped.descriptor.version).not.toBe(eerReader.descriptor.version)
    const ds = await open({ framesPerGroup: 2 })
    expect(ds.descriptor.axes[0]).toMatchObject({ length: 2, coordinates: { origin: 0, step: 2 } })
    expect(ds.descriptor.metadata).toMatchObject({ eer: { lastGroupFrameCount: 1 } })
    expect(await plane(ds, 0)).toEqual([2, 1, 0, 0, 0, 1, 1, 0])
    expect(await plane(ds, 1)).toEqual([0, 0, 0, 1, 0, 0, 0, 0])
    await expect(plane(ds, 2)).rejects.toThrow('outside')
  })

  it('conserves events at 1×, 2× and 4×, including signed subpixels and final strip pixels', async () => {
    for (const superResolution of [1, 2, 4] as const) {
      const ds = await open({ framesPerGroup: 3, superResolution })
      const width = 32 * superResolution
      const data = await plane(ds, 0, 0, 0, width, 10 * superResolution)
      expect(data.reduce((sum, n) => sum + n, 0)).toBe(12)
      if (superResolution === 4) {
        const nonzero = data.flatMap((n, i) => (n ? [[i % width, Math.floor(i / width), n]] : []))
        expect(nonzero).toEqual([
          [7, 0, 1],
          [13, 1, 1],
          [0, 3, 2],
          [10, 5, 1],
          [5, 6, 1],
          [125, 18, 1],
          [0, 20, 1],
          [1, 23, 1],
          [126, 38, 1],
          [126, 39, 1],
          [127, 39, 1],
        ])
      } else if (superResolution === 2) {
        expect(data[width]).toBe(2)
        expect(data[3]).toBe(1)
        expect(data.at(-1)).toBe(3)
      } else expect(data.at(-1)).toBe(3)
    }
  })

  it('skips unselected frames and strips, including corrupt payloads outside the requested window', async () => {
    const bytes = Buffer.from(fixture)
    bytes[16] = 255
    bytes[17] = 255
    const { primary } = input(bytes)
    const spans: number[][] = []
    const doc = await eerReader.open({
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
    const ds = await doc.openDataset('events')
    spans.length = 0
    expect(await plane(ds, 0, 0, 5, 2, 1)).toEqual([1, 0])
    expect(await plane(ds, 1, 31, 9, 1, 1)).toEqual([1])
    expect(spans).toEqual([
      [32, 16],
      [64, 16],
    ])
    await expect(plane(ds, 0)).rejects.toThrow('run exceeds')
  })

  it('decodes classic big-endian TIFF while keeping EER bit order', async () => {
    const data = classic()
    expect(await eerReader.probe(input(data))).toEqual({ confidence: 1 })
    const ds = await open({ superResolution: 4 }, data)
    expect(await plane(ds, 0, 20, 2, 2, 2)).toEqual([0, 0, 1, 0])
  })

  it('checks runs, subpixel truncation and trailing data at the selected strip boundary', async () => {
    const bytes = Buffer.from(fixture)
    bytes.writeBigUInt64LE(2n, 160)
    await expect(plane(await open({}, bytes), 0)).rejects.toThrow('Truncated EER run')
    bytes.set([127, 0], 16)
    await expect(plane(await open({}, bytes), 0)).rejects.toThrow('subpixel')
    const trailing = Buffer.from(fixture)
    trailing[31] = 1
    await expect(plane(await open({}, trailing), 0)).rejects.toThrow('end padding')
  })

  it('bounds strip tables and rejects inconsistent geometry or overlapping strips', async () => {
    const overlap = Buffer.from(fixture)
    overlap.writeBigUInt64LE(24n, 120)
    await expect(open({}, overlap)).rejects.toThrow('Overlapping')
    const outside = Buffer.from(fixture)
    outside.writeBigUInt64LE(100000n, 112)
    await expect(open({}, outside)).rejects.toThrow('extent')
    const different = Buffer.from(fixture)
    different.writeUInt32LE(31, 372)
    await expect(open({}, different)).rejects.toThrow('uniform')
    const rows = Buffer.from(fixture)
    rows.writeUInt32LE(0, 316)
    await expect(open({}, rows)).rejects.toThrow('RowsPerStrip')
    expect(() => createEerReader({ framesPerGroup: 0 })).toThrow('framesPerGroup')
    expect(() => createEerReader({ framesPerGroup: 4097 })).toThrow('framesPerGroup')
    expect(() => createEerReader({ framesPerGroup: 1.5 })).toThrow('framesPerGroup')
  })
})
