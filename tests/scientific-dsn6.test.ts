import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { dsn6Reader } from '../src/scientific/readers/dsn6.ts'
import { mrcReader } from '../src/scientific/readers/mrc.ts'
import { MemorySource } from '../src/source.ts'

// Equivalent synthetic 10×9×9 maps. CCP4 stores linear float32 values.
// The two block formats store x+3y+11z with Plus 20, Prod 2, padding 255.
const fixture = (ext = 'dsn6') =>
  readFileSync(`tests/fixtures/scientific-containers/density.${ext}`)
const context = (bytes: Uint8Array) => ({ primary: { id: 'map', source: new MemorySource(bytes) } })
const registry = new ScientificReaderRegistry([mrcReader, dsn6Reader])
const read = async (
  dataset: ScientificDataset,
  displayAxes: readonly [string, string],
  fixed: string,
  index: number,
  roi: Partial<ScientificPlaneReadRequest> = {},
) => {
  const values: number[] = []
  for await (const b of dataset.readPlane({
    displayAxes,
    fixedIndices: [{ axisId: fixed, index }],
    ...roi,
  })) {
    const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let y = 0; y < b.height; y++)
      for (let x = 0; x < b.width; x++) {
        const row = y * b.stride
        values.push(
          b.format.sampleType === 'float32'
            ? view.getFloat32(row + x * 4)
            : view.getFloat64(row + x * 8),
        )
      }
    b.release?.()
  }
  return values
}
describe('DSN6 and BRIX', () => {
  it.each(['dsn6', 'brix', 'little'])(
    'matches all CCP4 planes and physical placement for %s',
    async (variant) => {
      const input = variant === 'little' ? fixture().swap16() : fixture(variant)
      const doc = await registry.open(context(input))
      const data = await doc.openDataset('field')
      const ccp4 = await (await registry.open(context(fixture('ccp4')))).openDataset('volume')
      expect(doc.metadata.dsn6).toMatchObject({
        origin: [-1, 1.5, -2],
        start: [-2, 3, -4],
        cell: [8, 9, 8],
        angles: [90, 90, 90],
        grid: [16, 18, 16],
        extent: [10, 9, 9],
      })
      for (const { id, length, coordinates, unit } of ccp4.descriptor.axes)
        expect(data.descriptor.axes.find((a) => a.id === id)).toMatchObject({
          length,
          coordinates,
          unit,
        })
      for (let z = 0; z < 9; z++)
        expect(await read(data, ['x', 'y'], 'z', z)).toEqual(await read(ccp4, ['x', 'y'], 'z', z))
    },
  )
  it('selects transposed and cross-section regions across all block boundaries', async () => {
    const data = await (await dsn6Reader.open(context(fixture()))).openDataset('field')
    for (const [a, b, c, dx, dy, dz] of [
      ['x', 'y', 'z', 1, 3, 11],
      ['y', 'x', 'z', 3, 1, 11],
      ['x', 'z', 'y', 1, 11, 3],
      ['z', 'x', 'y', 11, 1, 3],
      ['y', 'z', 'x', 3, 11, 1],
      ['z', 'y', 'x', 11, 3, 1],
    ] as const) {
      const values = await read(data, [a, b], c, 8, { x: 7, y: 7, width: 2, height: 2 })
      const first = (7 * dx + 7 * dy + 8 * dz - 20) / 2
      expect(values).toEqual([first, first + dx / 2, first + dy / 2, first + (dx + dy) / 2])
    }
  })
  it('reads one header and one block for a crop at the last voxel', async () => {
    const bytes = fixture('brix')
    const reads: number[][] = []
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        reads.push([offset, length])
        return bytes.subarray(offset, offset + length)
      },
    }
    const data = await (await dsn6Reader.open({ primary: { id: 'map', source } })).openDataset(
      'field',
    )
    expect(await read(data, ['x', 'y'], 'z', 8, { x: 9, y: 8, width: 1, height: 1 })).toEqual([
      50.5,
    ])
    expect(reads).toEqual([
      [0, 512],
      [4096, 512],
    ])
  })
  it('retains Cartesian origin and grid vectors for a skewed cell', async () => {
    const bytes = fixture()
    bytes.writeInt16BE(6000, 28)
    const doc = await dsn6Reader.open(context(bytes))
    expect(doc.metadata.dsn6).toMatchObject({
      gridVectors: [
        [0.5, 0, 0],
        [expect.closeTo(0.25), expect.closeTo(Math.sqrt(3) / 4), 0],
        [0, 0, 0.5],
      ],
      origin: [expect.closeTo(-0.25), expect.closeTo((3 * Math.sqrt(3)) / 4), -2],
    })
  })
  it('rejects invalid scaling, block counts, malformed text and degenerate cells', async () => {
    for (const [offset, value] of [
      [6, -1],
      [12, 0],
      [24, 0],
      [28, 18000],
      [30, 0],
      [34, 0],
      [36, 4],
    ] as const) {
      const input = fixture()
      input.writeInt16BE(value, offset)
      expect((await dsn6Reader.probe(context(input))).confidence).toBe(0)
      await expect(dsn6Reader.open(context(input))).rejects.toThrow()
    }
    const invalid = fixture('brix')
    invalid[5] = 0
    await expect(dsn6Reader.open(context(invalid))).rejects.toThrow('BRIX')
    await expect(dsn6Reader.open(context(fixture().subarray(0, -512)))).rejects.toThrow(
      'block count',
    )
    const data = await (await dsn6Reader.open(context(fixture()))).openDataset('field')
    await expect(read(data, ['x', 'y'], 'z', 2, { signal: AbortSignal.abort() })).rejects.toThrow()
  })
})
