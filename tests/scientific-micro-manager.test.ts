import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { microManagerReader } from '../src/scientific/readers/micro-manager.ts'
import { omeTiffReader } from '../src/scientific/readers/ome-tiff.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { MemorySource } from '../src/source.ts'

// Both fixtures have 15 acquired planes out of 16. The first physical
// plane is channel 1. The table is in reverse physical order. The BE file
// has two tag 270 descriptions (OME and ImageJ), as in Micro-Manager 1.4.
const fixture = (file = 'positions.ome.tif') =>
  readFileSync(`tests/fixtures/scientific-containers/${file}`)
const context = (bytes: Uint8Array) => ({
  primary: { id: 'input', name: 'sample.ome.tif', source: new MemorySource(bytes) },
})
const registry = new ScientificReaderRegistry([tiffReader, omeTiffReader, microManagerReader])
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
    for (let row = 0; row < block.height; row++)
      for (let col = 0; col < block.width; col++)
        values.push(
          block.format.sampleType === 'uint16'
            ? view.getUint16(row * block.stride + col * 2)
            : view.getUint8(row * block.stride + col),
        )
    block.release?.()
  }
  return values
}

describe('Micro-Manager multipage TIFF', () => {
  it('prefers the acquisition index on dual-profile TIFF and retains explicit OME-TIFF', async () => {
    const input = context(fixture())
    expect((await registry.detect(input)).reader.id).toBe('purejsimage/micro-manager')
    const ome = await registry.open({ ...input, readerId: 'purejsimage/ome-tiff' })
    expect(ome.datasets.map((d) => d.id)).toEqual(['image-0'])
    expect(await crop(await ome.openDataset('image-0'), 0, 1, 1)).toEqual([1105, 1106, 1109, 1110])
  })
  it.each([8, 32, 300, 304, 324])(
    'retains normal OME-TIFF confidence without a valid index at %i',
    async (offset) => {
      const bytes = fixture()
      bytes.writeUInt32LE(0, offset)
      expect(await registry.detect(context(bytes))).toMatchObject({
        reader: { id: 'purejsimage/ome-tiff' },
        confidence: 1,
      })
      await expect(microManagerReader.open(context(bytes))).rejects.toThrow('index')
    },
  )
  it('uses recorded coordinates for all selections and exposes gaps without filling them', async () => {
    const doc = await registry.open(context(fixture()))
    expect(doc.datasets.map((d) => d.id)).toEqual(['position-0', 'position-1'])
    const data = await doc.openDataset('position-1')
    expect(data.descriptor.axes).toMatchObject([
      { id: 'x', length: 4, unit: 'µm', coordinates: { step: 0.25 } },
      { id: 'y', length: 3, unit: 'µm', coordinates: { step: 0.25 } },
      { id: 'z', length: 2, unit: 'µm', coordinates: { step: 1.5 } },
      {
        id: 'channel',
        length: 2,
        entries: [
          { name: 'DAPI', color: -16776961 },
          { name: 'GFP', color: -16711936 },
        ],
      },
      { id: 'time', length: 2, unit: 'ms', coordinates: { step: 250 } },
    ])
    expect(data.descriptor.metadata).toMatchObject({
      position: 1,
      plannedPlanes: 8,
      indexedPlanes: 7,
    })
    expect(data.descriptor.metadata?.availablePlanes).toHaveLength(7)
    expect(data.descriptor.metadata?.availablePlanes).not.toContainEqual({
      z: 1,
      time: 1,
      channel: 1,
    })
    await expect(crop(data, 1, 1, 1)).rejects.toThrow('missing')
    for (let p = 0; p < 2; p++) {
      const dataset = await doc.openDataset(`position-${p}`)
      for (let i = 0; i < 8 - p; i++) {
        const c = i % 2,
          z = (i >> 1) % 2,
          t = i >> 2
        const base = p * 10000 + t * 1000 + z * 100 + c * 10
        expect(await crop(dataset, c, z, t)).toEqual([base + 5, base + 6, base + 9, base + 10])
      }
    }
  })
  it('accepts MM duplicate descriptions and falls back to per-IFD pixel size for GRAY8', async () => {
    const doc = await registry.open(context(fixture('positions-be.tif')))
    const data = await doc.openDataset('position-1')
    expect(data.descriptor.sampleType).toBe('uint8')
    expect(data.descriptor.axes[0]).toMatchObject({ unit: 'µm', coordinates: { step: 0.25 } })
    expect(data.descriptor.axes[4]?.coordinates).toEqual({ type: 'index' })
    expect(await crop(data, 1, 0, 1)).toEqual([213, 214, 217, 218])
  })
  it('reads only selected row ranges after validating the IFD and MM metadata', async () => {
    const bytes = fixture()
    const start = bytes.readUInt32LE(bytes.readUInt32LE(4) + 2 + 12 * 6 + 8)
    const pixels: number[][] = []
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        if (offset < start + 24 && offset + length > start) pixels.push([offset - start, length])
        return bytes.subarray(offset, offset + length)
      },
    }
    const doc = await microManagerReader.open({ primary: { id: 'input', source } })
    expect(pixels).toEqual([])
    await crop(await doc.openDataset('position-0'), 1, 0, 0)
    expect(pixels).toEqual([
      [10, 4],
      [18, 4],
    ])
  })
  it('rejects duplicate coordinates, duplicate offsets and out-of-range records', async () => {
    for (const [delta, value] of [
      [0, 0],
      [16, 0],
      [12, 2],
      [16, 0xffffffff],
    ] as const) {
      const bytes = fixture()
      const records = bytes.readUInt32LE(12) + 8
      bytes.writeUInt32LE(value || bytes.readUInt32LE(records + delta), records + 20 + delta)
      await expect(microManagerReader.open(context(bytes))).rejects.toThrow(
        /duplicate|exceed|offset/u,
      )
    }
  })
  it('cross-checks selected metadata and refuses a strip directed into another plane', async () => {
    const bytes = fixture()
    const records = bytes.readUInt32LE(12) + 8
    const target = bytes.readUInt32LE(records + 16)
    const other = bytes.readUInt32LE(records + 36)
    bytes.writeUInt32LE(other, records + 16)
    bytes.writeUInt32LE(target, records + 36)
    const doc = await microManagerReader.open(context(bytes))
    await expect(crop(await doc.openDataset('position-1'), 0, 0, 0)).rejects.toThrow('conflicts')
    const overlap = fixture()
    overlap.writeUInt32LE(target + 126, overlap.readUInt32LE(4) + 2 + 12 * 6 + 8)
    await expect(microManagerReader.open(context(overlap))).rejects.toThrow('range')
  })
  it('rejects malformed JSON, inconsistent dimensions, compression, excessive tags and aborts', async () => {
    const first = 608
    for (const [offset, value] of [
      [40, 0],
      [first + 10, 10],
      [first + 46, 5],
      [first + 130, 0xffffff],
      [first, 999],
    ] as const) {
      const bytes = fixture()
      bytes.writeUInt32LE(value, offset)
      await expect(microManagerReader.open(context(bytes))).rejects.toThrow()
    }
    await expect(
      microManagerReader.open({ ...context(fixture()), signal: AbortSignal.abort() }),
    ).rejects.toThrow()
  })
})
