import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  createMeasurementBundle,
  type MeasurementInput,
  type NdviRequest,
  openMeasurement,
  parseMeasurementRequest,
  verifyMeasurement,
} from '../src/analysis/measurements/index.ts'
import { openMeasurementFile } from '../src/analysis/measurements/node.ts'
import { sentinel2Reader } from '../src/geo/readers/sentinel2.ts'
import { analyzeSatelliteRegion } from '../src/geo/satellite.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const product = 'tests/fixtures/optical/MTD_MSIL2A.xml'
const request: NdviRequest = {
  schemaVersion: 1,
  operation: 'ndvi',
  datasetId: 'B04',
  roi: { x: 63, y: 63, width: 5, height: 3 },
  maskClouds: true,
}

async function scene(
  missing = '',
  onRead?: (name: string, offset: number, length: number) => void,
) {
  const { primary, companions } = await createScientificPathContext(product)
  const names: string[] = []
  let calls = 0
  function count(name: string, source: ImageSource): ImageSource {
    return {
      size: source.size,
      read(offset, length, options) {
        calls++
        onRead?.(name, offset, length)
        return source.read(offset, length, options)
      },
    }
  }
  const input: MeasurementInput = {
    kind: 'sentinel2',
    source: count('private-metadata', primary.source),
    companions: {
      async resolve(req, options) {
        if (req.kind !== 'relative-name') throw new Error('Expected SAFE product names')
        names.push(req.name)
        if (missing && req.name.includes(missing)) return undefined
        const file = await companions?.resolve(req, options)
        if (!file) throw new Error('Unexpected SAFE companion')
        return {
          ...file,
          id: `private-acquisition/${file.id}`,
          source: count(req.name, file.source),
        }
      },
    },
  }
  return { input, names, calls: () => calls }
}

describe('Sentinel-2 NDVI measurement', () => {
  it('inspects just the relevant bands and plans the actual grid and JP2 scan without reading', async () => {
    const { input, names, calls } = await scene()
    const session = await openMeasurement(input, { verbose: true })
    try {
      const { inspection } = session
      const reads = calls()
      expect(inspection.observedMetadata.reads).toBe(reads)
      expect(inspection.datasets.map((d) => d.id)).toEqual(['B04', 'B08', 'SCL_20m'])
      expect(inspection.skipped).toContainEqual({
        datasetId: 'B09',
        reason: 'Outside the NDVI band set.',
      })
      expect(inspection.datasets[0]).toMatchObject({
        sampleType: 'uint16',
        sampleUnit: 'DN',
        radiometry: { scale: 0.0001, offset: -0.1, calibrationApplied: false, noData: 0 },
        axes: [
          { unit: 'm', coordinates: { origin: 500005, step: 10 } },
          { unit: 'm', coordinates: { origin: 4199995, step: -10 } },
        ],
      })
      expect(names).toHaveLength(4)
      const job = await session.plan(request)
      expect(await session.plan(request)).toEqual(job)
      expect(calls()).toBe(reads)
      expect(job.output).toMatchObject({ sampleType: 'float32', shape: [1, 3, 5] })
      expect(job.selection).toMatchObject({
        grid: { width: 180, height: 144, epsg: 32610, pixelRegistration: 'pixel-is-area' },
        regionPixelToWorld: [10, 0, 500630, 0, -10, 4199370],
        quality: { roi: { x: 31, y: 31, width: 3, height: 2 } },
        minimumExecutionReads: 16,
        minimumExecutionBytes: 172,
        tiles: [
          { indexed: 3, selected: 2 },
          { indexed: 3, selected: 2 },
          { indexed: 2, selected: 1 },
        ],
      })
      expect(job.costs).toMatchObject({
        estimatedExecutionReads: null,
        estimatedExecutionBytes: null,
        identityBytesPerPass: 13624,
        outputBytesWithMask: 75,
        selectedSampleBytes: 66,
      })
      const result = await session.run(job, { embedSubset: true })
      expect(names).toHaveLength(4)
      expect(result.observed.execution).toEqual({ reads: 16, bytes: 5821, largestRead: 1227 })
      expect(result.observed.kernel).toEqual({
        peakManagedBytes: 321,
        droppedAllocations: 0,
        liveLeases: 0,
      })
      expect(result.samples).toBeInstanceOf(Uint16Array)
      expect(result.classes).toHaveLength(6)
      expect(result.values).toBeInstanceOf(Float32Array)
      const doc = await sentinel2Reader.open(await createScientificPathContext(product))
      const expected = await analyzeSatelliteRegion(doc, {
        region: request.roi,
        products: ['ndvi'],
        maskClouds: true,
      })
      expect(result.values).toEqual(expected.layers[0]?.data)
      expect(result.mask).toEqual(
        Uint8Array.from(result.values, (n) => (Number.isFinite(n) ? 1 : 0)),
      )
      const bundle = await createMeasurementBundle(result)
      expect(bundle.summary.products[0]).toMatchObject({ valid: 4, invalid: 11 })
      const serialized = JSON.stringify([
        inspection,
        job,
        result.project,
        new TextDecoder().decode(bundle.files.get('measurement.json')),
      ])
      expect(serialized).not.toMatch(/private-|GRANULE|T10SEG|\.jp2|fixtures/u)
      expect(await verifyMeasurement(bundle.files, { mode: 'subset' })).toMatchObject({
        verified: true,
        checks: { originalContentMatched: false, subsetRecomputed: true },
      })
      expect(
        await verifyMeasurement(bundle.files, { mode: 'original', source: session }),
      ).toMatchObject({
        verified: true,
        checks: { embeddedSamplesMatched: true, originalContentMatched: true },
      })
      await doc.close?.()
    } finally {
      await session.close()
    }
  })

  it('applies the BOA offset once and rejects a changed original even when all selected DNs match', async () => {
    const raw = { ...request, maskClouds: false }
    const first = await openMeasurementFile('sentinel2', product)
    const { input } = await scene('SCL_20m')
    const without = await openMeasurement(input)
    const xml = await readFile(product, 'utf8')
    const edited = xml.replaceAll('\n', ' ')
    expect(edited).toHaveLength(xml.length)
    expect(edited).not.toBe(xml)
    const changed = await openMeasurement({
      ...input,
      source: new MemorySource(new TextEncoder().encode(edited)),
    })
    try {
      expect(without.inspection.missingCompanions).toEqual(['SCL_20m'])
      await expect(without.plan(request)).rejects.toThrow(/SCL_20m/u)
      const job = await first.plan(raw)
      expect(await without.plan(raw)).toEqual(job)
      const result = await first.run(job, { embedSubset: true })
      const red = 2400 + 37 * 63 + 61 * 63,
        nir = red + 2400
      expect(result.samples?.slice(0, 2)).toEqual(Uint16Array.of(red, nir))
      expect(result.values[0]).toBe(Math.fround((nir - red) / (nir + red - 2000)))
      const { files } = await createMeasurementBundle(result)
      expect(files.has('classes.npy')).toBe(false)
      expect(result.observed.identityBefore.bytes).toBe(13624 - 1393)
      expect((await verifyMeasurement(files, { mode: 'original', source: without })).verified).toBe(
        true,
      )
      await expect(verifyMeasurement(files, { mode: 'original', source: changed })).rejects.toThrow(
        /identity mismatch/u,
      )
      const reference = await createMeasurementBundle(await without.run(job))
      expect(reference.summary.embeddedSampleBytes).toBe(0)
      expect(reference.files.has('samples.npy')).toBe(false)
      await expect(verifyMeasurement(reference.files, { mode: 'subset' })).rejects.toThrow(
        /No numeric subset/u,
      )
    } finally {
      await Promise.all([first.close(), without.close(), changed.close()])
    }
  })

  for (const [missing, id] of [
    ['MTD_TL.xml', 'tile'],
    ['B04_10m', 'B04'],
    ['B08_10m', 'B08'],
  ] as const) {
    it(`explains a missing ${id} while preserving independently accessible bands`, async () => {
      const { input } = await scene(missing)
      const session = await openMeasurement(input)
      try {
        expect(session.inspection.missingCompanions).toEqual([id])
        expect(session.inspection.operations[0]?.available).toBe(false)
        if (id === 'tile') expect(session.inspection.datasets).toHaveLength(0)
        else
          expect(session.inspection.datasets.map((d) => d.id)).toContain(
            id === 'B04' ? 'B08' : 'B04',
          )
        await expect(session.plan(request)).rejects.toThrow(
          id === 'tile' ? /MTD_TL/u : new RegExp(id, 'u'),
        )
      } finally {
        await session.close()
      }
    })
  }
  it('checks grid, mask choice and resource budgets before reading the tile bodies', async () => {
    for (const value of [{ maskClouds: 1 }, { datasetId: 'B08' }, { interpolation: 'nearest' }])
      expect(() => parseMeasurementRequest({ ...request, ...value })).toThrow()
    for (const limits of [
      { maxIdentityBytes: 13623 },
      { maxWorkingBytes: 320 },
      { maxExecutionReads: 15 },
      { maxExecutionBytes: 171 },
    ]) {
      const { input, calls } = await scene()
      const session = await openMeasurement(input, { limits })
      try {
        const reads = calls()
        await expect(session.plan(request)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
        expect(calls()).toBe(reads)
      } finally {
        await session.close()
      }
    }
    const { input } = await scene()
    await expect(
      openMeasurement(input, { limits: { maxMetadataBytes: 5001 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const limited = await openMeasurement(input, { limits: { maxExecutionBytes: 5820 } })
    try {
      await expect(limited.plan({ ...request, roi: { ...request.roi, x: 179 } })).rejects.toThrow(
        /outside/u,
      )
      await expect(limited.run(await limited.plan(request))).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    } finally {
      await limited.close()
    }
  })
  it('cancels a tile-part scan and can retry on the same session', async () => {
    const controller = new AbortController()
    let armed = false
    const { input } = await scene('', (name, offset, length) => {
      if (armed && name.includes('B08') && offset > 128 && length === 12) controller.abort()
    })
    const session = await openMeasurement(input)
    try {
      const job = await session.plan(request)
      armed = true
      await expect(session.run(job, { signal: controller.signal })).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect((await session.run(job)).observed.kernel.liveLeases).toBe(0)
    } finally {
      await session.close()
    }
  })
})
