import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createEvidenceSession } from '../src/evidence.ts'
import {
  integrateSpectralRange,
  prepareSpectralWindows,
  reduceSpectralRange,
  type ScientificDataset,
} from '../src/scientific/index.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { bcfReader } from '../src/scientific/readers/bcf.ts'
import { MemorySource } from '../src/source.ts'
import { uncalibratedBcf } from './helpers/bcf.ts'

const bytes = () =>
  Uint8Array.from(readFileSync('tests/fixtures/scientific-containers/bcf-map.bcf'))
const open = (data = bytes()) =>
  new ScientificReaderRegistry([bcfReader]).open({
    primary: { name: 'bcf-map.bcf', id: 'scan', source: new MemorySource(data) },
  })
const chunk = (index: number) => 312 + 4096 * index
const sizeField = chunk(4) + 1024 + 4
const mapStart = chunk(8)
const firstRow = mapStart + 416
const counts = {
  selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 0, width: 2, height: 2 },
  spectralAxis: 'energy',
  unit: 'keV',
  windows: [
    { name: 'peak', from: 0.375, to: 0.5, reduction: 'sum' },
    { name: 'tail', from: 0.5, to: 0.625, reduction: 'mean' },
    { name: 'area', from: 0.375, to: 0.625, reduction: 'integral' },
  ],
  retainSamples: true,
} as const

const plane = async (
  dataset: ScientificDataset,
  channel?: number,
  region: { x?: number; y?: number; width?: number; height?: number } = {},
) => {
  const result: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: channel === undefined ? [] : [{ axisId: 'energy', index: channel }],
    ...region,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset)
    for (let i = 0; i < block.width * block.height; i++)
      result.push(
        block.format.sampleType === 'uint32' ? view.getUint32(4 * i) : view.getFloat64(8 * i),
      )
    block.release?.()
  }
  return result
}

const spectrum = async (
  dataset: ScientificDataset,
  x: number,
  y: number,
  start = 0,
  length = 4,
) => {
  if (!dataset.readSeries) throw new Error('Missing EDS series')
  const result: number[] = []
  for await (const block of dataset.readSeries({
    axisId: 'energy',
    fixedIndices: [
      { axisId: 'x', index: x },
      { axisId: 'y', index: y },
    ],
    start,
    length,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset)
    for (let i = 0; i < block.length; i++) result.push(view.getUint32(4 * i))
  }
  return result
}

describe('Bruker BCF spatial EDS', () => {
  it('keeps the count buffer through evidence wrapping and returns exact overlapping windows', async () => {
    const evidence = createEvidenceSession({ mode: 'trace' })
    const doc = await new ScientificReaderRegistry([bcfReader]).open({
      primary: { id: 'scan', source: new MemorySource(bytes()) },
      readerId: bcfReader.descriptor.id,
      evidence: evidence.context,
    })
    const map = await doc.openDataset('map/0')
    const job = prepareSpectralWindows(map, counts)
    expect(job.plan).toMatchObject({
      selectedIndices: [1, 2, 3],
      access: 'packed-spectra',
      maximumReadBytes: 12,
      maximumWorkingBytes: 220,
    })
    const reference = prepareSpectralWindows(
      {
        descriptor: map.descriptor,
        readPlane: map.readPlane.bind(map),
      },
      counts,
    )
    expect(reference.plan.access).toBe('selected-planes')
    for (const prepared of [job, reference]) {
      let received = 0
      for await (const tile of prepared.read(
        prepared === job ? { evidence: evidence.context } : {},
      )) {
        try {
          expect([tile.x, tile.y, tile.width, tile.height]).toEqual([1, 0, 2, 2])
          expect(tile.valid).toEqual(new Uint8Array(12).fill(1))
          expect(tile.samples).toEqual(
            new Uint32Array([2, 20, 0, 3, 30, 0, 5, 50, 0, 6, 60, 70000]),
          )
          expect(tile.data).toEqual(
            new Float64Array([
              22,
              33,
              55,
              66,
              10,
              15,
              25,
              35030,
              42 / 16,
              63 / 16,
              105 / 16,
              70126 / 16,
            ]),
          )
          received++
        } finally {
          tile.release()
        }
      }
      expect(received).toBe(1)
    }
    await doc.close?.()
    const report = evidence.finalize()
    expect(report.operations).toContainEqual(
      expect.objectContaining({
        operationId: 'scientific-packed-spectra',
        phase: 'complete',
        count: 1,
      }),
    )
    expect(report.managedMemory).toMatchObject({ stillLiveLeases: 0, peakLiveBytes: 220 })
  })

  it('honors a narrow decoded interval and releases packed counts on cancellation', async () => {
    const map = await (await open()).openDataset('map/0')
    const planes = prepareSpectralWindows(map, { ...counts, limits: { maxReadBytes: 8 } })
    expect(planes.plan).toMatchObject({ access: 'selected-planes', maximumReadBytes: 8 })
    const rows: number[] = []
    for await (const tile of planes.read()) {
      try {
        rows.push(...tile.data.subarray(0, tile.width))
      } finally {
        tile.release()
      }
    }
    expect(rows).toEqual([22, 33, 55, 66])
    const job = prepareSpectralWindows(map, { ...counts, limits: { maxWorkingBytes: 104 } })
    expect(job.plan).toMatchObject({ access: 'packed-spectra', tileWidth: 1, tileHeight: 1 })
    const cancel = new AbortController()
    const evidence = createEvidenceSession({ mode: 'summary' })
    const iterator = job.read({ signal: cancel.signal, evidence: evidence.context })
    const first = await iterator.next()
    if (first.done) throw new Error('Missing packed spectrum')
    expect(first.value.samples).toEqual(new Uint32Array([2, 20, 0]))
    first.value.release()
    cancel.abort()
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(evidence.finalize().managedMemory).toMatchObject({
      peakLiveBytes: 103,
      stillLiveLeases: 0,
    })
    const last: number[] = []
    for await (const tile of job.read()) {
      last.push(tile.samples?.[2] ?? -1)
      tile.release()
    }
    expect(last).toEqual([0, 0, 0, 70000])
  })

  it('avoids expanding a wide gap between two isolated count channels', async () => {
    // Extend the stored spectrum with zero high-energy channels. Each pixel
    // record keeps its original shorter event list and channel limit.
    const input = bytes()
    const view = new DataView(input.buffer)
    const size = chunk(4) + 512 + 4
    const header = new TextDecoder().decode(
      input.subarray(chunk(6), chunk(6) + Number(view.getBigUint64(size, true))),
    )
    const changed = new TextEncoder().encode(
      header
        .replace('<ChannelCount>4', '<ChannelCount>257')
        .replace('</Channels>', `${',0'.repeat(253)}</Channels>`),
    )
    input.set(changed, chunk(6))
    view.setBigUint64(size, BigInt(changed.byteLength), true)
    const map = await (await open(input)).openDataset('map/0')
    const job = prepareSpectralWindows(map, {
      ...counts,
      windows: [
        { name: 'lo', from: 0.25, to: 0.25, reduction: 'sum' },
        { name: 'hi', from: 32.25, to: 32.25, reduction: 'sum' },
      ],
    })
    expect(job.plan).toMatchObject({ access: 'selected-planes', selectedIndices: [0, 256] })
    let pixels = 0
    for await (const tile of job.read()) {
      try {
        expect(tile.samples).toEqual(new Uint32Array([8, 0, 9, 0, 2, 0, 3, 0]))
        expect(tile.valid).toEqual(new Uint8Array(8).fill(1))
        pixels += tile.width * tile.height
      } finally {
        tile.release()
      }
    }
    expect(pixels).toBe(4)
  })

  it('reads uncalibrated channels by index without assigning energies', async () => {
    const doc = await open(uncalibratedBcf(bytes()))
    const aggregate = await doc.openDataset('SpectrumData0')
    const map = await doc.openDataset('map/0')
    for (const dataset of [aggregate, map]) {
      const axis = dataset.descriptor.axes.find((a) => a.id === 'energy')
      expect(axis).toMatchObject({ length: 4, coordinates: { type: 'index' } })
      expect(axis?.unit).toBeUndefined()
      expect(axis?.calibration).toBeUndefined()
    }
    if (!aggregate.readSeries) throw new Error('Missing raw counts')
    const raw: number[] = []
    for await (const block of aggregate.readSeries({
      axisId: 'energy',
      fixedIndices: [],
      start: 1,
      length: 3,
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset)
      for (let i = 0; i < block.length; i++) raw.push(view.getUint32(i * 4))
      block.release?.()
    }
    expect(raw).toEqual([21, 210, 70000])
    expect(await spectrum(map, 0, 0)).toEqual([7, 1, 10, 0])
    expect(await plane(map, 0)).toEqual([7, 8, 9, 1, 2, 3])
    expect(() =>
      prepareSpectralWindows(map, {
        spectralAxis: 'energy',
        unit: 'keV',
        selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 0, y: 0, width: 3, height: 2 },
        windows: [{ name: 'peak', from: 0.25, to: 0.5, reduction: 'sum' }],
      }),
    ).toThrow(/energy lacks numeric spectral calibration.*raw indices/)
    expect(() =>
      reduceSpectralRange(map, {
        spectralAxis: 'energy',
        from: 0.25,
        to: 0.5,
        reduction: 'sum',
      }),
    ).toThrow(/no numeric calibration/)
  })

  it.each(['CalibAbs', 'CalibLin'] as const)('rejects an isolated missing %s', async (field) => {
    await expect(open(uncalibratedBcf(bytes(), [field]))).rejects.toThrow(`Missing BCF ${field}`)
  })

  it('reads an offset energy by X plane without decoding a frame per channel', async () => {
    const map = await (await open()).openDataset('map/0')
    const values: number[] = []
    for await (const b of map.readPlane({
      displayAxes: ['energy', 'x'],
      fixedIndices: [{ axisId: 'y', index: 1 }],
      x: 1,
      y: 1,
      width: 2,
      height: 2,
    })) {
      const v = new DataView(b.data.buffer, b.data.byteOffset)
      values.push(v.getUint32(0), v.getUint32(4))
    }
    expect(values).toEqual([5, 50, 6, 60])
  })

  it('uses the native X indices, calibrated energy and actual photon counts', async () => {
    const doc = await open()
    expect(doc.datasets.map((d) => d.id)).toEqual(['image/0', 'SpectrumData0', 'map/0'])
    const map = await doc.openDataset('map/0')
    expect(map.descriptor.axes).toMatchObject([
      { id: 'x', length: 3, unit: 'µm', coordinates: { step: 0.5 } },
      { id: 'y', length: 2, unit: 'µm', coordinates: { step: 0.75 } },
      {
        id: 'energy',
        length: 4,
        kind: 'spectral',
        unit: 'keV',
        coordinates: { origin: 0.25, step: 0.125 },
        calibration: { kind: 'embedded', resourceId: 'scan' },
      },
    ])
    expect(map.descriptor.metadata?.bcf).toMatchObject({
      spatialCounts: 70261,
      summedCounts: 70261,
    })
    const a = await plane(map, 1)
    const b = await plane(map, 2)
    expect(a).toEqual([1, 2, 3, 4, 5, 6])
    expect(b).toEqual([10, 20, 30, 40, 50, 60])
    const sum = reduceSpectralRange(map, {
      spectralAxis: 'energy',
      from: 0.375,
      to: 0.5,
      reduction: 'sum',
    })
    expect(sum.descriptor.components[0]?.unit).toBe('counts')
    expect(await plane(sum)).toEqual([11, 22, 33, 44, 55, 66])
    expect(await plane(map, 2, { x: 1, y: 1, width: 2, height: 1 })).toEqual([50, 60])
    // A trapezoidal integral in counts·keV differs from the sum of counts.
    const integral = integrateSpectralRange(map, { spectralAxis: 'energy', from: 0.375, to: 0.5 })
    expect(await plane(integral)).toEqual([0.6875, 1.375, 2.0625, 2.75, 3.4375, 4.125])
  })

  it('reads event lists, count runs and residual events without truncating counts', async () => {
    const map = await (await open()).openDataset('map/0')
    expect(await spectrum(map, 0, 0)).toEqual([7, 1, 10, 0])
    expect(await spectrum(map, 1, 0, 1, 2)).toEqual([2, 20])
    expect(await spectrum(map, 2, 1)).toEqual([3, 6, 60, 70000])
    const total = [0, 0, 0, 0]
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 3; x++) {
        const point = await spectrum(map, x, y)
        for (let i = 0; i < point.length; i++) total[i] = (total[i] ?? 0) + (point[i] ?? 0)
      }
    expect(total).toEqual([30, 21, 210, 70000])
    await expect(spectrum(map, 3, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(plane(map, 4)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('reassembles compressed SFS map members across AACS blocks', async () => {
    const data = bytes()
    const view = new DataView(data.buffer)
    const raw = data.slice(mapStart, mapStart + view.getUint32(sizeField, true))
    data.fill(0, mapStart)
    data.set(new TextEncoder().encode('AACS'), mapStart)
    view.setUint32(mapStart + 4, 512, true)
    view.setUint32(mapStart + 12, 2, true)
    let offset = mapStart + 128
    for (const block of [raw.subarray(0, 512), raw.subarray(512)]) {
      const compressed = deflateSync(block)
      view.setUint32(offset, compressed.length, true)
      view.setUint32(offset + 4, block.length, true)
      data.set(compressed, offset + 16)
      offset += 16 + compressed.length
    }
    view.setUint32(sizeField, offset - mapStart, true)
    const doc = await open(data)
    expect(await spectrum(await doc.openDataset('map/0'), 1, 0)).toEqual([8, 2, 20, 0])
  })

  it('reads both members from a source that reuses its byte storage', async () => {
    const file = bytes()
    const scratch = new Uint8Array(4096)
    const doc = await bcfReader.open({
      primary: {
        id: 'scan',
        source: {
          size: file.length,
          async read(offset, length) {
            scratch.fill(0)
            scratch.set(file.subarray(offset, offset + length))
            return scratch.subarray(0, length)
          },
        },
      },
    })
    const map = await doc.openDataset('map/0')
    expect(await spectrum(map, 0, 0)).toEqual([7, 1, 10, 0])
  })

  it('retains distinct spatial and aggregate totals', async () => {
    const data = bytes()
    const where = new TextDecoder().decode(data).indexOf('30,21,210,70000')
    expect(where).toBeGreaterThan(0)
    data[where + 1] = 49
    const doc = await open(data)
    const map = await doc.openDataset('map/0')
    expect(map.descriptor.metadata?.bcf).toMatchObject({
      summedCounts: 70262,
      spatialCounts: 70261,
    })
    expect(await plane(map, 0)).toEqual([7, 8, 9, 1, 2, 3])
  })

  it.each([
    ['partial rows', firstRow, 2],
    ['oversized map', mapStart, 1_048_577],
    ['unknown mode', firstRow + 4 + 12, 4],
    ['oversized member', sizeField, 16_777_217],
  ] as const)('keeps the image and summed spectrum for %s', async (_, field, n) => {
    const data = bytes()
    new DataView(data.buffer).setUint32(field, n, true)
    const doc = await open(data)
    expect(doc.datasets.map((d) => d.id)).toEqual(['image/0', 'SpectrumData0'])
    expect(doc.metadata.bcf).toMatchObject({ skippedMap: expect.any(String) })
  })

  it.each([
    ['repeated X', firstRow + 4, 0],
    ['impossible run length', firstRow + 4 + 22 + 1, 7],
    ['truncated counts', firstRow + 4 + 18, 65535],
    ['reused chunk', chunk(7), 6],
  ] as const)('rejects %s', async (_, field, n) => {
    const data = bytes()
    new DataView(data.buffer).setUint32(field, n, true)
    await expect(open(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
