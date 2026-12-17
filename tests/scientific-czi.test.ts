import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { cziReader } from '../src/scientific/readers/czi.ts'
import { MemorySource } from '../src/source.ts'

const file = () => Uint8Array.from(readFileSync('tests/fixtures/scientific-containers/mosaic.czi'))
const open = (bytes = file()) =>
  new ScientificReaderRegistry([cziReader]).open({
    primary: { id: 'mosaic', name: 'mosaic.czi', source: new MemorySource(bytes) },
  })

const samples = async (
  dataset: ScientificDataset,
  resolutionLevel = 0,
  region: { x?: number; y?: number; width?: number; height?: number } = {},
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    resolutionLevel,
    ...region,
  })) {
    const data = new DataView(block.data.buffer, block.data.byteOffset)
    for (let y = 0; y < block.height; y++) {
      for (let x = 0; x < block.width; x++) values.push(data.getUint16(y * block.stride + x * 2))
    }
    block.release?.()
  }
  return values
}

// This fixture lists its four fixed-size DV entries in reverse tile order.
const entry = (tile: number) => 704 + 112 * (3 - tile)
const subblock = (tile: number) => 1376 + 416 * tile

describe('CZI scenes, mosaics and pyramid levels', () => {
  it('ignores only trailing padding in fixed-width segment names', async () => {
    const bytes = file()
    bytes[15] = 65
    await expect(open(bytes)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it('orders scenes and overlays the larger M index regardless of directory order', async () => {
    const doc = await open()
    expect(doc.datasets.map((d) => d.id)).toEqual(['scene-0', 'scene-1'])
    const scene = await doc.openDataset('scene-0')
    expect(scene.descriptor.metadata?.czi).toMatchObject({
      origin: [-4, 11],
      downsample: [1, 2],
      scene: 0,
    })
    expect(scene.descriptor.axes.map((a) => a.length)).toEqual([5, 2])
    expect(await samples(scene)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(await samples(scene, 0, { x: 1, y: 1, width: 3, height: 1 })).toEqual([7, 8, 9])
    const second = await doc.openDataset('scene-1')
    expect(second.descriptor.metadata?.czi).toMatchObject({ origin: [20, -9] })
    expect(second.descriptor.axes.map((a) => a.length)).toEqual([2, 2])
    expect(await samples(second)).toEqual([101, 102, 103, 104])
  })

  it('reuses the validated raw plane offset between cropped reads', async () => {
    const source = new MemorySource(file())
    let headers = 0
    const doc = await cziReader.open({
      primary: {
        id: 'mosaic',
        source: {
          size: source.size,
          async read(offset, length, options) {
            if (offset === subblock(3)) headers++
            return source.read(offset, length, options)
          },
        },
      },
    })
    const scene = await doc.openDataset('scene-1')
    expect(await samples(scene, 0, { x: 0, width: 1 })).toEqual([101, 103])
    expect(await samples(scene, 0, { x: 1, width: 1 })).toEqual([102, 104])
    expect(headers).toBe(1)
  })

  it('reads stored Zstd0 level pixels with rounded-up edges and a level-local region', async () => {
    const scene = await (await open()).openDataset('scene-0')
    expect(scene.descriptor.levels[1]?.axisLengths).toEqual([
      { axisId: 'x', length: 3 },
      { axisId: 'y', length: 1 },
    ])
    expect(await samples(scene, 1)).toEqual([250, 300, 350])
    expect(await samples(scene, 1, { x: 1, width: 2 })).toEqual([300, 350])
    await expect(samples(scene, 1, { x: 2, width: 2 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('decodes only intersecting subblocks and validates split-byte Zstd1 headers', async () => {
    const bytes = file()
    bytes[subblock(1) + 288 + 2] = 7
    const scene = await (await open(bytes)).openDataset('scene-0')
    expect(await samples(scene, 0, { width: 2 })).toEqual([1, 2, 6, 7])
    expect(await samples(scene, 1)).toEqual([250, 300, 350])
    await expect(samples(scene, 0, { x: 3, width: 1 })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('checks each selected subblock against the directory', async () => {
    const bytes = file()
    bytes[subblock(2) + 48 + 18] = 0
    const scene = await (await open(bytes)).openDataset('scene-0')
    await expect(samples(scene, 1)).rejects.toThrow('disagrees with its directory')
  })

  it('rejects a Zstd frame that expands to the wrong number of samples', async () => {
    const bytes = file()
    const fields = new DataView(bytes.buffer)
    // Replace the right-hand tile with a narrower one at the same right edge.
    for (const start of [entry(1), subblock(1) + 48]) {
      fields.setInt32(start + 36, -1, true)
      fields.setInt32(start + 40, 2, true)
      fields.setInt32(start + 48, 2, true)
    }
    const scene = await (await open(bytes)).openDataset('scene-0')
    await expect(samples(scene)).rejects.toMatchObject({ name: 'ImageError' })
  })

  it.each([
    ['ambiguous overlap', entry(1) + 96, 0],
    ['uncovered rows', entry(1) + 56, 12],
    ['misaligned pyramid', entry(2) + 36, -3],
    ['missing channel plane', entry(0) + 72, 0x43],
    ['JPEG XR compression', entry(1) + 18, 4],
  ] as const)('rejects %s', async (_, offset, value) => {
    const bytes = file()
    const view = new DataView(bytes.buffer)
    view.setInt32(offset, value, true)
    if (offset === entry(0) + 72) view.setInt32(offset + 4, 1, true)
    await expect(open(bytes)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
})
