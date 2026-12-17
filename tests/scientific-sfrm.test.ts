import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { sfrmReader } from '../src/scientific/readers/sfrm.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/detector.sfrm')
const start = 15 * 512
const field = (data: Buffer, name: string, value: string) => {
  const pos = data.indexOf(`${name.padEnd(7)}:`)
  if (pos < 0) throw new Error('Unknown fixture field')
  data.write(value.padEnd(72), pos + 8)
}
const open = async (source: ImageSource = new MemorySource(fixture)) => {
  const doc = await new ScientificReaderRegistry([sfrmReader]).open({
    primary: { id: 'sfrm', name: 'scan.sfrm', source },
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
    for (let x = 0; x < b.width; x++) values.push(data.getInt32(x * 4))
    b.release?.()
  }
  return values
}

describe('Bruker FORMAT 100 SFRM', () => {
  it('restores signed underflows, chained overflows and the NEXP baseline as in FabIO 2026.6.0', async () => {
    const dataset = await open()
    expect(dataset.descriptor).toMatchObject({
      axes: [
        { id: 'x', length: 4 },
        { id: 'y', length: 2 },
      ],
      sampleType: 'int32',
      metadata: { sfrm: { bytes: 1, baseline: 32, underflows: 2, over16: 3, over32: 2 } },
    })
    expect(await read(dataset)).toEqual([-5, 33, 34, 12, 532, 41, 2, 88032])
    const wide = Buffer.from(fixture)
    field(wide, 'NPIXELB', '1 4')
    wide.writeInt32LE(-521000, start + 8)
    wide.writeInt32LE(12, start + 12)
    expect(await read(await open(new MemorySource(wide)), { height: 1 })).toEqual([
      -521000, 33, 34, 12,
    ])
  })

  it('handles 16-bit bases where 255 is a normal count and only 65535 indexes the signed table', async () => {
    const data = Buffer.concat([fixture.subarray(0, start), Buffer.alloc(48)])
    field(data, 'NPIXELB', '2 2')
    field(data, 'NOVERFL', '2 0 2')
    for (const [i, value] of [0, 255, 65535, 4, 5, 0, 65535, 1000].entries())
      data.writeUInt16LE(value, start + 2 * i)
    data.writeInt16LE(-570, start + 16)
    data.writeInt16LE(1, start + 18)
    data.writeInt32LE(123456, start + 32)
    data.writeInt32LE(-100, start + 36)
    const image = await open(new MemorySource(data))
    expect(await read(image)).toEqual([-570, 287, 123488, 36, 37, 1, -68, 1032])
  })

  it('distinguishes disabled underflows from zero table entries and retains ordinary endpoint values', async () => {
    const data = Buffer.concat([
      fixture.subarray(0, start),
      Buffer.from([0, 1, 255, 255, 20, 21, 255, 22]),
      Buffer.alloc(32),
    ])
    field(data, 'NOVERFL', '-1 3 2')
    for (const [i, value] of [520, 65535, 65535].entries())
      data.writeUInt16LE(value, start + 8 + i * 2)
    data.writeInt32LE(67322, start + 24)
    data.writeInt32LE(-105, start + 28)
    expect(await read(await open(new MemorySource(data)))).toEqual([
      0, 1, 520, 67322, 20, 21, -105, 22,
    ])
    field(data, 'NOVERFL', '0 0 0')
    const raw = await open(new MemorySource(data.subarray(0, start + 8)))
    expect(await read(raw)).toEqual([32, 33, 287, 287, 52, 53, 287, 54])
  })

  it('retains only corrected positions and reads exact cropped rows from a reusable scratch buffer', async () => {
    const reads: number[][] = []
    const scratch = new Uint8Array(start)
    const source: ImageSource = {
      size: fixture.length,
      async read(offset, length) {
        reads.push([offset, length])
        scratch.set(fixture.subarray(offset, offset + length))
        return scratch.subarray(0, length)
      },
    }
    const image = await open(source)
    reads.length = 0
    expect(await read(image, { x: 2, width: 2 })).toEqual([34, 12, 2, 88032])
    expect(reads.splice(0)).toEqual([
      [start + 2, 2],
      [start + 6, 2],
    ])
    expect(await read(image, { x: 3, y: 1 })).toEqual([88032])
    expect(reads.splice(0)).toEqual([[start + 7, 1]])
    await expect(read(image, { x: 4 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(read(image, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toEqual([])
  })

  it.each([
    ['VERSION', '17', 'UNSUPPORTED_OPERATION'],
    ['HDRBLKS', '520', 'LIMIT_EXCEEDED'],
    ['NPIXELB', '4 1', 'UNSUPPORTED_OPERATION'],
    ['NROWS', '65536', 'LIMIT_EXCEEDED'],
    ['LONGORD', '1', 'UNSUPPORTED_OPERATION'],
    ['WORDORD', '1', 'UNSUPPORTED_OPERATION'],
    ['LINEAR', '1.5 0', 'UNSUPPORTED_OPERATION'],
    ['TRAILER', '2', 'UNSUPPORTED_OPERATION'],
    ['COMPRES', 'compressed', 'UNSUPPORTED_OPERATION'],
    ['NOVERFL', '-2 3 2', 'INVALID_INPUT'],
    ['NOVERFL', '2 2 3', 'INVALID_INPUT'],
    ['NOVERFL', '2 2 2', 'INVALID_INPUT'],
    ['NOVERFL', '2 3 1', 'INVALID_INPUT'],
    ['NOVERFL', '1 3 2', 'INVALID_INPUT'],
    ['NOVERFL', '2 4 2', 'INVALID_INPUT'],
    ['NEXP', '2 599 2147483000', 'INVALID_INPUT'],
  ])('validates %s = %s', async (name, value, code) => {
    const data = Buffer.from(fixture)
    field(data, name, value)
    await expect(open(new MemorySource(data))).rejects.toMatchObject({ code })
  })
  it('rejects truncated and appended tables, duplicate structural fields and shifted correction markers', async () => {
    const duplicate = Buffer.from(fixture)
    duplicate.write('NCOLS  :4'.padEnd(80), start - 80)
    const missing = Buffer.from(fixture)
    missing[start + 4] = 1
    for (const data of [
      fixture.subarray(0, -1),
      Buffer.concat([fixture, Buffer.alloc(16)]),
      duplicate,
      missing,
    ])
      await expect(open(new MemorySource(data))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
