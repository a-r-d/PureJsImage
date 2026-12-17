import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MemorySource } from '../src/source.ts'
import {
  exportScientificNpy,
  normalizeScientificDatasetDescriptor,
  type RasterBlock,
  type ScientificDataset,
} from '../src/scientific/index.ts'
import { wdfReader } from '../src/scientific/readers/wdf.ts'
import { npyReader } from '../src/scientific/readers/npy.ts'

const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const primary = (data: Uint8Array) => ({
  id: 'local',
  name: 'private-name',
  source: new MemorySource(data),
})
const fixture = (
  block: RasterBlock,
  width = block.width,
  height = block.height,
): ScientificDataset => ({
  descriptor: normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    sampleType: block.format.sampleType,
    components: Array.from({ length: block.format.channels }, (_, i) => ({
      id: `c${i}`,
      kind: 'scalar',
    })),
    axes: [
      {
        id: 'x',
        length: width,
        kind: 'space',
        unit: 'm',
        coordinates: { type: 'linear', origin: 10, step: -2 },
      },
      { id: 'y', length: height, kind: 'space', coordinates: { type: 'index' } },
    ],
    capabilities: {
      planeReads: { kind: 'any-axis-pair' },
      regionReads: true,
      resolutionLevels: false,
    },
  }),
  async *readPlane() {
    yield block
  },
})
const block: RasterBlock = {
  x: 0,
  y: 0,
  width: 2,
  height: 1,
  stride: 2,
  format: { channels: 1, sampleType: 'uint8', planar: false },
  data: Uint8Array.of(1, 2),
}

describe('native NPY exports', () => {
  it('round trips an asymmetric calibrated crop, without copying vendor metadata or paths', async () => {
    const doc = await wdfReader.open({
      primary: primary(readFileSync('tests/fixtures/scientific-containers/raman.wdf')),
    })
    const image = await doc.openDataset('image')
    const { npy, sidecar } = await exportScientificNpy(image, {
      ...plane,
      fixedIndices: [{ axisId: 'shift', index: 2 }],
      x: 1,
      y: 1,
      width: 2,
      height: 1,
    })
    expect(npy.byteLength % 64).toBe(8)
    expect(sidecar).not.toContain('private-name')
    expect(JSON.parse(sidecar)).toMatchObject({
      shape: [1, 2],
      dtype: '>f4',
      source: { reader: { id: 'purejsimage/wdf' }, datasetId: 'image' },
      axes: [
        { id: 'y', start: 1, length: 1 },
        { id: 'x', start: 1, length: 2 },
      ],
      fixedAxes: [
        { id: 'shift', start: 2, unit: 'cm⁻¹', coordinates: { type: 'lookup', values: [575] } },
      ],
    })
    const opened = await npyReader.open({ primary: primary(npy) })
    const array = await opened.openDataset('array')
    expect(array.descriptor.axes.map((a) => a.length)).toEqual([2, 1])
    const values: number[] = []
    for await (const tile of array.readPlane({
      displayAxes: ['axis1', 'axis0'],
      fixedIndices: [],
    })) {
      const view = new DataView(tile.data.buffer, tile.data.byteOffset, tile.data.byteLength)
      values.push(view.getFloat32(0), view.getFloat32(4))
      tile.release?.()
    }
    expect(values).toEqual([25, 26])
  })
  it('interleaves planar samples and strips row padding without a display conversion', async () => {
    let releases = 0
    const dataset = fixture(
      {
        ...block,
        x: 1,
        width: 2,
        height: 2,
        stride: 3,
        planeStride: 6,
        format: { channels: 2, sampleType: 'uint8', planar: true },
        data: Uint8Array.of(1, 2, 99, 3, 4, 99, 5, 6, 99, 7, 8),
        release() {
          releases++
        },
      },
      3,
    )
    const { npy, sidecar } = await exportScientificNpy(dataset, { ...plane, x: 1 })
    expect([...npy.slice(-8)]).toEqual([1, 5, 2, 6, 3, 7, 4, 8])
    expect(JSON.parse(sidecar)).toMatchObject({
      shape: [2, 2, 2],
      axes: [{ id: 'y' }, { id: 'x', coordinates: { origin: 8, step: -2 } }],
    })
    expect(releases).toBe(1)
  })
  it('preserves all bits of signed integers outside the JavaScript number range', async () => {
    const data = new Uint8Array(16)
    new DataView(data.buffer).setBigInt64(0, -9007199254740993n)
    new DataView(data.buffer).setBigInt64(8, 9223372036854775807n)
    const { npy } = await exportScientificNpy(
      fixture({ ...block, stride: 16, format: { ...block.format, sampleType: 'int64' }, data }),
      plane,
    )
    const doc = await npyReader.open({ primary: primary(npy) })
    const array = await doc.openDataset('array')
    expect(array.descriptor.sampleType).toBe('int64')
    const roundtrip = await exportScientificNpy(array, {
      displayAxes: ['axis1', 'axis0'],
      fixedIndices: [],
    })
    expect(roundtrip.npy.slice(-16)).toEqual(data)
  })
  it('checks coverage, byte limits, cancellation and borrowed buffers', async () => {
    let releases = 0
    const badBlock = {
      ...block,
      release() {
        releases++
      },
    }
    await expect(exportScientificNpy(fixture(badBlock, 3), plane)).rejects.toThrow(/Incomplete/)
    await expect(exportScientificNpy(fixture({ ...badBlock, x: 1 }, 3), plane)).rejects.toThrow(
      /gaps/,
    )
    await expect(
      exportScientificNpy(fixture({ ...badBlock, data: Uint8Array.of(1) }), plane),
    ).rejects.toThrow(/truncated/)
    await expect(exportScientificNpy(fixture(badBlock, 32768, 32768), plane)).rejects.toThrow(
      /64 MiB/,
    )
    await expect(
      exportScientificNpy(fixture(badBlock), { ...plane, signal: AbortSignal.abort() }),
    ).rejects.toThrow()
    expect(releases).toBe(3)
  })
})
