import { describe, expect, it } from 'vitest'
import { createScientificFileContext } from '../src/scientific/browser.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { n5Reader } from '../src/scientific/readers/n5.ts'
import { neuroglancerReader } from '../src/scientific/readers/neuroglancer.ts'
import { directoryContext, directoryFile, directoryPlane } from './helpers/scientific-directory.ts'

const scale = {
  key: 'volume/s0',
  resolution: [2, 2, 40],
  size: [5, 3, 3],
  chunk_sizes: [[3, 2, 2]],
  voxel_offset: [-5, 1, -2],
  encoding: 'raw',
}
const info = { type: 'image', data_type: 'uint16', num_channels: 2, scales: [scale] }
const xy = {
  displayAxes: ['x', 'y'],
  fixedIndices: [
    { axisId: 'z', index: 2 },
    { axisId: 'channel', index: 1 },
  ],
} as const
const open = async (meta: unknown, files: Record<string, Uint8Array> = {}) => {
  const { context, paths, reads } = directoryContext(meta, files)
  const doc = await neuroglancerReader.open(context)
  return { dataset: await doc.openDataset('image-0'), doc, paths, reads }
}

describe('Neuroglancer precomputed volumes', () => {
  it('selects a browser directory, one channel and calibrated resolution levels', async () => {
    const primary = directoryFile('sample.precomputed/info')
    const companions = ['full/2-5_-1-2_0-2', 'full/5-6_-1-2_0-2', 'half/1-3_-1-1_0-1'].map((path) =>
      directoryFile(`sample.precomputed/${path}`),
    )
    const registry = new ScientificReaderRegistry([n5Reader, neuroglancerReader])
    const doc = await registry.open(createScientificFileContext(primary, { companions }))
    expect(doc.reader.id).toBe('purejsimage/neuroglancer')
    const dataset = await doc.openDataset('image-0')
    expect(dataset.descriptor.axes).toMatchObject([
      { id: 'x', length: 4, unit: 'nm', coordinates: { origin: 8, step: 4 } },
      { id: 'y', length: 3, unit: 'nm', coordinates: { origin: -4, step: 4 } },
      { id: 'z', length: 2, unit: 'nm', coordinates: { origin: 0, step: 40 } },
      { id: 'channel', length: 2 },
    ])
    expect(dataset.descriptor.levels[1]).toMatchObject({
      axisLengths: [{ length: 2 }, { length: 2 }, { length: 1 }, { length: 2 }],
      axisCoordinates: [
        { coordinates: { origin: 8, step: 8 } },
        { coordinates: { origin: -8, step: 8 } },
        { coordinates: { origin: 0, step: 80 } },
        { coordinates: { type: 'index' } },
      ],
    })
    const plane = await directoryPlane(dataset, {
      displayAxes: xy.displayAxes,
      fixedIndices: [
        { axisId: 'z', index: 1 },
        { axisId: 'channel', index: 1 },
      ],
      x: 2,
      y: 1,
      width: 2,
      height: 2,
    })
    expect([0, 2, 4, 6].map((i) => plane.readUInt16BE(i))).toEqual([1107, 1108, 1111, 1112])
    const lower = await directoryPlane(dataset, {
      displayAxes: xy.displayAxes,
      resolutionLevel: 1,
      fixedIndices: [{ axisId: 'channel', index: 1 }],
    })
    expect([0, 2, 4, 6].map((i) => lower.readUInt16BE(i))).toEqual([1001, 1003, 1009, 1011])
  })
  it('addresses signed offsets, clips all three edge dimensions and reads one sample in the selected channel', async () => {
    const path = 'volume/s0/-2-0_3-4_0-1'
    const { dataset, paths, reads } = await open(info, {
      [path]: Uint8Array.of(1, 0, 2, 0, 11, 0, 0x34, 0x12),
    })
    expect(paths).toEqual([])
    const result = await directoryPlane(dataset, { ...xy, x: 4, y: 2, width: 1, height: 1 })
    expect(result.readUInt16BE()).toBe(0x1234)
    expect(paths).toEqual([path])
    expect(reads).toEqual([[6, 2]])
  })
  it('keeps native precision when voxel_offset is omitted and handles nested scale keys', async () => {
    const single = {
      key: 'data/s0',
      resolution: [1, 1, 1],
      size: [2, 1, 1],
      chunk_sizes: [[4, 4, 2]],
      encoding: 'RAW',
    }
    const bytes = Buffer.alloc(16)
    bytes.writeBigUInt64LE(9007199254740993n)
    bytes.writeBigUInt64LE(18446744073709551615n, 8)
    const { dataset } = await open(
      { ...info, scales: [single], data_type: 'UInt64', num_channels: 1 },
      { 'data/s0/0-2_0-1_0-1': bytes },
    )
    const data = await directoryPlane(dataset, { displayAxes: xy.displayAxes, fixedIndices: [] })
    expect([data.readBigUInt64BE(), data.readBigUInt64BE(8)]).toEqual([
      9007199254740993n,
      18446744073709551615n,
    ])
  })
  it('reports missing or incorrectly-sized raw chunks and propagates cancellation before resolving', async () => {
    const { dataset, paths } = await open(info)
    await expect(
      directoryPlane(dataset, { ...xy, signal: AbortSignal.abort(new Error('stop')) }),
    ).rejects.toThrow('stop')
    expect(paths).toEqual([])
    await expect(directoryPlane(dataset, xy)).rejects.toThrow(
      'Missing Neuroglancer chunk volume/s0/-5--2_1-3_0-1',
    )
    const short = await open(info, { 'volume/s0/-5--2_1-3_0-1': Buffer.alloc(23) })
    await expect(directoryPlane(short.dataset, xy)).rejects.toThrow('chunk size')
    expect(short.reads).toEqual([])
  })
  it('rejects unsafe scale keys, invalid geometry and unsupported encodings before a lookup', async () => {
    for (const key of [
      '../parent',
      'nested/../store',
      '../../x',
      '/root',
      'store\\x',
      'https://example.org',
      'store/a%2Fb',
      'store#tag',
      'key?value',
    ]) {
      const { context, paths } = directoryContext({ ...info, scales: [{ ...scale, key }] })
      await expect(neuroglancerReader.open(context)).rejects.toThrow()
      expect(paths).toEqual([])
    }
    for (const patch of [
      { size: [0, 1, 1] },
      { voxel_offset: [0, 1, 2.5] },
      { voxel_offset: [Number.MAX_SAFE_INTEGER, 0, 0] },
      { resolution: [0, 1, 2] },
      { chunk_sizes: [] },
      { sharding: {} },
      { encoding: 'compressed_segmentation' },
    ]) {
      await expect(open({ ...info, scales: [{ ...scale, ...patch }] })).rejects.toThrow()
    }
    for (const patch of [
      { type: 'segmentation' },
      { '@type': 'neuroglancer_skeletons' },
      { data_type: 'int8' },
      { num_channels: 0 },
      { scales: [scale, scale] },
      { scales: [scale, { ...scale, key: 's2', resolution: [1, 2, 40] }] },
    ]) {
      await expect(open({ ...info, ...patch })).rejects.toThrow()
    }
    await expect(
      neuroglancerReader.probe(directoryContext({ attributes: info }).context),
    ).resolves.toEqual({ confidence: 0 })
  })
})
