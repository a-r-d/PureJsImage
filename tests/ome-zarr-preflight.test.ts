import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type {
  ScientificAxisDescriptor,
  ScientificDatasetDescriptor,
} from '../src/scientific/dataset.ts'
import { preflightOmeZarrStack } from '../src/scientific/ome-zarr/plan.ts'
import { lifReader } from '../src/scientific/readers/lif.ts'
import { MemorySource } from '../src/source.ts'

const axis = (id: string, length: number, step: number): ScientificAxisDescriptor => ({
  id,
  kind: 'space',
  length,
  unit: 'µm',
  coordinates: { type: 'linear', origin: -1.5, step },
})
const channel: ScientificAxisDescriptor = {
  id: 'c',
  kind: 'channel',
  length: 2,
  coordinates: { type: 'labels', values: ['Nuclei', 'Actin'] },
  entries: [{ color: 0x0000fe }, { color: 0 }],
}
const x = axis('x', 7, 0.25)
const y = axis('y', 5, 0.5)
const z = axis('z', 3, 2)
const input: ScientificDatasetDescriptor = {
  schemaVersion: 1,
  axes: [x, channel, z, y],
  sampleType: 'int16',
  components: [{ id: 'value', kind: 'scalar' }],
  capabilities: {
    regionReads: true,
    resolutionLevels: false,
    planeReads: { kind: 'any-axis-pair' },
  },
}
const axisLengths = input.axes.map(({ id, length }) => ({ axisId: id, length }))
const unsupported = (overrides: Partial<ScientificDatasetDescriptor>) => {
  const result = preflightOmeZarrStack({ ...input, ...overrides }, { fidelity: 'report' })
  expect(result.status).toBe('refused')
  return result.fields
    .filter((field) => field.disposition === 'unsupported')
    .map((field) => field.field)
}

describe('calibrated CZYX conversion preflight', () => {
  it('reports exact C-order storage, geometry and padded chunk costs before reading', () => {
    const result = preflightOmeZarrStack(input, { tileWidth: 4, tileHeight: 3 })
    expect(result).toMatchObject({
      status: 'ready',
      plan: {
        fidelity: 'strict',
        dtype: '>i2',
        shape: [2, 3, 5, 7],
        chunks: [1, 1, 3, 4],
        scale: [1, 2, 0.5, 0.25],
        translation: [0, -1.5, -1.5, -1.5],
        spaceUnits: ['micrometer', 'micrometer', 'micrometer'],
        reverseZ: false,
        channels: [
          { label: 'Nuclei', color: '0000FE' },
          { label: 'Actin', color: '000000' },
        ],
        chunkCount: 24,
        chunkBytes: 24,
        paddedBytes: 576,
        digestTableBytes: 768,
      },
    })
    expect(result.fields).toContainEqual(
      expect.objectContaining({ field: 'axis order', disposition: 'transformed' }),
    )
    expect(result.fields.every((item) => item.reason.length > 0)).toBe(true)
  })
  it('reports every nonstandard field of a LIF with descending Z before explicitly opting in', async () => {
    const name = 'channels.lif'
    const doc = await lifReader.open({
      primary: {
        name,
        id: 'primary',
        source: new MemorySource(readFileSync(`tests/fixtures/scientific-containers/${name}`)),
      },
    })
    try {
      const scan = await doc.openDataset('Scan')
      const strict = preflightOmeZarrStack(scan.descriptor)
      expect(strict.status).toBe('refused')
      const result = preflightOmeZarrStack(scan.descriptor, { fidelity: 'report' })
      expect(result.status).toBe('ready')
      if (result.status !== 'ready') throw Error('Expected LIF plan')
      expect(result.plan).toMatchObject({
        dtype: '>f4',
        shape: [3, 2, 2, 3],
        reverseZ: true,
        scale: [1, 4, 1, 0.5],
        translation: [0, -2, 2, 2],
      })
      expect(result.plan.source.axes.find((axis) => axis.id === 'channel')?.entries?.[2]).toEqual({
        id: '2',
        name: 'C',
        unit: 'V',
      })
      expect(result.plan.source.axes.find((axis) => axis.id === 'z')?.calibration).toMatchObject({
        locator: 'Scan/DimID=3',
      })
      expect(
        result.fields
          .filter((item) => item.disposition === 'sidecar-only')
          .map((item) => item.field),
      ).toEqual(
        expect.arrayContaining(['component annotations', 'calibration', 'channel annotations']),
      )
      expect(result.fields).toContainEqual(
        expect.objectContaining({ field: 'metadata', disposition: 'dropped' }),
      )
      expect(result.plan.source).not.toHaveProperty('metadata')
    } finally {
      await doc.close?.()
    }
  })
  it('keeps a scientific marker separate from storage fill and never guesses a mask', () => {
    const d = { ...input, metadata: { zarrFill: { value: 0 } } }
    const result = preflightOmeZarrStack(d, { fidelity: 'report' })
    expect(result).toMatchObject({ status: 'ready' })
    if (result.status === 'ready') expect(result.plan.source).not.toHaveProperty('noDataValue')
    for (const [raw, marker] of [
      [Number.NaN, 'NaN'],
      [-0, '-0'],
      [0, 0],
      [-999, -999],
    ] as const) {
      const marked = { ...input, sampleType: 'float32' as const, noDataValue: raw }
      expect(preflightOmeZarrStack(marked).status).toBe('refused')
      expect(preflightOmeZarrStack(marked, { fidelity: 'report' })).toMatchObject({
        status: 'ready',
        plan: { source: { noDataValue: marker } },
      })
    }
  })
  it('requires distinct positions inside the grid even when both endpoint checks pass', () => {
    // At this origin binary64 has a spacing of 2. Positions 2 and 3 round
    // to the same number when the requested spacing is 1.5.
    const near = (step: number): ScientificAxisDescriptor => ({
      ...x,
      coordinates: { type: 'linear', origin: 2 ** 53, step },
    })
    expect(unsupported({ axes: [near(1.5), y, z, channel] })).toContain('x')
    expect(preflightOmeZarrStack({ ...input, axes: [near(2), y, z, channel] }).status).toBe('ready')
    const descending: ScientificAxisDescriptor = {
      ...z,
      length: 7,
      coordinates: { type: 'linear', origin: 2 ** 53 + 8, step: -1.5 },
    }
    expect(unsupported({ axes: [x, y, descending, channel] })).toContain('z')
  })
  it('reports inexact reversed positions and preserves the original Z calibration in the receipt', () => {
    const coordinates = { type: 'linear', origin: 0.125, step: -(2 ** 54) } as const
    const original = { ...input, axes: [x, y, { ...z, coordinates }, channel] }
    expect(preflightOmeZarrStack(original).status).toBe('refused')
    const report = preflightOmeZarrStack(original, { fidelity: 'report' })
    if (report.status !== 'ready') throw Error('Expected an explicit conversion with a sidecar')
    expect(report.fields).toContainEqual({
      field: 'z.precision',
      disposition: 'sidecar-only',
      reason: expect.stringContaining('0.125 micrometer'),
    })
    expect(report.plan.source.axes[2]?.coordinates).toEqual(coordinates)
    expect(report.plan.translation[1] + report.plan.scale[1] * 2).toBe(0)
  })
  it('refuses non-RGB channel colors in strict mode and never serializes invalid display colors', () => {
    const entries = [{ color: -1 }, { color: 0x800000ff }]
    const original = { ...input, axes: [x, y, z, { ...channel, entries }] }
    expect(preflightOmeZarrStack(original).status).toBe('refused')
    const result = preflightOmeZarrStack(original, { fidelity: 'report' })
    if (result.status !== 'ready') throw Error('Expected explicit RGB fallback')
    expect(result.fields).toContainEqual(
      expect.objectContaining({
        field: 'channel colors',
        disposition: 'sidecar-only',
      }),
    )
    expect(result.plan.source.axes[3]?.entries).toEqual(entries)
    expect(result.plan.channels).toEqual([
      { label: 'Nuclei', color: 'FFFFFF' },
      { label: 'Actin', color: 'FFFFFF' },
    ])
  })
  it('declines missing calibration, unrecognized length units, irregular grids and unsafe extents', () => {
    expect(
      unsupported({
        axes: [
          { ...x, coordinates: { type: 'index' } },
          { ...y, unit: 'px' },
          { ...z, coordinates: { type: 'lookup', values: [1, 2, 4] } },
          channel,
        ],
      }),
    ).toEqual(['x', 'y.unit', 'z'])
    expect(
      unsupported({
        axes: [
          axis('x', 7, -1),
          axis('y', 5, Number.MAX_VALUE),
          axis('z', 3, Number.MIN_VALUE),
          channel,
        ],
      }),
    ).toEqual(['x', 'y', 'z'])
    expect(
      unsupported({
        levels: [
          {
            level: 0,
            axisLengths,
            axisCoordinates: [{ axisId: 'x', coordinates: { type: 'linear', origin: 0, step: 1 } }],
          },
        ],
      }),
    ).toContain('x')
    expect(
      unsupported({
        spatialReference: { crs: { kind: 'unknown' }, pixelInterpretation: 'pixel-is-point' },
      }),
    ).toContain('spatial reference')
  })
  it('never converts unsupported axes, sample types, label maps or extra resolutions by flattening', () => {
    expect(
      unsupported({
        axes: [...input.axes, { id: 't', kind: 'time', length: 1, coordinates: { type: 'index' } }],
      }),
    ).toContain('axes')
    expect(
      unsupported({
        sampleType: 'uint32',
        metadata: { kind: 'label' },
        capabilities: { ...input.capabilities, regionReads: false },
      }),
    ).toEqual(expect.arrayContaining(['dtype', 'labels', 'reads']))
    expect(
      unsupported({
        axes: [x, y, z, { ...channel, coordinates: { type: 'linear', origin: 450, step: 40 } }],
      }),
    ).toContain('channels')
    expect(
      unsupported({
        levels: [
          { level: 0, axisLengths },
          { level: 1, axisLengths },
        ],
        capabilities: { ...input.capabilities, resolutionLevels: true },
      }),
    ).toContain('resolutions')
    expect(
      unsupported({
        components: [
          { id: 'r', kind: 'red' },
          { id: 'b', kind: 'blue' },
        ],
      }),
    ).toContain('components')
  })
  it('limits metadata, tile and digest table sizes', () => {
    expect(unsupported({ axes: [{ ...x, name: 'w'.repeat(140000) }, y, z, channel] })).toContain(
      'metadata size',
    )
    expect(unsupported({ axes: [x, y, { ...z, length: 32769 }, channel] })).toContain('chunk count')
    for (const tileHeight of [0, 1.5, 1025, NaN])
      expect(() => preflightOmeZarrStack(input, { tileHeight })).toThrow(/dimensions/)
  })
})
