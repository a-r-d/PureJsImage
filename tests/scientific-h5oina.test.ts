import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { h5oinaReader } from '../src/scientific/readers/h5oina.ts'
import { hdf5Reader } from '../src/scientific/readers/hdf5.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { HostileSource } from './hostile-source.ts'

// libhdf5 1.14 file with a persisted free-space manager. Point records are
// stored in map-cell order [4, 1, 5, 2, 3, 0], including both pattern arrays.
const bytes = readFileSync('tests/fixtures/scientific-containers/scan.h5oina')
const registry = new ScientificReaderRegistry([hdf5Reader, h5oinaReader])
const input = (source: ImageSource = new HostileSource(bytes)) => ({
  primary: { id: 'scan', name: 'scan.h5oina', source },
})
const root = '/1/EBSD/Data/'
const samples = async (ds: ScientificDataset, request: ScientificPlaneReadRequest) => {
  const values: number[] = []
  for await (const block of ds.readPlane(request)) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const type = block.format.sampleType
    for (let i = 0; i < view.byteLength; i += type === 'uint8' ? 1 : type === 'int16' ? 2 : 4)
      values.push(
        type === 'uint8'
          ? view.getUint8(i)
          : type === 'int16'
            ? view.getInt16(i)
            : view.getFloat32(i),
      )
    block.release?.()
  }
  return values
}
const pattern = (x: number, y: number): ScientificPlaneReadRequest => ({
  displayAxes: ['patternX', 'patternY'],
  fixedIndices: [
    { axisId: 'x', index: x },
    { axisId: 'y', index: y },
  ],
})
const mutate = (needle: string, value: number, offset = 0) => {
  const changed = Buffer.from(bytes)
  const at = changed.indexOf(Buffer.from(needle, 'hex'))
  if (at < 0) throw new Error('Missing H5OINA fixture field')
  changed.writeUInt32LE(value, at + offset)
  return input(new MemorySource(changed))
}

describe('Oxford H5OINA EBSD acquisitions', () => {
  it('resolves map positions independently of storage order and keeps angle values in radians', async () => {
    const doc = await registry.open(input())
    expect(doc.reader.id).toBe('purejsimage/h5oina')
    const phase = await doc.openDataset(`${root}Phase`)
    expect(phase.descriptor.axes).toMatchObject([
      {
        id: 'y',
        length: 2,
        unit: 'µm',
        coordinates: { step: 3 },
        calibration: { resourceId: 'scan' },
      },
      {
        id: 'x',
        length: 3,
        unit: 'µm',
        coordinates: { step: 2 },
        calibration: { locator: '/1/EBSD/Header/X Step' },
      },
    ])
    expect(await samples(phase, { displayAxes: ['x', 'y'], fixedIndices: [] })).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
    const contrast = await doc.openDataset(`${root}Band Contrast`)
    expect(
      await samples(contrast, { displayAxes: ['x', 'y'], fixedIndices: [], x: 1, width: 2 }),
    ).toEqual([254, 253, 251, 250])
    const euler = await doc.openDataset(`${root}Euler`)
    expect(euler.descriptor.components[0]?.unit).toBe('rad')
    expect(
      await samples(euler, {
        displayAxes: ['x', 'y'],
        fixedIndices: [{ axisId: 'euler', index: 2 }],
      }),
    ).toEqual([0.25, 1.25, 2.25, 3.25, 4.25, 5.25])
    if (!euler.readSeries) throw new Error('Missing Euler series')
    const angles: number[] = []
    for await (const block of euler.readSeries({
      axisId: 'euler',
      fixedIndices: pattern(2, 0).fixedIndices,
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < view.byteLength; i += 4) angles.push(view.getFloat32(i))
      block.release?.()
    }
    expect(angles).toEqual([2, 2.125, 2.25])
    await doc.close?.()
  })

  it('keeps processed uint8 and raw int16 patterns separate at every scan position', async () => {
    const doc = await registry.open(input())
    const processed = await doc.openDataset(`${root}Processed Patterns`)
    const raw = await doc.openDataset(`${root}Unprocessed Patterns`)
    expect(processed.descriptor).toMatchObject({
      sampleType: 'uint8',
      metadata: { h5oina: { pattern: 'processed', version: '8.0' } },
    })
    expect(raw.descriptor).toMatchObject({
      sampleType: 'int16',
      metadata: { h5oina: { pattern: 'unprocessed' } },
    })
    for (let cell = 0; cell < 6; cell++) {
      const request = pattern(cell % 3, Math.floor(cell / 3))
      expect(await samples(processed, request)).toEqual(
        Array.from({ length: 8 }, (_, i) => cell * 10 + i),
      )
      expect(await samples(raw, request)).toEqual(
        Array.from({ length: 8 }, (_, i) => cell * 10 + i - 100),
      )
    }
    await expect(samples(raw, pattern(3, 0))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      samples(raw, {
        displayAxes: ['x', 'y'],
        fixedIndices: [
          { axisId: 'patternX', index: 0 },
          { axisId: 'patternY', index: 0 },
        ],
      }),
    ).rejects.toThrow()
    await doc.close?.()
  })

  it('reads only the requested pattern row after indexing the positions', async () => {
    const reads: number[][] = []
    const doc = await registry.open(
      input({
        size: bytes.length,
        async read(start, length) {
          reads.push([start, length])
          return bytes.subarray(start, start + length)
        },
      }),
    )
    const ds = await doc.openDataset(`${root}Processed Patterns`)
    reads.length = 0
    expect(await samples(ds, { ...pattern(1, 1), x: 1, y: 1, width: 2, height: 1 })).toEqual([
      45, 46,
    ])
    expect(reads).toEqual([[bytes.indexOf(Buffer.from([40, 41, 42, 43, 44, 45, 46, 47])) + 5, 2]])
    await doc.close?.()
  })

  it('rejects duplicate and off-grid coordinates, unmatched dimensions and excessive point counts', async () => {
    const positions = '000000400000004000008040000080400000000000000000'
    await expect(registry.open(mutate(positions, 0))).rejects.toThrow('repeats a map position')
    await expect(registry.open(mutate(positions, 0x3f800000))).rejects.toThrow(
      'rectangular scan grid',
    )
    const sizes = '030000000200000004000000020000000000004000004040'
    await expect(registry.open(mutate(sizes, 3, 8))).rejects.toThrow('dimensions')
    await expect(registry.open(mutate(sizes, 0, 16))).rejects.toThrow('X Step')
    await expect(registry.open(mutate(sizes, 10000000))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(registry.open(mutate(sizes, 4))).rejects.toThrow('positions')
  })
})
