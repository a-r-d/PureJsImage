import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { hdf5Reader } from '../src/scientific/readers/hdf5.ts'
import { minc2Reader } from '../src/scientific/readers/minc2.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { rasterSampleBytes } from '../src/raster.ts'
import { HostileSource } from './hostile-source.ts'

// libhdf5 fixtures. The four-dimensional image stores time, X, Z, Y in that
// order. The 3D volume uses an oblique X/Y basis and a single global scale.
const fixture = (name: string) => readFileSync(`tests/fixtures/scientific-containers/${name}`)
const scales = fixture('scales.mnc')
const registry = new ScientificReaderRegistry([hdf5Reader, minc2Reader])
const input = (data: Uint8Array = scales) => ({
  primary: { id: 'volume', name: 'example.mnc', source: new HostileSource(data) },
})

const plane = async (ds: ScientificDataset, request: ScientificPlaneReadRequest) => {
  const width =
    request.width ?? ds.descriptor.axes.find((a) => a.id === request.displayAxes[0])?.length
  if (!width) throw new Error('No width')
  const values: number[] = []
  for await (const block of ds.readPlane(request)) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const type = block.format.sampleType
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++) {
        const index = (block.y + y - (request.y ?? 0)) * width + block.x + x - (request.x ?? 0)
        values[index] = readRasterSample(
          block.data,
          view,
          y * block.stride + x * rasterSampleBytes(type),
          type,
        )
      }
    block.release?.()
  }
  return values
}
const fixed = (indices: Record<string, number>) =>
  Object.entries(indices).map(([axisId, index]) => ({ axisId, index }))

const changed = (before: string | Buffer, after: string | Buffer) => {
  const offset = scales.indexOf(before)
  if (offset < 0 || before.length !== after.length) throw new Error('Missing MINC2 fixture bytes')
  const copy = Buffer.from(scales)
  copy.set(typeof after === 'string' ? Buffer.from(after) : after, offset)
  return input(copy)
}
const doubles = (...values: number[]) => {
  const out = Buffer.alloc(values.length * 8)
  for (const [i, value] of values.entries()) out.writeDoubleLE(value, i * 8)
  return out
}

describe('MINC2 regular volumes', () => {
  it('uses HDF5 and MINC metadata for detection, preserving axis order and signed RAS steps', async () => {
    await expect(registry.detect(input(fixture('eiger_master.h5')))).resolves.toMatchObject({
      reader: { id: 'purejsimage/hdf5' },
    })
    const doc = await registry.open(input())
    expect(doc.reader.id).toBe('purejsimage/minc2')
    const raw = await doc.openDataset('image')
    expect(raw.descriptor.axes).toMatchObject([
      { id: 'time', length: 2, unit: 's', coordinates: { origin: 0, step: 0.5 } },
      { id: 'x', length: 3, unit: 'mm', coordinates: { origin: -2, step: -2 } },
      { id: 'z', length: 2, unit: 'mm', coordinates: { origin: 5, step: 4 } },
      { id: 'y', length: 4, unit: 'mm', coordinates: { origin: -4, step: -3 } },
    ])
    expect(raw.descriptor.metadata).toMatchObject({
      minc2: {
        dimorder: ['time', 'xspace', 'zspace', 'yspace'],
        scaleDimorder: ['time', 'xspace'],
        validRange: [0, 100],
        affine: { space: 'RAS', separable: true },
        spatial: [
          { name: 'xspace', directionCosines: [1, 0, 0] },
          { name: 'zspace', directionCosines: [0, 0, 1] },
          { name: 'yspace', directionCosines: [0, -1, 0] },
        ],
      },
    })
    const request: ScientificPlaneReadRequest = {
      displayAxes: ['x', 'y'],
      fixedIndices: fixed({ time: 1, z: 1 }),
      width: 3,
      height: 2,
    }
    const scaled = await doc.openDataset('scaled')
    expect(raw.descriptor.sampleType).toBe('uint8')
    expect(scaled.descriptor.sampleType).toBe('float64')
    expect(await plane(raw, request)).toEqual([44, 54, 64, 45, 55, 65])
    expect(await plane(scaled, request)).toEqual([144, 218, 312, 145, 220, 315])
    await doc.close?.()
  })

  it('indexes the scale table on both varying axes, with nonzero starts and valid-range clipping', async () => {
    const doc = await registry.open(input())
    const scaled = await doc.openDataset('scaled')
    const request: ScientificPlaneReadRequest = {
      displayAxes: ['x', 'time'],
      fixedIndices: fixed({ y: 3, z: 1 }),
      x: 1,
      width: 2,
    }
    expect(await plane(await doc.openDataset('image'), request)).toEqual([17, 27, 57, 255])
    expect(await plane(scaled, request)).toEqual([44, 101, 224, 420])
    if (!scaled.readSeries) throw new Error('Missing MINC2 series')
    const values: number[] = []
    for await (const block of scaled.readSeries({
      axisId: 'x',
      fixedIndices: fixed({ y: 3, z: 1, time: 1 }),
      start: 1,
      length: 2,
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < block.length; i++) values.push(view.getFloat64(8 * i))
      block.release?.()
    }
    expect(values).toEqual([224, 420])
    await doc.close?.()
  })

  it('preserves an oblique affine and applies a global scale to signed voxels', async () => {
    const doc = await registry.open(input(fixture('global.mnc')))
    const raw = await doc.openDataset('image')
    expect(raw.descriptor.axes.map((a) => a.id)).toEqual(['voxel-x', 'voxel-y', 'voxel-z'])
    expect(raw.descriptor.metadata).toMatchObject({
      minc2: {
        affine: {
          separable: false,
          matrix: [
            1.6,
            -2.4,
            0,
            expect.closeTo(1.4),
            1.2,
            3.2,
            0,
            expect.closeTo(4.8),
            0,
            0,
            8,
            -8,
            0,
            0,
            0,
            1,
          ],
        },
      },
    })
    const request: ScientificPlaneReadRequest = {
      displayAxes: ['voxel-x', 'voxel-y'],
      fixedIndices: fixed({ 'voxel-z': 0 }),
    }
    expect(await plane(raw, request)).toEqual([-125, -50, 75, -90, 0, 100])
    expect(await plane(await doc.openDataset('scaled'), request)).toEqual([
      -1, -0.5, 0.75, -0.9, 0, 1,
    ])
    await doc.close?.()
  })

  it('rejects duplicated, irregular, singular and mismatched scaling dimensions', async () => {
    await expect(
      registry.open(changed('time,xspace,zspace,yspace', 'time,yspace,zspace,yspace')),
    ).rejects.toThrow('dimorder')
    await expect(registry.open(changed('regular__', 'irregular'))).rejects.toThrow('regularly')
    await expect(registry.open(changed(doubles(1, 0, 0), doubles(0, 0, 1)))).rejects.toThrow(
      'Singular',
    )
    await expect(registry.open(changed(doubles(1, 0, 0), doubles(0.5, 0, 0)))).rejects.toThrow(
      'unit vectors',
    )
    await expect(registry.open(changed('time,xspace\0', 'time,zspace\0'))).rejects.toThrow(
      'scale dimensions',
    )
    await expect(
      registry.open(changed(doubles(100, 210, 320), doubles(-5, 210, 320))),
    ).rejects.toThrow('slice range')
  })
})
