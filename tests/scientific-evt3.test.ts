import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createEvidenceSession } from '../src/evidence.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { getScientificDatasetIdentity, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createEvt3Reader, evt3Reader, selectEvt3Window } from '../src/scientific/readers/evt3.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/events.raw')
const prefix = '% evt 3.0\n% geometry 32x2\n'
const stream = (words: readonly number[], header = prefix) => {
  const data = Buffer.alloc(header.length + 2 * words.length)
  data.write(header)
  for (const [i, word] of words.entries()) data.writeUInt16LE(word, header.length + 2 * i)
  return new MemorySource(data)
}
const open = (source: ImageSource = new MemorySource(fixture), reader = evt3Reader) =>
  new ScientificReaderRegistry([reader]).open({
    primary: { id: 'events', name: 'events.raw', source },
  })
const plane = async (
  dataset: ScientificDataset,
  region: Omit<ScientificPlaneReadRequest, 'displayAxes' | 'fixedIndices'> = {},
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    ...region,
  })) {
    const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++) values.push(data.getUint32(y * block.stride + x * 4))
    block.release?.()
  }
  return values
}

describe('Prophesee EVT3', () => {
  it('conserves CD counts across scalar and vector words while ignoring triggers and monitoring data', async () => {
    const doc = await open()
    expect(doc.datasets.map(({ id }) => id)).toEqual(['all', 'on', 'off'])
    expect(doc.metadata).toMatchObject({
      width: 32,
      height: 2,
      words: 42,
      events: 17,
      onEvents: 11,
      offEvents: 6,
      firstUs: 16777214,
      lastUs: 16777217,
      rollovers: 1,
    })
    const all = await doc.openDataset('all')
    expect(all.descriptor).toMatchObject({
      sampleType: 'uint32',
      components: [{ unit: 'counts' }],
      axes: [
        { id: 'x', length: 32, coordinates: { type: 'index' } },
        { id: 'y', length: 2, coordinates: { type: 'index' } },
      ],
    })
    const on = await plane(await doc.openDataset('on'))
    const off = await plane(await doc.openDataset('off'))
    expect(await plane(all)).toEqual(on.map((n, i) => n + (off[i] ?? 0)))
    expect(await plane(all, { width: 4 })).toEqual([3, 2, 1, 2, 2, 0, 1, 1])
    expect(await plane(all, { x: 23, y: 1, width: 9 })).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 2])
    expect(on[32 + 12]).toBe(1)
    expect(on.reduce((sum, n) => sum + n)).toBe(11)
    expect(off.reduce((sum, n) => sum + n)).toBe(6)
  })

  it('includes both endpoints of the unwrapped window and preserves separate map identities', async () => {
    const timeWindow = { fromUs: 16777215, toUs: 16777216 }
    const doc = await open(undefined, createEvt3Reader({ timeWindow }))
    const on = await doc.openDataset('on-16777215-16777216')
    expect(on.descriptor.metadata?.evt3).toMatchObject({ polarity: 'on', timeWindow })
    expect(await plane(on, { width: 4 })).toEqual([0, 2, 0, 0, 1, 0, 0, 1])
    expect(await plane(await doc.openDataset('off-16777215-16777216'), { width: 4 })).toEqual([
      1, 0, 1, 0, 1, 0, 1, 0,
    ])
    const next = selectEvt3Window(doc, { fromUs: 16777216, toUs: 16777217 })
    const other = await next.openDataset('on-16777216-16777217')
    expect(getScientificDatasetIdentity(on)).not.toEqual(getScientificDatasetIdentity(other))
    expect(await plane(other, { width: 4 })).toEqual([0, 2, 0, 1, 0, 0, 0, 0])
    expect(await plane(on, { width: 4 })).toEqual([0, 2, 0, 0, 1, 0, 0, 1])
    await expect(next.openDataset('on')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('restarts between vectors with the saved row, polarity, base X and wrapped timestamp', async () => {
    // The first non-empty vector is in the second 128 KiB block. The first
    // block has no CD events inside the selected interval and must be skipped.
    const words = new Array<number>(65536).fill(0x8fff)
    words.splice(0, 4, 0x8fff, 0x6ffe, 0x0000, 0x2001)
    words.splice(-5, 5, 0x8000, 0x6002, 0x0001, 0x3800, 0x4000)
    words.push(0x4001, 0x5080, 0x6003, 0x200e)
    const input = stream(words)
    const reads: number[][] = []
    const source: ImageSource = {
      size: input.size,
      async read(offset, length) {
        reads.push([offset, length])
        return input.read(offset, length)
      },
    }
    const recording = await open(source)
    reads.length = 0
    const doc = selectEvt3Window(recording, { fromUs: 16777218, toUs: 16777218 })
    const on = await doc.openDataset('on-16777218-16777218')
    const none = selectEvt3Window(doc, { fromUs: 0, toUs: 1 })
    expect(await plane(await none.openDataset('all-0-1'), { width: 1 })).toEqual([0, 0])
    expect(reads).toEqual([])
    for (const x of [12, 31, 12]) {
      expect(await plane(on, { x, width: 1 })).toEqual([0, 1])
      expect(reads.splice(0)).toEqual([[prefix.length + 131072, 8]])
    }
    await expect(plane(on, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(plane(on, { x: 32 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(reads).toEqual([])
  })

  it('handles an evidence-wrapped document and low words that arrive out of order', async () => {
    const source = stream(
      [0x8000, 0x600a, 0, 0x2801, 0x8000, 0x2802, 0x6009, 0x2003],
      '% format EVT3;width=4;height=1\r\n% end\r\n',
    )
    const evidence = createEvidenceSession({ mode: 'summary' })
    const doc = await new ScientificReaderRegistry([evt3Reader]).open({
      primary: { id: 'camera', source },
      evidence: evidence.context,
    })
    expect(doc.metadata).toMatchObject({ firstUs: 9, lastUs: 10, events: 3 })
    const earlier = selectEvt3Window(doc, { fromUs: 9, toUs: 9 })
    expect(await plane(await earlier.openDataset('all-9-9'))).toEqual([0, 0, 0, 1])
    const later = selectEvt3Window(doc, { fromUs: 10, toUs: 10 })
    expect(await plane(await later.openDataset('all-10-10'))).toEqual([0, 1, 1, 0])
    evidence.finalize()
  })

  it('counts more than 65535 events at a pixel and enforces word, header and expanded-event limits', async () => {
    const words = [0x8000, 0x6000, 0, ...new Array<number>(65538).fill(0x2800)]
    const doc = await open(stream(words))
    expect(await plane(await doc.openDataset('on'), { width: 1 })).toEqual([65538, 0])
    await expect(
      open(stream([0x8000, 0x6000, 0, 0x3000, 0x4fff]), createEvt3Reader({ maxEvents: 11 })),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(
      open(stream([], `${prefix}% comment ${'x'.repeat(16384)}\n`)),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const source: ImageSource = {
      size: 536870912 + fixture.length,
      async read(offset, length) {
        expect(offset).toBe(0)
        const data = new Uint8Array(length)
        data.set(fixture)
        return data
      },
    }
    await expect(open(source)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it.each([
    [[0x6001], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0x2000], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0, 0x8001, 0x2000], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 2, 0x2000], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0, 0x2820], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0, 0x301f, 0x4002], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0, 0x4001], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0, 0x3000, 0x5100], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0, 0x2001, 0x3800], 'INVALID_INPUT'],
    [[0x8000, 0x6001, 0, 0x2001, 0xf000], 'INVALID_INPUT'],
    [[0x8002, 0x8001], 'UNSUPPORTED_OPERATION'],
    [[0x8000, 0x6001, 0, 0x2001, 0x0800], 'UNSUPPORTED_OPERATION'],
    [[0x8000, 0x6001, 0, 0x9000], 'UNSUPPORTED_OPERATION'],
  ] as const)('rejects invalid or unsupported state transitions in %j', async (words, code) => {
    await expect(open(stream(words))).rejects.toMatchObject({ code })
  })

  it.each([
    ['% format EVT3;width=31;height=2\n', 'INVALID_INPUT'],
    ['% geometry 32x2\n', 'INVALID_INPUT'],
    ['% format EVT2\n', 'UNSUPPORTED_OPERATION'],
    ['% byte_order big-endian\n', 'UNSUPPORTED_OPERATION'],
  ])('validates header field %s', async (field, code) => {
    const words = [0x8000, 0x6000, 0, 0x2800]
    await expect(open(stream(words, prefix + field))).rejects.toMatchObject({ code })
  })

  it('rejects unrelated RAW files, incomplete words and invalid selections', async () => {
    await expect(open(stream([0x8000, 0x6000, 0, 0x2001], ''))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    })
    await expect(open(new MemorySource(fixture.subarray(0, -1)))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    for (const maxEvents of [0, 2.5, 268435457])
      expect(() => createEvt3Reader({ maxEvents })).toThrow()
    for (const fromUs of [-1, 0.5, 2, Number.NaN]) {
      expect(() => createEvt3Reader({ timeWindow: { fromUs, toUs: 1 } })).toThrow()
    }
  })
})
