import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { getScientificDatasetIdentity, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createSdtReader, sdtReader } from '../src/scientific/readers/sdt.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/decay.sdt')
const scan = fixture.readUInt32LE(24)
const page = fixture.readUInt32LE(14)
const start = fixture.readUInt32LE(page + 2)
const gate = createSdtReader({ timeGate: { fromNs: 0.5, toNs: 2.5 } })
const open = async (reader = sdtReader, source: ImageSource = new MemorySource(fixture)) => {
  const doc = await new ScientificReaderRegistry([reader]).open({
    primary: { id: 'scan', name: 'scan.sdt', source },
  })
  return doc.openDataset(doc.datasets[0]?.id ?? '')
}

const plane = async (
  dataset: ScientificDataset,
  delay?: number,
  region: Omit<ScientificPlaneReadRequest, 'displayAxes' | 'fixedIndices'> = {},
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: delay === undefined ? [] : [{ axisId: 'delay', index: delay }],
    ...region,
  })) {
    const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.width; i++)
      values.push(
        block.format.sampleType === 'uint16' ? data.getUint16(i * 2) : data.getUint32(i * 4),
      )
    block.release?.()
  }
  return values
}
const series = async (dataset: ScientificDataset, x: number, y: number, start = 0, length = 4) => {
  if (!dataset.readSeries) throw new Error('Missing SDT decay')
  const values: number[] = []
  for await (const block of dataset.readSeries({
    axisId: 'delay',
    fixedIndices: [
      { axisId: 'y', index: y },
      { axisId: 'x', index: x },
    ],
    start,
    length,
  })) {
    const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++) values.push(data.getUint16(i * 2))
    block.release?.()
  }
  return values
}

describe('Becker & Hickl SDT', () => {
  it('reads raw decay bins and calibrated delay coordinates in pixel order', async () => {
    const dataset = await open()
    expect(getScientificDatasetIdentity(dataset)?.datasetId).toBe('decay')
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'uint16',
      components: [{ unit: 'counts' }],
      axes: [
        { id: 'x', length: 3 },
        { id: 'y', length: 2 },
        {
          id: 'delay',
          kind: 'time',
          length: 16,
          unit: 'ns',
          coordinates: { type: 'linear', origin: 0, step: (Math.fround(3.2e-8) * 1e9) / 32 },
          calibration: { kind: 'derived', resourceId: 'scan' },
        },
      ],
    })
    expect(await series(dataset, 0, 0)).toEqual([100, 1, 10, 103])
    expect(await series(dataset, 2, 1)).toEqual([600, 6, 60, 603])
    expect(await plane(dataset, 1)).toEqual([1, 2, 3, 4, 5, 6])
    expect(await plane(dataset, 15)).toEqual([115, 215, 315, 415, 515, 615])
    expect(await plane(dataset, 2, { x: 1, width: 2 })).toEqual([20, 30, 50, 60])
    await expect(plane(dataset)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('sums only selected bins, includes exact endpoints and keeps uint32 totals', async () => {
    const gated = await open(gate)
    expect(getScientificDatasetIdentity(gated)?.datasetId).toBe('gate-0.5-2.5')
    expect(gated.descriptor).toMatchObject({
      axes: [{ id: 'x' }, { id: 'y' }],
      sampleType: 'uint32',
      metadata: { sdt: { timeGate: { fromNs: 0.5, toNs: 2.5, start: 1, length: 2 } } },
    })
    expect(gated.readSeries).toBeUndefined()
    expect(await plane(gated)).toEqual([11, 22, 33, 44, 55, 66])
    const data = Buffer.from(fixture)
    data.writeUInt16LE(65535, start + 2)
    data.writeUInt16LE(65534, start + 4)
    const step = (Math.fround(3.2e-8) * 1e9) / 32
    const exact = createSdtReader({ timeGate: { fromNs: step, toNs: 2 * step } })
    expect(await plane(await open(exact, new MemorySource(data)))).toEqual([
      131069, 22, 33, 44, 55, 66,
    ])
    expect(await plane(await open(createSdtReader({ timeGate: { fromNs: 0, toNs: 0 } })))).toEqual([
      100, 200, 300, 400, 500, 600,
    ])
  })
  it('opens without loading counts, reads narrow windows and honors cancellation', async () => {
    const reads: number[][] = []
    const scratch = new Uint8Array(fixture.length)
    const source: ImageSource = {
      size: fixture.length,
      async read(offset, length) {
        reads.push([offset, length])
        scratch.fill(0)
        scratch.set(fixture.subarray(offset, offset + length))
        return scratch.subarray(0, length)
      },
    }
    const raw = await open(sdtReader, source)
    const gated = await open(gate, source)
    expect(
      reads.splice(0).every(([offset, length]) => (offset ?? 0) + (length ?? 0) <= start),
    ).toBe(true)
    expect(await series(raw, 2, 1, 13, 3)).toEqual([613, 614, 615])
    expect(reads.splice(0)).toEqual([[fixture.length - 6, 6]])
    expect(await plane(gated, undefined, { x: 2, y: 1, width: 1, height: 1 })).toEqual([66])
    expect(reads.splice(0)).toEqual([[start + 5 * 32 + 2, 4]])
    await expect(plane(gated, undefined, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toEqual([])
  })
  it('rejects invalid gates and intervals without a calibrated bin', async () => {
    for (const fromNs of [-1, Number.NaN, 3])
      expect(() => createSdtReader({ timeGate: { fromNs, toNs: 2 } })).toThrow(/finite/)
    await expect(open(createSdtReader({ timeGate: { fromNs: 0.1, toNs: 0.5 } }))).rejects.toThrow(
      /no delay bins/,
    )
  })
  it('rejects damaged checksums, signatures and incomplete data', async () => {
    const bad = Buffer.from(fixture)
    bad.writeUInt16LE(0, 40)
    await expect(open(sdtReader, new MemorySource(bad))).rejects.toThrow(/checksum/)
    await expect(open(sdtReader, new MemorySource(fixture.subarray(0, -1)))).rejects.toThrow(
      /extent/,
    )
    await expect(open(sdtReader, new MemorySource(new Uint8Array(128)))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    })
  })
  it.each([
    [18, 2, 'UNSUPPORTED_OPERATION'],
    [24, 42, 'INVALID_INPUT'],
    [scan + 36, 3, 'UNSUPPORTED_OPERATION'],
    [scan + 68, 0, 'INVALID_INPUT'],
    [scan + 82, 15, 'INVALID_INPUT'],
    [scan + 173, 4, 'INVALID_INPUT'],
    [scan + 181, 2, 'UNSUPPORTED_OPERATION'],
    [page + 10, 0x1010, 'UNSUPPORTED_OPERATION'],
    [page + 12, 1, 'INVALID_INPUT'],
    [page + 18, 16, 'INVALID_INPUT'],
  ] as const)('checks metadata at byte offset %i', async (offset, value, code) => {
    const bad = Buffer.from(fixture)
    bad.writeUInt16LE(value, offset)
    let checksum = 0x55aa
    for (let i = 0; i < 40; i += 2) checksum -= bad.readUInt16LE(i)
    bad.writeUInt16LE(checksum & 65535, 40)
    await expect(open(sdtReader, new MemorySource(bad))).rejects.toMatchObject({ code })
  })
})
