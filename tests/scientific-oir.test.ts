import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { oirReader } from '../src/scientific/readers/oir.ts'
import { MemorySource } from '../src/source.ts'

// This synthetic FluoView stack stores frames in order 3,0,2,1. Channel 3
// comes before channel 2 in the XML and the pixels. Fragments are also in
// reverse order and the provisional Z stack has a different planned size.
const fixture = () => readFileSync('tests/fixtures/scientific-containers/fluo.oir')
const context = (bytes: Uint8Array) => ({
  primary: { id: 'input', source: new MemorySource(bytes) },
})
const registry = new ScientificReaderRegistry([oirReader])
const read = async (
  data: ScientificDataset,
  channel: number,
  z: number,
  time: number,
  roi: Partial<ScientificPlaneReadRequest> = {},
) => {
  const values: number[] = []
  for await (const b of data.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [
      { axisId: 'channel', index: channel },
      { axisId: 'z', index: z },
      { axisId: 'time', index: time },
    ],
    ...roi,
  })) {
    const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.length)
    for (let y = 0; y < b.height; y++)
      for (let x = 0; x < b.width; x++) values.push(view.getUint16(y * b.stride + x * 2))
    b.release?.()
  }
  return values
}

describe('Olympus OIR', () => {
  it('uses the final image properties, enabled channel labels and measured frame positions', async () => {
    const doc = await registry.open(context(fixture()))
    expect(doc.reader.id).toBe('purejsimage/oir')
    expect(doc.metadata).toMatchObject({
      system: 'FV4000',
      version: '3.1',
      frameTimesMs: [0, 17.5, 100.25, 119.75],
      channels: [
        { name: 'CH2', order: 2, bits: 12 },
        { name: 'CH3', order: 3, bits: 12 },
      ],
    })
    const data = await doc.openDataset('image-0')
    expect(data.descriptor.axes).toMatchObject([
      { id: 'x', unit: 'µm', length: 4, coordinates: { step: 0.125 } },
      { id: 'y', unit: 'µm', length: 3, coordinates: { step: 0.25 } },
      { id: 'z', unit: 'µm', length: 2, coordinates: { type: 'lookup', values: [7.25, 6.75] } },
      { id: 'channel', length: 2, entries: [{ name: 'CH2' }, { name: 'CH3' }] },
      { id: 'time', unit: 'ms', length: 2, coordinates: { type: 'lookup', values: [0, 100.25] } },
    ])
    expect(data.descriptor.sampleType).toBe('uint16')
  })
  it('joins each plane by frame ID, channel UUID and logical fragment offsets', async () => {
    const data = await (await oirReader.open(context(fixture()))).openDataset('image-0')
    for (let c = 0; c < 2; c++)
      for (let z = 0; z < 2; z++)
        for (let t = 0; t < 2; t++) {
          const base = 1000 * t + 100 * z + 10 * c
          expect(await read(data, c, z, t)).toEqual(Array.from({ length: 12 }, (_, i) => base + i))
          expect(await read(data, c, z, t, { x: 1, y: 0, width: 2, height: 2 })).toEqual([
            base + 1,
            base + 2,
            base + 5,
            base + 6,
          ])
        }
  })
  it('skips reference images, touches only selected ranges and tolerates reused source storage', async () => {
    const bytes = fixture()
    const scratch = new Uint8Array(bytes.length)
    const reads: number[][] = []
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        reads.push([offset, length])
        scratch.fill(0)
        scratch.set(bytes.subarray(offset, offset + length))
        return scratch.subarray(0, length)
      },
    }
    const doc = await oirReader.open({ primary: { id: 'input', source } })
    // Type-4 pixel record bodies start eight bytes after their table offsets.
    const table = bytes.readUInt32LE(40) + 4
    for (let i = 0; i < bytes.readUInt32LE(48); i++) {
      const start = bytes.readUInt32LE(table + 8 * i)
      if (bytes.readUInt32LE(start + 4) !== 4) continue
      const end = start + 8 + bytes.readUInt32LE(start)
      expect(reads.every(([p = 0, n = 0]) => p >= end || p + n <= start + 8)).toBe(true)
    }
    const data = await doc.openDataset('image-0')
    reads.length = 0
    expect(await read(data, 1, 1, 1, { x: 1, y: 1, width: 2, height: 1 })).toEqual([1115, 1116])
    expect(reads).toEqual([[1019, 4]])
    expect(await read(data, 1, 1, 1)).toEqual(Array.from({ length: 12 }, (_, i) => 1110 + i))
  })
  it('rejects inconsistent channel, fragment, frame and calibration metadata', async () => {
    for (const [from, to] of [
      ['z002t002_0_1_', 'z001t002_0_1_'],
      ['_00000000-0000-4000-8000-000000000003_1', '_00000000-0000-4000-8000-000000000007_1'],
      ['_00000000-0000-4000-8000-000000000003_1', '_00000000-0000-4000-8000-000000000003_2'],
      ['<position>6.75', '<position>6.50'],
      ['<axis>ZSTACK', '<axis>LAMBDA'],
      ['<x>MICRO_METER', '<x>MILLI_METER'],
      ['<depth>2', '<depth>4'],
      ['order="3"', 'order="2"'],
      ['<maxSize>2', '<maxSize>3'],
      ['INTENSITY', 'TRANSMITT'],
    ] as const) {
      const bytes = fixture()
      const at = bytes.lastIndexOf(from)
      expect(at).toBeGreaterThan(0)
      expect(from.length).toBe(to.length)
      bytes.write(to, at)
      await expect(oirReader.open(context(bytes))).rejects.toThrow()
    }
  })
  it('bounds table sizes, XML lengths, fragment offsets and pixel records', async () => {
    for (const [offset, value] of [
      [32, 100],
      [40, 3000],
      [48, 1_000_000],
      [56, 2],
      [294 + 44, 0xffffff],
      [938 + 8, 0],
      [1009, 500],
      [1009 + 4, 3],
      [5665 + 44, 0xfffffff],
    ] as const) {
      const bytes = fixture()
      bytes.writeUInt32LE(value, offset)
      await expect(oirReader.open(context(bytes))).rejects.toThrow()
    }
    const bytes = fixture()
    bytes.writeUInt32LE(96, bytes.readUInt32LE(40) + 12)
    await expect(oirReader.open(context(bytes))).rejects.toThrow('offsets')
    bytes[0] = 0
    expect(
      (
        await oirReader.probe({
          ...context(bytes),
          primary: { ...context(bytes).primary, name: 'image.oir' },
        })
      ).confidence,
    ).toBe(0)
    await expect(
      oirReader.open({ ...context(fixture()), signal: AbortSignal.abort() }),
    ).rejects.toThrow()
  })
})
