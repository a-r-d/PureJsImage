import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createGeneratedVeloxSpectrumFixture } from '../benchmark/velox-emd/generated-spectrum-fixture.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createVeloxEmdReader, veloxEmdReader } from '../src/scientific/readers/velox-emd.ts'
import { reduceSpectralRange } from '../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/velox-stream.emd')
const first = 'SpectrumStream/generated-stream'
const second = 'SpectrumStream/second-stream'
const open = (source: ImageSource = new MemorySource(fixture), reader = veloxEmdReader) =>
  new ScientificReaderRegistry([reader]).open({
    primary: { id: 'scan', name: 'spectrum.emd', source },
  })

it('opens a ZIP through a bounded probe and honors the requested EMD member', async () => {
  const source = new MemorySource(
    readFileSync('tests/fixtures/scientific-containers/velox-stream.zip'),
  )
  const context = { primary: { id: 'archive', name: 'scan.zip', source } }
  const doc = await new ScientificReaderRegistry([veloxEmdReader]).open(context)
  expect(doc.datasets.map((d) => d.id)).toContain(first)
  expect(doc.metadata).toMatchObject({ archiveMember: 'folder/stream.emd' })
  await doc.close?.()
  await expect(
    createVeloxEmdReader({ archiveMember: 'missing.emd' }).open(context),
  ).rejects.toThrow(/Missing Velox EMD archive member/)
})

const plane = async (
  dataset: ScientificDataset,
  frame: number,
  energy?: number,
  region: Omit<ScientificPlaneReadRequest, 'displayAxes' | 'fixedIndices'> = {},
) => {
  const values: number[] = []
  for await (const b of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [
      ...(energy === undefined ? [] : [{ axisId: 'energy', index: energy }]),
      { axisId: 'frame', index: frame },
    ],
    ...region,
  })) {
    const data = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    for (let y = 0; y < b.height; y++)
      for (let x = 0; x < b.width; x++) {
        const start = y * b.stride
        values.push(
          b.format.sampleType === 'uint32'
            ? data.getUint32(start + x * 4)
            : data.getFloat64(start + x * 8),
        )
      }
    b.release?.()
  }
  return values
}

const point = async (
  dataset: ScientificDataset,
  frame: number,
  x: number,
  y: number,
  start = 0,
  length = 8,
) => {
  if (!dataset.readSeries) throw new Error('Missing Velox point spectrum')
  const values: number[] = []
  for await (const b of dataset.readSeries({
    axisId: 'energy',
    fixedIndices: [
      { axisId: 'frame', index: frame },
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

describe('Velox EMD SpectrumStream datasets', () => {
  it('retains dense IDs, separates detectors and frames, and reads the final unterminated pixel', async () => {
    const doc = await open()
    expect(doc.datasets.map(({ id }) => id)).toEqual(['Spectrum/generated-dense', first, second])
    expect(doc.metadata).toMatchObject({ spectrumCount: 1, spectrumStreamCount: 2 })
    const a = await doc.openDataset(first)
    const b = await doc.openDataset(second)
    expect(a.descriptor).toMatchObject({
      sampleType: 'uint32',
      components: [{ unit: 'counts' }],
      axes: [
        { id: 'x', length: 2, unit: 'm', coordinates: { step: 2e-9, origin: -2e-9 } },
        { id: 'y', length: 2, unit: 'm', coordinates: { step: 3e-9, origin: -3e-9 } },
        { id: 'frame', length: 2, kind: 'time', unit: 's', coordinates: { step: 0.25 } },
        {
          id: 'energy',
          kind: 'spectral',
          unit: 'eV',
          length: 8,
          coordinates: { origin: -100, step: 5 },
          calibration: { kind: 'embedded', resourceId: 'scan' },
        },
      ],
      metadata: { veloxEmd: { detector: 'EDS-A', eventCount: 17, metadataScope: 'per-frame' } },
    })
    expect(b.descriptor.metadata?.veloxEmd).toMatchObject({
      detector: 'EDS-B',
      metadataScope: 'shared',
    })
    expect(b.descriptor.axes[3]?.coordinates).toEqual({ type: 'linear', origin: 0, step: 10 })
    expect(await point(a, 0, 0, 0, 1, 3)).toEqual([2, 0, 1])
    expect(await point(a, 1, 0, 0)).toEqual([1, 0, 0, 0, 0, 0, 0, 0])
    expect(await point(b, 1, 1, 1)).toEqual([0, 0, 0, 0, 0, 1, 0, 0])
    expect(await plane(a, 0, 1)).toEqual([2, 0, 0, 0])
    expect(await plane(a, 1, 3)).toEqual([0, 1, 0, 0])
    expect(await plane(b, 1, 5)).toEqual([0, 0, 0, 1])
    expect(await plane(b, 1, 0, { x: 0, y: 1, width: 1, height: 1 })).toEqual([2])
    await doc.close?.()
  })

  it('reads a cropped energy by X section in pixel order including the unterminated final pixel', async () => {
    const doc = await open()
    const ds = await doc.openDataset(second)
    const rows: number[][] = []
    for await (const b of ds.readPlane({
      displayAxes: ['energy', 'x'],
      fixedIndices: [
        { axisId: 'frame', index: 1 },
        { axisId: 'y', index: 1 },
      ],
      x: 1,
      y: 0,
      width: 6,
      height: 2,
    })) {
      const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
      rows.push(Array.from({ length: b.width }, (_, i) => view.getUint32(4 * i)))
    }
    expect(rows).toEqual([await point(ds, 1, 0, 1, 1, 6), [0, 0, 0, 0, 1, 0]])
    await doc.close?.()
  })
  it('maps a calibrated inclusive energy range without summing adjacent frames', async () => {
    const doc = await open()
    const map = reduceSpectralRange(await doc.openDataset(first), {
      spectralAxis: 'energy',
      from: -95,
      to: -85,
      reduction: 'sum',
    })
    expect(map.sourceIndices).toEqual([1, 2, 3])
    expect(await plane(map, 0)).toEqual([3, 0, 1, 0])
    expect(await plane(map, 1)).toEqual([0, 1, 0, 0])
    expect(await plane(map, 0, undefined, { x: 0, width: 1 })).toEqual([3, 1])
    await doc.close?.()
  })

  it('does not read events on open and requests only the selected frame', async () => {
    const f = createGeneratedVeloxSpectrumFixture()
    const reads: number[][] = []
    const source: ImageSource = {
      size: f.bytes.length,
      async read(offset, length) {
        if (offset < f.eventDataAddress + 34 && offset + length > f.eventDataAddress)
          reads.push([offset - f.eventDataAddress, length])
        return f.bytes.subarray(offset, offset + length)
      },
    }
    const doc = await open(source)
    const data = await doc.openDataset(first)
    expect(reads).toEqual([])
    expect(await plane(data, 1, 7)).toEqual([0, 0, 0, 1])
    expect(reads.splice(0)).toEqual([[20, 14]])
    expect(await point(data, 0, 1, 1, 7, 1)).toEqual([2])
    expect(reads.splice(0)).toEqual([[0, 20]])
    await expect(plane(data, 0, 1, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(plane(data, 2, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(plane(data, 0)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(reads).toEqual([])
    await doc.close?.()
  })

  it('keeps supported datasets when another detector changes calibration between frames', async () => {
    const data = Buffer.from(fixture)
    // HDF5 stores the two metadata columns side by side. Change only frame 1.
    const prefix = Array.from('"Dispersion":"5"')
      .map((c) => c + c)
      .join('')
    const offset = data.indexOf(prefix)
    expect(offset).toBeGreaterThan(0)
    data[offset + prefix.length - 3] = '6'.charCodeAt(0)
    const doc = await open(new MemorySource(data))
    expect(doc.metadata).toMatchObject({
      spectrumStreamCount: 1,
      skippedSpectrumStreams: ['generated-stream'],
    })
    expect(doc.datasets.map(({ id }) => id)).toEqual(['Spectrum/generated-dense', second])
    expect(await plane(await doc.openDataset(second), 0, 2)).toEqual([1, 0, 0, 0])
    await doc.close?.()
  })

  it.each([
    [65535, 65535, 7],
    [65535, 65535, 65535, 65535, 7],
    [1, 65535, 8, 65535, 65535, 65535],
  ])('rejects malformed event data starting with %i', async (...streamEvents) => {
    const f = createGeneratedVeloxSpectrumFixture({ streamEvents, frameOffsets: [0n] })
    const doc = await open(new MemorySource(f.bytes))
    const data = await doc.openDataset(first)
    await expect(plane(data, 0, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(point(data, 0, 1, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await doc.close?.()
  })

  it('bounds output sizes and counts all frame metadata against the document budget', async () => {
    const reader = createVeloxEmdReader({ limits: { maxOutputBytes: 7 } })
    const doc = await open(undefined, reader)
    const data = await doc.openDataset(first)
    await expect(plane(data, 1, 7)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(point(data, 0, 1, 1, 1, 2)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(await plane(data, 1, 7, { x: 1, y: 1, width: 1, height: 1 })).toEqual([1])
    await doc.close?.()
    await expect(
      open(undefined, createVeloxEmdReader({ limits: { maxTotalJsonBytes: 4095 } })),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
