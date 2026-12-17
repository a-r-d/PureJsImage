import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createMghReader, mghReader } from '../src/scientific/readers/mgh.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { MemorySource } from '../src/source.ts'

const folder = 'tests/fixtures/scientific-containers/'
const mgh = readFileSync(`${folder}anatomy.mgh`)
const mgz = readFileSync(`${folder}anatomy.mgz`)
const context = (bytes: Uint8Array, name = 'volume.mgh') => ({
  primary: { id: 'volume-source', name, source: new MemorySource(bytes) },
})
const registry = new ScientificReaderRegistry([mghReader])

const slice = async (
  ds: ScientificDataset,
  axes: readonly [string, string] = ['x', 'y'],
  fixed: Record<string, number> = { z: 1, frame: 1 },
  x = 1,
  y = 1,
) => {
  const values: number[] = []
  for await (const b of ds.readPlane({
    displayAxes: axes,
    fixedIndices: Object.entries(fixed).map(([axisId, index]) => ({ axisId, index })),
    x,
    y,
    width: 2,
    height: 2,
  })) {
    const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let i = 0; i < view.byteLength; i += rasterSampleBytes(b.format.sampleType))
      values.push(readRasterSample(b.data, view, i, b.format.sampleType))
    b.release?.()
  }
  return values
}

describe('FreeSurfer MGH and MGZ', () => {
  it.each([
    ['anatomy.mgh', mgh],
    ['anatomy.mgz', mgz],
    ['anatomy.mgh.gz', mgz],
  ] as const)(
    'agrees with NiBabel for native counts, a frame crop and signed RAS coordinates in %s',
    async (name, bytes) => {
      const doc = await registry.open(context(bytes, name))
      const ds = await doc.openDataset('volume')
      expect(doc.metadata.mgh).toMatchObject({
        shape: [4, 3, 2],
        frames: 2,
        compressed: bytes === mgz,
        storedBytes: bytes.length,
        decodedBytes: mgh.length,
        spacing: [2, 3, 4],
        center: [10, 20, 30],
        affine: {
          space: 'RAS',
          unit: 'mm',
          separable: true,
          matrix: [-2, 0, 0, 14, 0, 3, 0, 15.5, 0, 0, 4, 26, 0, 0, 0, 1],
        },
        acquisition: {
          trMilliseconds: 2000,
          teMilliseconds: 3,
          tiMilliseconds: 800,
          flipAngleRadians: 0.5,
          fieldOfViewMillimeters: 16,
        },
      })
      expect(ds.descriptor.sampleType).toBe('int16')
      expect(ds.descriptor.axes.map((a) => [a.id, a.length])).toEqual([
        ['x', 4],
        ['y', 3],
        ['z', 2],
        ['frame', 2],
      ])
      expect(ds.descriptor.axes[0]).toMatchObject({
        unit: 'mm',
        coordinates: { type: 'linear', origin: 14, step: -2 },
        calibration: { kind: 'embedded', resourceId: 'volume-source' },
      })
      expect(await slice(ds)).toEqual([911, 912, 921, 922])
      expect(await slice(ds, ['x', 'y'], { z: 0, frame: 0 }, 0, 0)).toEqual([
        -200, -199, -190, -189,
      ])
      expect(await slice(ds, ['y', 'z'], { x: 2, frame: 1 }, 1, 0)).toEqual([812, 822, 912, 922])
    },
  )

  it('reads only the requested row spans from plain MGH files', async () => {
    const reads: number[][] = []
    const doc = await mghReader.open({
      primary: {
        id: 'mgh',
        source: {
          size: mgh.length,
          async read(at, length) {
            reads.push([at, length])
            return mgh.subarray(at, at + length)
          },
        },
      },
    })
    expect(reads).toEqual([
      [0, 2],
      [0, 284],
      [380, 20],
    ])
    reads.length = 0
    expect(await slice(await doc.openDataset('volume'))).toEqual([911, 912, 921, 922])
    expect(reads).toEqual([
      [366, 4],
      [374, 4],
    ])
  })

  it('maps default coronal storage to world axes and marks it as format-derived', async () => {
    const bytes = Buffer.from(mgh)
    bytes.writeInt16BE(0, 28)
    const doc = await registry.open(context(bytes))
    const ds = await doc.openDataset('volume')
    expect(ds.descriptor.axes.map((a) => a.id)).toEqual(['x', 'z', 'y', 'frame'])
    expect(ds.descriptor.axes[2]).toMatchObject({
      coordinates: { origin: 1, step: -1 },
      calibration: { kind: 'format-default' },
    })
    expect(await slice(ds, ['x', 'z'], { y: 1, frame: 1 })).toEqual([911, 912, 921, 922])
  })

  it('retains an oblique affine without inventing separable RAS axes', async () => {
    const bytes = Buffer.from(mgh)
    bytes.writeFloatBE(0.5, 46)
    const doc = await registry.open(context(bytes))
    const ds = await doc.openDataset('volume')
    expect(ds.descriptor.axes.slice(0, 3).map((a) => a.id)).toEqual([
      'voxel-x',
      'voxel-y',
      'voxel-z',
    ])
    expect(doc.metadata.mgh).toMatchObject({
      affine: {
        separable: false,
        matrix: [-2, 0, 0, 14, 1, 3, 0, 13.5, 0, 0, 4, 26, 0, 0, 0, 1],
      },
    })
    expect(await slice(ds, ['voxel-x', 'voxel-y'], { 'voxel-z': 1, frame: 1 })).toEqual([
      911, 912, 921, 922,
    ])
  })

  it.each([
    [0, 'uint8', 213],
    [1, 'int32', -123456],
    [3, 'float32', 3.75],
  ] as const)('reads native MGH type %i without a scan footer', async (type, sampleType, value) => {
    const bytes = Buffer.alloc(284 + 24 * rasterSampleBytes(sampleType))
    mgh.copy(bytes, 0, 0, 284)
    bytes.writeInt32BE(1, 16)
    bytes.writeInt32BE(type, 20)
    if (type === 0) bytes.writeUInt8(value, 284)
    else if (type === 1) bytes.writeInt32BE(value, 284)
    else bytes.writeFloatBE(value, 284)
    const doc = await registry.open(context(bytes))
    const ds = await doc.openDataset('volume')
    expect(ds.descriptor.sampleType).toBe(sampleType)
    expect(ds.descriptor.axes.length).toBe(3)
    expect(doc.metadata.mgh).toMatchObject({ acquisition: null })
    expect(await slice(ds, ['x', 'y'], { z: 0 }, 0, 0)).toEqual([value, 0, 0, 0])
  })

  it('checks both gzip bounds, checks the checksum and excludes unrelated gzip data', async () => {
    await expect(
      createMghReader({ maxCompressedBytes: mgz.length - 1 }).open(context(mgz)),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(
      createMghReader({ maxInflatedBytes: mgh.length - 1 }).open(context(mgz)),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const corrupt = Buffer.from(mgz)
    corrupt.writeUInt32LE(0, corrupt.length - 8)
    await expect(mghReader.open(context(corrupt))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const unrelated = gzipSync(Buffer.alloc(4096))
    expect((await mghReader.probe(context(unrelated, 'volume.mgz'))).confidence).toBe(0)
    expect(() => createMghReader({ maxInflatedBytes: 0 })).toThrow()
  })

  it('rejects invalid geometry, unsupported types, invalid sizes and truncated payloads', async () => {
    const mutate = (at: number, value: number) => {
      const bytes = Buffer.from(mgh)
      bytes.writeInt32BE(value, at)
      return bytes
    }
    const singular = Buffer.from(mgh)
    singular.fill(0, 42, 54)
    for (const bytes of [mutate(4, 0), mutate(30, 0), mutate(78, 0x7f800000), singular])
      await expect(mghReader.open(context(bytes))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const overflow = mutate(4, 0x7fffffff)
    overflow.writeInt32BE(0x7fffffff, 8)
    await expect(mghReader.open(context(overflow))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(mghReader.open(context(mutate(20, 99)))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(mghReader.open(context(mgh.subarray(0, 379)))).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })
})
