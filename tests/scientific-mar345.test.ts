import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { mar345Reader } from '../src/scientific/readers/mar345.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/detector.mar3450')
const marker = fixture.indexOf('\nCCP4')
const payload = fixture.indexOf('\n', marker + 1) + 1
const open = async (source: ImageSource = new MemorySource(fixture)) => {
  const doc = await new ScientificReaderRegistry([mar345Reader]).open({
    primary: { id: 'plate', name: 'plate.mar3450', source },
  })
  return doc.openDataset('image')
}

const read = async (
  dataset: ScientificDataset,
  region: Omit<ScientificPlaneReadRequest, 'displayAxes' | 'fixedIndices'> = {},
) => {
  const values: number[] = []
  for await (const b of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    ...region,
  })) {
    const data = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let x = 0; x < b.width; x++) values.push(data.getUint32(x * 4))
    b.release?.()
  }
  return values
}

// A constant image, encoded as groups of 128 signed 16-bit differences.
// All deltas after the very first are zero, even on new scan lines.
const flat = () => {
  const header = Buffer.from(fixture.subarray(0, 4096))
  header.writeUInt32LE(1024, 4)
  header.writeUInt32LE(0, 8)
  header.writeUInt32LE(1024 * 256, 20)
  header.write('FORMAT 1024 PCK 262144'.padEnd(64), header.indexOf('FORMAT'))
  header.write('HIGH 0'.padEnd(64), header.indexOf('HIGH'))
  const fields = Buffer.from('\nCCP4 packed image, X: 1024, Y: 0256\n')
  const group = 6 + 128 * 16
  const bytes = Buffer.alloc((group * 2048) / 8)
  for (let bit = 0; bit < bytes.length * 8; bit += group)
    bytes.writeUInt16LE(55 << (bit & 7), bit >>> 3)
  bytes[0] = 55 | 64
  return Buffer.concat([header, fields, bytes])
}

describe('MAR345 PCK detector images', () => {
  it('matches the FabIO 2026.6.0 non-square map, signed predictor and one-based HIGH positions', async () => {
    const image = await open()
    expect(image.descriptor).toMatchObject({
      sampleType: 'uint32',
      metadata: {
        mar345: {
          highCount: 2,
          byteOrder: 'little-endian',
          wavelengthAngstrom: 0.71073,
          distanceMm: 50,
        },
      },
      axes: [
        { id: 'x', length: 8, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 0.1 } },
        { id: 'y', length: 4, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 0.15 } },
      ],
    })
    const expected = Array.from({ length: 32 }, (_, i) => i)
    expected[9] = 100000
    expected[18] = 32768
    expected[23] = 999999
    expect(await read(image)).toEqual(expected)
    expect(await read(image, { x: 1, y: 1, width: 2, height: 2 })).toEqual([100000, 10, 17, 32768])
    expect(await read(image, { x: 7, y: 2, width: 1 })).toEqual([999999, 31])
    await expect(read(image, { x: 8 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('swaps only the header and HIGH table, and accepts an unpadded table', async () => {
    const data = Buffer.concat([fixture.subarray(0, 4112), fixture.subarray(marker)])
    data.subarray(0, 64).swap32()
    data.subarray(4096, 4112).swap32()
    const image = await open(new MemorySource(data))
    expect(image.descriptor.metadata?.mar345).toMatchObject({ byteOrder: 'big-endian' })
    expect(await read(image)).toEqual(await read(await open()))
  })

  it('preserves unaligned groups across reads and stops at the last requested row', async () => {
    const bytes = flat()
    const scratch = new Uint8Array(131072)
    const reads: number[][] = []
    const source: ImageSource = {
      size: bytes.length,
      async read(offset, length) {
        expect(length).toBeLessThanOrEqual(scratch.length)
        reads.push([offset, length])
        scratch.set(bytes.subarray(offset, offset + length))
        return scratch.subarray(0, length)
      },
    }
    const image = await open(source)
    reads.length = 0
    expect(await read(image, { width: 2, height: 1 })).toEqual([1, 1])
    expect(reads.splice(0)).toEqual([[bytes.indexOf('\n', 4097) + 1, 131072]])
    expect(await read(image, { x: 1022, y: 254 })).toEqual([1, 1, 1, 1])
    expect(reads.length).toBeGreaterThan(2)
    reads.length = 0
    await expect(read(image, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toEqual([])
  })

  it('handles zero-width and 32-bit differences without feeding HIGH values into later rows', async () => {
    for (const bits of [0, 4, 5, 6, 7, 8, 16, 32]) {
      const packed = Buffer.alloc(Math.ceil((6 + 32 * bits) / 8))
      packed[0] = 5 + 8 * [0, 4, 5, 6, 7, 8, 16, 32].indexOf(bits)
      const image = await open(
        new MemorySource(Buffer.concat([fixture.subarray(0, payload), packed])),
      )
      const expected = new Array<number>(32).fill(0)
      expected[9] = 100000
      expected[23] = 999999
      expect(await read(image)).toEqual(expected)
    }
  })

  it.each([
    [4, 0, 'INVALID_INPUT'],
    [8, 3, 'INVALID_INPUT'],
    [12, 2, 'UNSUPPORTED_OPERATION'],
    [20, 8 * 8193, 'LIMIT_EXCEEDED'],
    [24, 110, 'INVALID_INPUT'],
    [4096, 0, 'INVALID_INPUT'],
    [4096, 33, 'INVALID_INPUT'],
    [4100, 65535, 'INVALID_INPUT'],
    [4104, 10, 'INVALID_INPUT'],
    [4112, 1, 'INVALID_INPUT'],
  ] as const)('validates header or HIGH word at byte %i', async (offset, value, code) => {
    const bytes = Buffer.from(fixture)
    bytes.writeUInt32LE(value, offset)
    await expect(open(new MemorySource(bytes))).rejects.toMatchObject({ code })
  })

  it('rejects conflicting packed dimensions and PCK v2', async () => {
    const bytes = Buffer.from(fixture)
    bytes.write('0005', bytes.indexOf('0004', marker))
    await expect(open(new MemorySource(bytes))).rejects.toThrow(/PCK dimensions/)
    bytes.write('\nCCP4 packed image V2', marker)
    await expect(open(new MemorySource(bytes))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('rejects truncated groups, oversized runs and trailing packed data', async () => {
    const tooLong = Buffer.from(fixture)
    tooLong[payload] = 63
    for (const bytes of [
      tooLong,
      fixture.subarray(0, -1),
      Buffer.concat([fixture, Buffer.from([1])]),
    ]) {
      const image = await open(new MemorySource(bytes))
      await expect(read(image)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})
