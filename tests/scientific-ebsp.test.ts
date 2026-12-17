import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { ebspReader } from '../src/scientific/readers/ebsp.ts'
import { HostileSource } from './hostile-source.ts'

// Version 2, uint16, logical slots [0, missing, 2, 3] stored in order [2, 3, 0].
// Each pattern is 3 × 2 with value 100*slot + 10*y + x, aside from a saturated pixel.
const fixture = readFileSync('tests/fixtures/scientific-containers/scan.ebsp')
const registry = new ScientificReaderRegistry([ebspReader])
const input = (data: Uint8Array = fixture, name = 'scan.ebsp') => ({
  primary: { id: 'scan', name, source: new HostileSource(data) },
})

const read = async (dataset: ScientificDataset, index: number, x = 0) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['patternX', 'patternY'],
    fixedIndices: [{ axisId: 'pattern', index }],
    x,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
    for (let row = 0; row < block.height; row++) {
      for (let col = 0; col < block.width; col++) {
        const offset = row * block.stride
        values.push(
          block.format.sampleType === 'uint16'
            ? view.getUint16(offset + 2 * col)
            : view.getUint8(offset + col),
        )
      }
    }
    block.release?.()
  }
  return values
}

describe('Oxford binary EBSP', () => {
  it('keeps logical slots and beam positions across reordered records and missing patterns', async () => {
    const doc = await registry.open(input())
    const dataset = await doc.openDataset('patterns')
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'uint16',
      axes: [
        { id: 'patternX', length: 3 },
        { id: 'patternY', length: 2 },
        { id: 'pattern', length: 4 },
      ],
      metadata: {
        ebsp: {
          version: 2,
          missingPatterns: [1],
          beamX: [0, null, 0, 1.25],
          beamY: [0, null, 2.5, 2.5],
        },
      },
    })
    expect(await read(dataset, 0)).toEqual([0, 1, 2, 10, 11, 12])
    await expect(read(dataset, 1)).rejects.toThrow('Missing EBSP pattern 1')
    expect(await read(dataset, 3)).toEqual([300, 301, 302, 310, 311, 65535])
    await expect(read(dataset, 4)).rejects.toThrow('outside')
  })

  it('reads only the selected row spans after indexing', async () => {
    const context = input()
    const reads: number[][] = []
    const source = context.primary.source
    const doc = await registry.open({
      primary: {
        ...context.primary,
        source: {
          size: source.size,
          read(offset, length) {
            reads.push([offset, length])
            return source.read(offset, length)
          },
        },
      },
    })
    const dataset = await doc.openDataset('patterns')
    reads.length = 0
    expect(await read(dataset, 2, 1)).toEqual([201, 202, 211, 212])
    expect(reads).toEqual([
      [58, 4],
      [64, 4],
    ])
  })

  it('recognizes uint8 and a leading missing pattern across a table read boundary', async () => {
    const offset = 8 + 513 * 8
    const data = Buffer.alloc(offset + 16 + 6 + 18)
    data.writeBigInt64LE(-2n)
    data.writeBigUInt64LE(BigInt(offset), offset - 8)
    data.writeInt32LE(2, offset + 4)
    data.writeInt32LE(3, offset + 8)
    data.writeInt32LE(6, offset + 12)
    data.set([0, 1, 2, 3, 4, 255], offset + 16)
    data[offset + 22] = 1
    data[offset + 31] = 1
    const doc = await registry.open(input(data))
    const ds = await doc.openDataset('patterns')
    expect(ds.descriptor.sampleType).toBe('uint8')
    await expect(read(ds, 0)).rejects.toThrow('Missing EBSP pattern 0')
    expect(await read(ds, 512)).toEqual([0, 1, 2, 3, 4, 255])
  })

  it('requires both a file hint and the v2 marker and bounds table scans', async () => {
    const unsupported = Buffer.from(fixture)
    unsupported.writeBigInt64LE(-5n)
    expect(await ebspReader.probe(input(unsupported))).toEqual({ confidence: 0 })
    expect(await ebspReader.probe(input(fixture, 'other.img'))).toEqual({ confidence: 0 })
    await expect(ebspReader.open(input(unsupported))).rejects.toThrow('version 2')
    const tooMany = Buffer.alloc(8 + 65537 * 8)
    tooMany.writeBigInt64LE(-2n)
    await expect(registry.open(input(tooMany))).rejects.toThrow('65536')
    await expect(registry.open(input(fixture.subarray(0, -1)))).rejects.toThrow('contiguous')
  })

  it('stops indexing when a caller aborts during a beam position read', async () => {
    const controller = new AbortController()
    const { primary } = input()
    const reads: number[] = []
    const source = {
      size: primary.source.size,
      async read(offset: number, length: number) {
        reads.push(offset)
        if (offset === 68) controller.abort(new Error('Stop EBSP'))
        return primary.source.read(offset, length)
      },
    }
    await expect(
      ebspReader.open({ primary: { ...primary, source }, signal: controller.signal }),
    ).rejects.toThrow('Stop EBSP')
    expect(reads.at(-1)).toBe(68)
  })

  it.each([
    [8, 86, 'Duplicate'],
    [8, 133, 'misaligned'],
    [8, 180, 'outside'],
    [24, 8, 'outside'],
    [40, 1, 'Compressed'],
    [52, 13, 'byte count'],
    [86 + 4, 3, 'Inconsistent'],
    [132 + 12, 6, 'Inconsistent'],
    [68, 0, 'beam position'],
  ] as const)('rejects malformed int32 at offset %i set to %i', async (offset, value, message) => {
    const data = Buffer.from(fixture)
    data.writeInt32LE(value, offset)
    await expect(registry.open(input(data))).rejects.toThrow(message)
  })
})
