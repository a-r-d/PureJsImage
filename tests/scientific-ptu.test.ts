import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createPtuReader, ptuReader } from '../src/scientific/readers/ptu.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/events.ptu')
const records = fixture.indexOf('Header_End') + 48
const open = (source: ImageSource = new MemorySource(fixture), reader = ptuReader) =>
  new ScientificReaderRegistry([reader]).open({ primary: { id: 'scan', name: 'scan.ptu', source } })

const plane = async (
  dataset: ScientificDataset,
  delay?: number,
  region: Omit<ScientificPlaneReadRequest, 'displayAxes' | 'fixedIndices'> = {},
) => {
  const values: number[] = []
  for await (const b of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: delay === undefined ? [] : [{ axisId: 'delay', index: delay }],
    ...region,
  })) {
    const data = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let x = 0; x < b.width; x++) values.push(data.getUint32(x * 4))
    b.release?.()
  }
  return values
}
const series = async (dataset: ScientificDataset, x: number, y: number, start = 0, length = 8) => {
  if (!dataset.readSeries) throw new Error('Missing PTU histogram')
  const values: number[] = []
  for await (const b of dataset.readSeries({
    axisId: 'delay',
    fixedIndices: [
      { axisId: 'y', index: y },
      { axisId: 'x', index: x },
    ],
    start,
    length,
  })) {
    const data = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let i = 0; i < b.length; i++) values.push(data.getUint32(i * 4))
    b.release?.()
  }
  return values
}

const tag = (data: Buffer, key: string, value: number) => {
  const offset = data.indexOf(key)
  if (offset < 0) throw new Error('Unknown fixture tag')
  data.writeBigInt64LE(BigInt(value), offset + 40)
}

describe('PicoQuant PTU', () => {
  it('reconstructs line positions across two clock wraps and preserves photon counts', async () => {
    const doc = await open()
    expect(doc.metadata).toMatchObject({ records: 73, photons: 66, overflows: 2 })
    expect(doc.datasets.map(({ id }) => id)).toEqual(['intensity', 'decay'])
    const intensity = await doc.openDataset('intensity')
    const decay = await doc.openDataset('decay')
    expect(decay.descriptor).toMatchObject({
      sampleType: 'uint32',
      components: [{ unit: 'counts' }],
      metadata: { ptu: { detector: 1, ticksPerPixel: 32000 } },
      axes: [
        { id: 'x', length: 3, unit: 'µm', coordinates: { origin: 0, step: 0.5 } },
        { id: 'y', length: 2, unit: 'µm', coordinates: { origin: 0, step: 0.5 } },
        {
          id: 'delay',
          kind: 'time',
          length: 8,
          unit: 'ns',
          coordinates: { origin: 0, step: 1 },
          calibration: { locator: 'MeasDesc_Resolution' },
        },
      ],
    })
    expect(await plane(intensity)).toEqual([6, 8, 10, 12, 14, 16])
    expect(await plane(decay, 0)).toEqual([1, 2, 3, 4, 5, 6])
    expect(await plane(decay, 7)).toEqual([1, 1, 1, 1, 1, 1])
    expect(await series(decay, 0, 0)).toEqual([1, 2, 2, 0, 0, 0, 0, 1])
    expect(await series(decay, 2, 1)).toEqual([6, 7, 2, 0, 0, 0, 0, 1])
    expect(await series(decay, 1, 1, 1, 2)).toEqual([6, 2])
    await expect(plane(decay)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('uses the declared marker bits and an inclusive nanosecond gate', async () => {
    const data = Buffer.from(fixture)
    tag(data, 'ImgHdr_LineStart', 4)
    tag(data, 'ImgHdr_Frame', 1)
    data.writeUInt32LE(0xf0080000, records)
    data.writeUInt32LE(0xf0087700, records + 27 * 4)
    data.writeUInt32LE(0xf001ee00, records + 72 * 4)
    const doc = await open(
      new MemorySource(data),
      createPtuReader({ timeGate: { fromNs: 1, toNs: 2 } }),
    )
    const gate = await doc.openDataset('gate-1-2')
    expect(gate.readSeries).toBeUndefined()
    expect(gate.descriptor.metadata?.ptu).toMatchObject({
      timeGate: { fromNs: 1, toNs: 2, start: 1, length: 2 },
    })
    expect(await plane(gate)).toEqual([4, 5, 6, 7, 8, 9])
    await expect(
      open(undefined, createPtuReader({ timeGate: { fromNs: 8, toNs: 9 } })),
    ).rejects.toThrow(/no delay bins/)
  })

  it('indexes once and replays only the selected scan line', async () => {
    const reads: number[][] = []
    const source: ImageSource = {
      size: fixture.length,
      async read(offset, length) {
        reads.push([offset, length])
        return fixture.subarray(offset, offset + length)
      },
    }
    const doc = await open(source)
    const image = await doc.openDataset('intensity')
    const decay = await doc.openDataset('decay')
    reads.length = 0
    expect(await plane(image, undefined, { x: 1, y: 1, width: 2, height: 1 })).toEqual([14, 16])
    expect(reads.splice(0)).toEqual([[records + 28 * 4, 43 * 4]])
    expect(await series(decay, 2, 0, 0, 2)).toEqual([3, 4])
    expect(reads.splice(0)).toEqual([[records + 4, 25 * 4]])
    await expect(plane(image, undefined, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toEqual([])
  })

  it('keeps the overflow state across bounded event reads and counts beyond uint16', async () => {
    // Move the first rollover onto a read boundary by repeating the first photon.
    const extra = 262144 - 18
    const data = Buffer.concat([
      fixture.subarray(0, records + 4),
      Buffer.alloc(extra * 4),
      fixture.subarray(records + 4),
    ])
    for (let i = 0; i < extra; i++) data.writeUInt32LE(0x10000000, records + 4 + i * 4)
    tag(data, 'TTResult_NumberOfRecords', 73 + extra)
    const scratch = new Uint8Array(1048576)
    const source: ImageSource = {
      size: data.length,
      async read(offset, length) {
        expect(length).toBeLessThanOrEqual(scratch.length)
        scratch.set(data.subarray(offset, offset + length))
        return scratch.subarray(0, length)
      },
    }
    const doc = await open(source)
    const decay = await doc.openDataset('decay')
    expect(await plane(await doc.openDataset('intensity'))).toEqual([extra + 6, 8, 10, 12, 14, 16])
    expect(await series(decay, 0, 0, 0, 1)).toEqual([extra + 1])
    expect(await series(decay, 2, 0, 0, 3)).toEqual([3, 4, 2])
  })

  it.each([
    ['TTResultFormat_TTTRRecType', 0x10304, 'UNSUPPORTED_OPERATION'],
    ['ImgHdr_BiDirect', 1, 'UNSUPPORTED_OPERATION'],
    ['ImgHdr_SinCorrection', 1, 'UNSUPPORTED_OPERATION'],
    ['TTResult_NumberOfRecords', 74, 'INVALID_INPUT'],
    ['ImgHdr_Frame', 1, 'INVALID_INPUT'],
    ['ImgHdr_LineStart', 0, 'INVALID_INPUT'],
    ['ImgHdr_PixX', 0, 'INVALID_INPUT'],
    ['ImgHdr_PixX', 65537, 'LIMIT_EXCEEDED'],
    ['ImgHdr_PixY', 3, 'INVALID_INPUT'],
    ['File_Comment', 1048577, 'LIMIT_EXCEEDED'],
  ] as const)('checks the %s header tag', async (key, n, code) => {
    const data = Buffer.from(fixture)
    tag(data, key, n)
    await expect(open(new MemorySource(data))).rejects.toMatchObject({ code })
  })

  it.each([
    [0, 0xf0020000, /line stop/],
    [1, 0x20000000, /one PicoHarp detector/],
    [18, 0x1000fa00, /backwards/],
    [26, 0xf0027701, /whole sync ticks/],
    [27, 0xf0047700, /one frame/],
    [71, 0xf006ee00, /combined/],
    [72, 0xf0000000, /Incomplete/],
  ] as const)('rejects ambiguous record %i', async (i, word, error) => {
    const data = Buffer.from(fixture)
    data.writeUInt32LE(word, records + i * 4)
    await expect(open(new MemorySource(data))).rejects.toThrow(error)
  })

  it('requires a signed header, unique numeric tags, a valid time step and complete records', async () => {
    await expect(open(new MemorySource(new Uint8Array(128)))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    })
    await expect(open(new MemorySource(fixture.subarray(0, -1)))).rejects.toThrow(/record count/)
    const duplicate = Buffer.concat([fixture.subarray(0, 64), fixture.subarray(16)])
    await expect(open(new MemorySource(duplicate))).rejects.toThrow(/Ambiguous/)
    const data = Buffer.from(fixture)
    data.writeDoubleLE(Number.NaN, data.indexOf('MeasDesc_Resolution') + 40)
    await expect(open(new MemorySource(data))).rejects.toThrow(/tag value/)
  })
})
