import { expect, it, vi } from 'vitest'
import { createEvidenceSession } from '../src/evidence.ts'
import {
  measureScientificPlane,
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
  writeRasterSample,
} from '../src/scientific/index.ts'

const plane = { displayAxes: ['x', 'y'] as const, fixedIndices: [] }
const range = { mode: 'dataset' } as const
const statistics = { mean: true, standardDeviation: true, invalidSamples: true }
const fixture = (values: readonly number[], onRelease?: () => void) => {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: values.length / 2, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: 2, coordinates: { type: 'index' } },
    ],
    sampleType: 'float16',
    components: [{ id: 'flux', kind: 'scalar' }],
    noDataValue: -1,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
    },
  })
  const release = vi.fn(onRelease)
  const reads = vi.fn()
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const { x, y, width, height } = normalizeScientificPlaneReadRequest(descriptor, request)
      reads()
      for (let row = y; row < y + height; row++) {
        request.signal?.throwIfAborted()
        const data = new Uint8Array(width * 2)
        const view = new DataView(data.buffer)
        for (let i = 0; i < width; i++) {
          const value = values[(row * values.length) / 2 + x + i]
          if (value === undefined) throw new Error('Invalid crop')
          writeRasterSample(view, i * 2, 'float16', value)
        }
        yield {
          x,
          y: row,
          width,
          height: 1,
          stride: width * 2,
          data,
          format: { sampleType: 'float16', channels: 1, planar: false },
          release,
        }
      }
    },
  }
  return { dataset, reads, release }
}

it('combines the selected range and moments in one pass with bounded conversion evidence', async () => {
  const values = [100, 1, 2, NaN, -1, 100, 3, 4, Infinity, -Infinity]
  const { dataset, reads, release } = fixture(values)
  const session = createEvidenceSession({ mode: 'summary' })
  const result = await measureScientificPlane(dataset, {
    plane,
    range,
    statistics,
    x: 1,
    width: 4,
    evidence: session.context,
  })
  expect(result).toMatchObject({
    range: { min: 1, max: 4 },
    finiteSamples: 4,
    invalidSamples: 4,
    sampledValues: 0,
    mean: 2.5,
    standardDeviation: Math.sqrt(1.25),
    roi: { x: 1, y: 0, width: 4, height: 2 },
  })
  expect(reads).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledTimes(2)
  expect(session.finalize().managedMemory).toMatchObject({
    allocationCount: 2,
    releaseCount: 2,
    peakLiveBytes: 16,
    currentLiveBytes: 0,
  })
})

it('keeps constant ranges, no-data failures and cancellation on the last release', async () => {
  for (const value of [-4, 0, 2]) {
    const { dataset } = fixture([value, value])
    const old = await measureScientificPlane(dataset, { plane, range })
    const measured = await measureScientificPlane(dataset, { plane, range, statistics })
    expect(measured).toMatchObject({ ...old, mean: value, standardDeviation: 0, invalidSamples: 0 })
  }
  const empty = fixture([NaN, -1])
  await expect(measureScientificPlane(empty.dataset, { plane, range, statistics })).rejects.toThrow(
    'no finite display samples',
  )
  expect(empty.release).toHaveBeenCalledTimes(2)
  const controller = new AbortController()
  let count = 0
  const last = fixture([1, 2], () => {
    if (++count === 2) controller.abort(new Error('cancelled'))
  })
  await expect(
    measureScientificPlane(last.dataset, { plane, range, statistics, signal: controller.signal }),
  ).rejects.toThrow('cancelled')
  expect(last.release).toHaveBeenCalledTimes(2)
})

it('preserves default and explicit histogram edges and percentile validation', async () => {
  const { dataset } = fixture([1, 2, 3, 4])
  const automatic = await measureScientificPlane(dataset, {
    plane,
    range,
    statistics: { ...statistics, histogram: { bins: 2 } },
  })
  const fixed = await measureScientificPlane(dataset, {
    plane,
    range,
    statistics: { ...statistics, histogram: { bins: 2, range: { min: 1, max: 7 } } },
  })
  expect(automatic.histogram?.counts).toEqual(Float64Array.of(2, 2))
  expect(fixed.histogram?.counts).toEqual(Float64Array.of(3, 1))
  expect(fixed.range).toEqual({ min: 1, max: 4 })
  await expect(
    measureScientificPlane(dataset, {
      plane,
      range,
      statistics: { ...statistics, percentileMaxSamples: 1 },
    }),
  ).rejects.toThrow('percentileMaxSamples')
})

it.each([2, Number.MAX_SAFE_INTEGER])(
  'uses valid pixels in a sparse plane with a percentile sample limit of %i',
  async (maxSamples) => {
    const { dataset } = fixture([NaN, 2, -1, 8])
    const result = await measureScientificPlane(dataset, {
      plane,
      range: { mode: 'percentile', maxSamples },
      statistics: { percentiles: [0, 100], percentileMaxSamples: maxSamples },
    })
    expect(result).toMatchObject({
      finiteSamples: 2,
      sampledValues: 2,
      range: { min: 2, max: 8 },
      percentiles: [
        { percentile: 0, value: 2 },
        { percentile: 100, value: 8 },
      ],
    })
  },
)

it('keeps empty statistics for explicit bounds and rejects a range with no valid samples', async () => {
  const { dataset } = fixture([NaN, -1, Infinity, -Infinity])
  const request = { ...statistics, percentiles: [0, 100], histogram: { bins: 2 } }
  const measured = await measureScientificPlane(dataset, {
    plane,
    range: { mode: 'explicit', min: 1, max: 3 },
    statistics: request,
  })
  expect(measured).toMatchObject({
    finiteSamples: 0,
    invalidSamples: 4,
    mean: NaN,
    standardDeviation: NaN,
    percentiles: [
      { percentile: 0, value: NaN },
      { percentile: 100, value: NaN },
    ],
    histogram: { counts: Float64Array.of(0, 0), binEdges: Float64Array.of(1, 2, 3) },
  })
  expect(Object.isFrozen(measured.histogram)).toBe(true)
  expect(Object.isFrozen(measured.percentiles)).toBe(true)
  const empty = await measureScientificPlane(dataset, {
    plane,
    range: { mode: 'explicit', min: 1, max: 3 },
    statistics: { percentiles: [] },
  })
  expect(empty).not.toHaveProperty('percentiles')
  await expect(
    measureScientificPlane(dataset, {
      plane,
      range: { mode: 'percentile' },
      statistics: { histogram: { bins: 0 } },
    }),
  ).rejects.toThrow('no finite display samples')
})
