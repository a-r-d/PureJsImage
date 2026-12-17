import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createSegyReader, segyReader } from '../src/scientific/readers/segy.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/survey.sgy')
const registry = new ScientificReaderRegistry([segyReader])
const context = (source: ImageSource) => ({
  primary: { id: 'seismic', name: 'survey.sgy', source },
})
const input = (bytes: Uint8Array) => context(new MemorySource(bytes))
const edit = (change: (view: DataView) => void) => {
  const bytes = Uint8Array.from(fixture)
  change(new DataView(bytes.buffer))
  return input(bytes)
}
const selection: ScientificPlaneReadRequest = {
  displayAxes: ['sample', 'crossline'],
  fixedIndices: [{ axisId: 'inline', index: 1 }],
  x: 1,
  y: 1,
  width: 2,
  height: 2,
}
const read = async (dataset: ScientificDataset, request = selection) => {
  const result: number[] = []
  for await (const block of dataset.readPlane(request)) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const type = block.format.sampleType
    for (let i = 0; i < view.byteLength; i += rasterSampleBytes(type))
      result.push(readRasterSample(block.data, view, i, type))
    block.release?.()
  }
  return result
}

const singleTrace = (format: number, words: number[], little = false) => {
  const size = format === 8 ? 1 : 4
  const bytes = new Uint8Array(3840 + words.length * size)
  const h = new DataView(bytes.buffer)
  h.setUint16(3216, 500, little)
  h.setUint16(3220, words.length, little)
  h.setUint16(3224, format, little)
  h.setInt32(3788, 11, little)
  h.setInt32(3792, 17, little)
  for (const [index, word] of words.entries()) {
    if (size === 1) h.setInt8(3840 + index, word)
    else h.setUint32(3840 + 4 * index, word, little)
  }
  return input(bytes)
}
const full = { displayAxes: ['sample', 'crossline'], fixedIndices: [] } as const

describe('SEG-Y post-stack sections', () => {
  it('sorts trace labels, rescales delay and positions, and bounds sample reads', async () => {
    const ranges: number[][] = []
    const doc = await registry.open(
      context({
        size: fixture.length,
        async read(at, length) {
          ranges.push([at, length])
          return fixture.subarray(at, at + length)
        },
      }),
    )
    const ds = await doc.openDataset('seismic')
    expect(ds.descriptor.sampleType).toBe('int16')
    expect(ds.descriptor.axes).toMatchObject([
      {
        id: 'sample',
        length: 4,
        unit: 'ms',
        coordinates: { type: 'linear', origin: -1.5, step: 2 },
      },
      { id: 'crossline', length: 3, coordinates: { type: 'lookup', values: [50, 53, 56] } },
      { id: 'inline', length: 2, coordinates: { type: 'lookup', values: [11, 13] } },
    ])
    expect(doc.metadata.segy).toMatchObject({
      formatCode: 3,
      intervalUs: 2000,
      coordinateUnit: 'm',
      traces: expect.arrayContaining([
        { index: 4, inline: 13, crossline: 53, cdp: 205, x: 1010.1, y: 2010.1 },
      ]),
    })
    expect(ranges.filter(([, length]) => length === 240)).toEqual(
      Array.from({ length: 6 }, (_, i) => [3600 + 248 * i, 240]),
    )
    expect(ranges.every(([, length]) => length === 240 || length === 400)).toBe(true)
    ranges.length = 0
    expect(await read(ds)).toEqual([111, 112, 121, 122])
    expect(ranges).toEqual([
      [4834, 4],
      [4338, 4],
    ])
    expect(
      await read(ds, {
        displayAxes: ['sample', 'inline'],
        fixedIndices: [{ axisId: 'crossline', index: 2 }],
      }),
    ).toEqual([-21, 21, 22, 23, -121, 121, 122, 123])
    await expect(read(ds, { ...selection, fixedIndices: [] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })
  it('requires explicit trace order for unknown line geometry', async () => {
    const missing = edit((h) => {
      for (let i = 0; i < 6; i++) {
        h.setInt32(3788 + i * 248, 0)
        h.setInt32(3792 + i * 248, 0)
      }
    })
    await expect(registry.open(missing)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const section = await createSegyReader({ geometry: 'trace-order' }).open(missing)
    expect(section.reader.version).not.toBe(segyReader.descriptor.version)
    const ds = await section.openDataset('seismic')
    expect(ds.descriptor.axes.map((a) => a.id)).toEqual(['sample', 'trace'])
    expect(
      await read(ds, {
        displayAxes: ['sample', 'trace'],
        fixedIndices: [],
        x: 1,
        y: 0,
        width: 2,
        height: 2,
      }),
    ).toEqual([101, 102, 21, 22])
  })
  it('rejects duplicate or incomplete station grids, variable offsets and mixed trace delays', async () => {
    for (const source of [
      edit((h) => h.setInt32(3792, 56)),
      edit((h) => h.setInt32(3792, 90)),
      edit((h) => h.setInt32(3636, 400)),
      edit((h) => h.setInt16(3708, 10)),
      edit((h) => h.setInt16(3628, 2)),
      edit((h) => h.setInt16(3670, -3)),
      edit((h) => h.setUint16(3688, 3)),
    ])
      await expect(registry.open(source)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
  it('uses binary sampling for fixed traces, reports stale trace headers and fails on conflicting variable traces', async () => {
    const stale = (fixed: number) =>
      edit((h) => {
        h.setUint16(3502, fixed)
        h.setUint16(3714, 462)
        h.setUint16(3716, 5000)
      })
    const doc = await registry.open(stale(1))
    expect(doc.metadata.segy).toMatchObject({
      mismatchedCounts: 1,
      mismatchedIntervals: 1,
      samples: 4,
      intervalUs: 2000,
    })
    expect(await read(await doc.openDataset('seismic'))).toEqual([111, 112, 121, 122])
    await expect(registry.open(stale(0))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
  it('skips declared extended text records and rejects unknown lengths', async () => {
    const bytes = Buffer.concat([
      fixture.subarray(0, 3600),
      Buffer.alloc(3200, 32),
      fixture.subarray(3600),
    ])
    bytes.writeInt16BE(1, 3504)
    const doc = await registry.open(input(bytes))
    expect(doc.metadata.segy).toMatchObject({ extendedHeaders: 1, dataOffset: 6800 })
    expect(await read(await doc.openDataset('seismic'))).toEqual([111, 112, 121, 122])
    bytes.writeInt16BE(-1, 3504)
    await expect(registry.open(input(bytes))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it('retains the full IBM exponent range in both byte orders', async () => {
    for (const little of [true, false]) {
      const doc = await registry.open(
        singleTrace(1, [0, 0x41100000, 0xc1200000, 0x40800000, 0x7f100000, 0x00100000], little),
      )
      const ds = await doc.openDataset('seismic')
      expect(ds.descriptor.sampleType).toBe('float64')
      expect(ds.descriptor.axes[0]?.coordinates).toEqual({ type: 'linear', origin: 0, step: 0.5 })
      expect(await read(ds, full)).toEqual([0, 1, -2, 0.5, 16 ** 62, 16 ** -65])
      expect(await read(ds, { ...full, x: 2, width: 2 })).toEqual([-2, 0.5])
    }
  })
  it('returns signed integers and IEEE floats with the declared precision', async () => {
    for (const [format, words, type, expected] of [
      [8, [-128, 0, 127], 'int8', [-128, 0, 127]],
      [2, [0x80000001, 0x7fffffff, 0], 'int32', [-2147483647, 2147483647, 0]],
      [5, [0x3f800000, 0xc0100000, 0x3f000000], 'float32', [1, -2.25, 0.5]],
    ] as const) {
      const doc = await registry.open(singleTrace(format, [...words], true))
      const ds = await doc.openDataset('seismic')
      expect(ds.descriptor.sampleType).toBe(type)
      expect(await read(ds, full)).toEqual(expected)
    }
  })
  it('bounds the trace index, rejects truncated traces and stops header scanning on cancellation', async () => {
    const oversized = context({
      size: 3600 + 248 * 65537,
      async read(at, length) {
        if (at !== 3200) throw Error('Unexpected trace read')
        return fixture.subarray(at, at + length)
      },
    })
    await expect(registry.open(oversized)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(registry.open(input(fixture.subarray(0, -1)))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(segyReader.open(edit((h) => h.setUint16(3224, 4)))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(segyReader.open(edit((h) => h.setUint16(3500, 512)))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    expect((await segyReader.probe(input(new Uint8Array(4000)))).confidence).toBe(0)
    const controller = new AbortController()
    const cancel = context({
      size: fixture.length,
      async read(at, length) {
        if (at === 3600) controller.abort(new Error('stop SEG-Y'))
        if (at > 3600) throw Error('Unexpected trace read')
        return fixture.subarray(at, at + length)
      },
    })
    await expect(segyReader.open({ ...cancel, signal: controller.signal })).rejects.toThrow(
      'stop SEG-Y',
    )
  })
})
