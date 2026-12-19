import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'
import { AnalysisController } from '../src/analysis/controller.ts'
import { measurementBuild } from '../src/analysis/measurements/graph.ts'
import { createMeasurementBundle, verifyMeasurement } from '../src/analysis/measurements/index.ts'
import {
  type PeakRatioRequest,
  parseMeasurementRequest,
} from '../src/analysis/measurements/request.ts'
import { openMeasurement } from '../src/analysis/measurements/session.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { HttpRangeSource } from '../src/sources/http-range.ts'

const request: PeakRatioRequest = {
  schemaVersion: 1,
  operation: 'peak-ratio',
  datasetId: 'image',
  spectralAxis: 'shift',
  unit: 'cm⁻¹',
  roi: { x: 2, y: 1, width: 3, height: 2 },
  peakA: { from: 500, to: 501 },
  backgroundA: { from: 502, to: 502 },
  peakB: { from: 504, to: 504 },
  backgroundB: { from: 507, to: 507 },
}

function map(fast: 'x' | 'y' = 'x') {
  const { bytes, dataOffset } = wdfMap(6, 5, 12, fast)
  const calls: { offset: number; length: number }[] = []
  const source: ImageSource = {
    size: bytes.length,
    async read(offset, length) {
      calls.push({ offset, length })
      return bytes.subarray(offset, offset + length)
    },
  }
  function set(x: number, y: number, channel: number, value: number) {
    const point = fast === 'x' ? y * 6 + x : x * 5 + y
    new DataView(bytes.buffer).setFloat32(dataOffset + (point * 12 + channel) * 4, value, true)
  }
  return { source, calls, set, bytes, dataOffset }
}

describe('measured BCF jobs', () => {
  const path = 'tests/fixtures/scientific-containers/bcf-map.bcf'
  it('counts the initial member scan and plans from metadata only', async () => {
    const data = await readFile(path)
    const at = data.indexOf('30,21,210,70000')
    expect(at).toBeGreaterThan(0)
    data[at + 1] = 49
    const reader = new MemorySource(data)
    const reads = vi.spyOn(reader, 'read')
    const session = await openMeasurement({ kind: 'bcf', source: reader })
    try {
      const { inspection } = session
      expect(inspection.bcfCounts).toEqual({
        spatialCounts: 70261,
        summedCounts: 70262,
        spectrum: 'SpectrumData0',
      })
      expect(inspection.observedMetadata).toEqual({ reads: 6, bytes: 3380, largestRead: 1536 })
      expect(inspection.warnings.join(' ')).toMatch(/scans.*spatial counts differ/)
      reads.mockClear()
      const raw: unknown = JSON.parse(
        await readFile('examples/verified-measurements/eds.json', 'utf8'),
      )
      const recipe = parseMeasurementRequest(raw)
      if (recipe.operation !== 'peak-ratio') throw new Error('Expected an EDS ratio request')
      const plan = await session.plan(recipe)
      expect(plan.access).toMatchObject({ strategy: 'packed-spectra', maxReadBytes: 16 })
      expect(plan.withSubset).toMatchObject({ strategy: 'packed-spectra', maxReadBytes: 16 })
      expect(plan.warnings.join(' ')).toMatch(/once per selected pixel/)
      expect(plan.selection).toMatchObject({
        sampleType: 'uint32',
        sampleUnit: 'counts',
        centers: [0.25, 0.375, 0.5, 0.625],
        axis: { unit: 'keV', calibration: { kind: 'embedded' } },
      })
      expect(plan.costs).toMatchObject({
        estimatedExecutionBytes: 0,
        estimatedExecutionReads: 0,
        selectedSampleBytes: 96,
      })
      await expect(session.plan({ ...recipe, unit: 'eV' })).rejects.toThrow(/uses keV/)
      await expect(session.plan({ ...recipe, datasetId: 'SpectrumData0' })).rejects.toThrow(
        /dataset is unavailable/,
      )
      expect(reads).not.toHaveBeenCalled()
      const result = await session.run(plan, { embedSubset: true })
      expect(result.samples).toBeInstanceOf(Uint32Array)
      expect(result.samples?.at(-1)).toBe(70000)
      expect(result.observed.revalidation).toEqual(inspection.observedMetadata)
      expect(result.observed.execution).toEqual({ bytes: 0, reads: 0, largestRead: 0 })
      expect(result.observed.kernel.liveLeases).toBe(0)
      expect(result.observed.kernel.peakManagedBytes).toBe(plan.withSubset?.maxKernelBytes)
      expect(reads).toHaveBeenCalledTimes(8)
      expect(result.mask).toEqual(new Uint8Array(42).fill(1))
      expect(Array.from(result.values.slice(36))).toEqual([
        6 / 10,
        6 / 20,
        6 / 30,
        -3 / 40,
        -3 / 50,
        -3 / (60 - 70000),
      ])
    } finally {
      await session.close()
    }
  })

  it('replays a saved plane job with the recorded working set and rejects a strategy-only edit', async () => {
    const source = new MemorySource(await readFile(path))
    const session = await openMeasurement({ kind: 'bcf', source })
    try {
      const raw: unknown = JSON.parse(
        await readFile('examples/verified-measurements/eds.json', 'utf8'),
      )
      const plan = await session.plan(parseMeasurementRequest(raw))
      const selected = { ...plan.access, strategy: 'selected-planes' }
      await expect(session.run({ ...plan, access: selected })).rejects.toThrow(/Plan it again/)
      // These are the plane sizes and warning recorded by the first BCF runner.
      const planes = { ...selected, maxKernelBytes: 490, maxReadBytes: 24 }
      const recorded = {
        ...plan,
        access: planes,
        withSubset: { ...plan.withSubset, ...planes, maxKernelBytes: 586 },
        warnings: [
          ...plan.warnings.slice(0, -1),
          'BCF decodes the packed events at each selected pixel for each of 4 channels.',
        ],
      }
      const earlier = await session.run(recorded, { embedSubset: true })
      expect(earlier.job).toEqual(recorded)
      expect(earlier.observed.kernel.peakManagedBytes).toBeLessThanOrEqual(586)
      const latest = await session.run(plan, { embedSubset: true })
      expect(latest.job.access.strategy).toBe('packed-spectra')
      expect(earlier.project).toEqual(latest.project)
      expect(earlier.values).toEqual(latest.values)
      expect(earlier.samples).toEqual(latest.samples)
      expect(earlier.mask).toEqual(latest.mask)
    } finally {
      await session.close()
    }
  })

  it('propagates source budgets even when the BCF reader could skip the spatial member', async () => {
    const input = { kind: 'bcf' as const, source: new MemorySource(await readFile(path)) }
    for (const limits of [{ maxMetadataReads: 5 }, { maxMetadataBytes: 3379 }]) {
      await expect(openMeasurement(input, { limits })).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    }
  })
})

describe('measured WDF jobs', () => {
  it('records the package version in the project', async () => {
    const pkg: unknown = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    )
    expect(pkg).toMatchObject({ version: measurementBuild.packageVersion })
  })
  it.each(['x', 'y'] as const)(
    'acquires metadata once and dry-runs %s-fast maps without I/O',
    async (fast) => {
      const { calls, source, bytes, dataOffset, set } = map(fast)
      set(4, 1, 4, 4 + 256 + 7)
      set(3, 2, 0, Number.NaN)
      const session = await openMeasurement({ kind: 'wdf', source })
      const duplicate = await openMeasurement(
        { kind: 'wdf', source: new MemorySource(bytes) },
        { verbose: true },
      )
      const executions = vi.spyOn(AnalysisController.prototype, 'executeGraph')
      try {
        const { inspection } = session
        expect(inspection.observedMetadata).toMatchObject({
          reads: calls.length,
          bytes: calls.reduce((sum, c) => sum + c.length, 0),
        })
        expect(calls.every((c) => c.offset + c.length <= dataOffset)).toBe(true)
        expect(inspection.datasets[0]?.axes[2]).toMatchObject({
          id: 'shift',
          unit: 'cm⁻¹',
          calibration: { kind: 'embedded', locator: 'XLST' },
          coordinates: { type: 'lookup', first: 500, last: 511 },
        })
        expect(JSON.stringify(inspection)).not.toContain('"head"')
        expect(duplicate.inspection.datasets[0]?.axes[2]?.coordinates).toMatchObject({
          head: Array.from({ length: 12 }, (_, i) => 500 + i),
        })
        calls.length = 0
        const job = await session.plan(request)
        expect(job).toEqual(await session.plan(request))
        expect(job).toEqual(await duplicate.plan(request))
        expect(calls).toEqual([])
        expect(executions).not.toHaveBeenCalled()
        expect(job.selection.selectedIndices).toEqual([0, 1, 2, 4, 7])
        expect(job.output.shape).toEqual([7, 2, 3])
        expect(job.costs).toMatchObject({
          selectedSampleBytes: 120,
          outputBytesWithMask: 378,
          estimatedExecutionReads: fast === 'x' ? 2 : 3,
          estimatedExecutionBytes: fast === 'x' ? 256 : 240,
          estimatedMilliseconds: null,
        })
        const result = await session.run(JSON.parse(JSON.stringify(job)), { embedSubset: true })
        expect(result.observed.execution).toMatchObject({
          reads: job.costs.estimatedExecutionReads,
          bytes: job.costs.estimatedExecutionBytes,
        })
        expect(result.observed.kernel).toMatchObject({ liveLeases: 0, droppedAllocations: 0 })
        expect(result.observed.kernel.peakManagedBytes).toBeGreaterThan(0)
        expect(result.observed.identityBefore).toEqual({
          reads: 1,
          bytes: bytes.length,
          largestRead: bytes.length,
        })
        expect(result.observed.identityAfter).toEqual(result.observed.identityBefore)
        expect(result.observed.revalidation).toEqual(inspection.observedMetadata)
        expect(calls.length).toEqual(
          inspection.observedMetadata.reads + result.observed.execution.reads + 2,
        )
        expect(Array.from(result.values.slice(-6))).toEqual([1, 1, Number.NaN, 1, Number.NaN, 1])
        expect(Array.from(result.mask.slice(-6))).toEqual([1, 1, 0, 1, 0, 1])
        expect(result.samples).toBeInstanceOf(Float32Array)
        const bundle = await createMeasurementBundle(result)
        expect(bundle.summary.products.at(-1)).toMatchObject({ valid: 4, invalid: 2 })
        await expect(verifyMeasurement(bundle.files, { mode: 'subset' })).resolves.toMatchObject({
          verified: true,
        })
        expect(result.samples?.slice(0, 5)).toEqual(new Float32Array([258, 259, 260, 262, 265]))
        expect(result.project.schemaVersion).toBe(1)
        expect(result.project.hashes.graph).toBe(job.graphHash)
        expect(result.project.roiSet.rois[0]?.geometry).toMatchObject({
          kind: 'rectangle',
          ...request.roi,
        })
        const rebound = await duplicate.run(job)
        expect(executions).toHaveBeenCalledTimes(2)
        expect(rebound.samples).toBeUndefined()
        expect(rebound.values).toEqual(result.values)
        expect(rebound.project).toEqual(result.project)
        expect(JSON.stringify(result.project)).not.toMatch(
          /session|local-file|nameOrPath|signed|file:\/\//u,
        )
      } finally {
        executions.mockRestore()
        await session.close()
        await duplicate.close()
      }
      await expect(session.plan(request)).rejects.toThrow('closed')
    },
  )

  it.each(['x', 'y'] as const)(
    'predicts actual %s-fast calls across split tiles and retained samples',
    async (fast) => {
      const { source } = map(fast)
      const session = await openMeasurement(
        { kind: 'wdf', source },
        { limits: { maxWorkingBytes: 400 } },
      )
      try {
        const job = await session.plan({ ...request, roi: { x: 1, y: 1, width: 5, height: 4 } })
        const basic = await session.run(job)
        const retained = await session.run(job, { embedSubset: true })
        expect(basic.observed.execution).toMatchObject({
          reads: job.costs.estimatedExecutionReads,
          bytes: job.costs.estimatedExecutionBytes,
        })
        expect(retained.observed.execution).toMatchObject({
          reads: job.withSubset?.estimatedExecutionReads,
          bytes: job.withSubset?.estimatedExecutionBytes,
        })
        expect(retained.values).toEqual(basic.values)
        expect(retained.mask).toEqual(basic.mask)
        expect(retained.samples?.slice(-5)).toEqual(
          Float32Array.from([1029, 1030, 1031, 1033, 1036]),
        )
      } finally {
        await session.close()
      }
    },
  )

  it.each(['x', 'y'] as const)(
    'fits a %s-fast crop that needs exactly two reads per scan line',
    async (fast) => {
      const { source, calls } = map(fast)
      // Each read skips 16 bytes at its last point. A full line overreads,
      // while one read per point would exceed the request limit.
      const reads = fast === 'x' ? 8 : 10
      const bytes = 5 * 4 * 48 - reads * 16
      const session = await openMeasurement(
        { kind: 'wdf', source },
        { limits: { maxExecutionBytes: bytes, maxExecutionReads: reads } },
      )
      try {
        calls.length = 0
        const job = await session.plan({ ...request, roi: { x: 1, y: 1, width: 5, height: 4 } })
        expect(calls).toEqual([])
        expect(job.costs).toMatchObject({
          estimatedExecutionBytes: bytes,
          estimatedExecutionReads: reads,
        })
        const result = await session.run(job, { embedSubset: true })
        // 3 + 2 or 2 + 2 points keeps the longest read as small as possible.
        expect(result.observed.execution).toEqual({
          reads,
          bytes,
          largestRead: fast === 'x' ? 128 : 80,
        })
        expect(result.samples?.slice(-5)).toEqual(Float32Array.from([1029, 1030, 1031, 1033, 1036]))
        expect(result.values.slice(-20)).toEqual(new Float64Array(20).fill(1))
      } finally {
        await session.close()
      }
    },
  )

  it('counts a partial Y-fast tile when budgeting reads across a long column', async () => {
    const { bytes } = wdfMap(3, 67, 12, 'y')
    const session = await openMeasurement(
      { kind: 'wdf', source: new MemorySource(bytes) },
      { limits: { maxExecutionBytes: 3072, maxExecutionReads: 3 } },
    )
    try {
      // Two groups of 32 points in the first tile, then the last point.
      const job = await session.plan({ ...request, roi: { x: 1, y: 1, width: 1, height: 65 } })
      const result = await session.run(job)
      expect(result.observed.execution).toEqual({ reads: 3, bytes: 3072, largestRead: 1520 })
      expect(result.values.slice(-65)).toEqual(new Float64Array(65).fill(1))
    } finally {
      await session.close()
    }
  })

  it.each(['x', 'y'] as const)(
    'fits a %s-fast crop by reading one spectrum or only the selected intervals per point',
    async (fast) => {
      const { source, calls, bytes, set } = map(fast)
      set(3, 2, 0, Number.NaN)
      const input = { kind: 'wdf' as const, source }
      // Channels 0, 1, 2, 4 and 7 span eight of twelve channels at each of six pixels.
      for (const [maxExecutionBytes, maxExecutionReads, largestRead] of [
        [192, 6, 32],
        [120, 18, 12],
      ] as const) {
        const session = await openMeasurement(input, {
          limits: { maxExecutionBytes, maxExecutionReads },
        })
        try {
          calls.length = 0
          const job = await session.plan(request)
          expect(calls).toEqual([])
          const costs = {
            estimatedExecutionBytes: maxExecutionBytes,
            estimatedExecutionReads: maxExecutionReads,
          }
          expect(job.costs).toMatchObject({ ...costs, selectedSampleBytes: 120 })
          expect(job.withSubset).toMatchObject(costs)
          for (const embedSubset of [false, true]) {
            const result = await session.run(job, { embedSubset })
            expect(result.observed.execution).toEqual({
              bytes: maxExecutionBytes,
              reads: maxExecutionReads,
              largestRead,
            })
            expect(result.observed.identityBefore.bytes).toBe(bytes.length)
            expect(result.observed.identityAfter).toEqual(result.observed.identityBefore)
            expect(result.observed.kernel.liveLeases).toBe(0)
            expect(Array.from(result.values.slice(-6))).toEqual([1, 1, 1, 1, Number.NaN, 1])
            expect(Array.from(result.mask.slice(-6))).toEqual([1, 1, 1, 1, 0, 1])
            const { files } = await createMeasurementBundle(result)
            if (embedSubset)
              await expect(verifyMeasurement(files, { mode: 'subset' })).resolves.toMatchObject({
                verified: true,
              })
            await expect(
              verifyMeasurement(files, { mode: 'original', source: session }),
            ).resolves.toMatchObject({ verified: true })
          }
        } finally {
          await session.close()
        }
      }
      for (const limits of [
        { maxExecutionBytes: 119 },
        { maxExecutionBytes: 120, maxExecutionReads: 17 },
      ]) {
        const session = await openMeasurement(input, { limits })
        try {
          calls.length = 0
          await expect(session.plan(request)).rejects.toThrow('execution budget')
          expect(calls).toEqual([])
        } finally {
          await session.close()
        }
      }
    },
  )

  it('reports alignment scratch when an unaligned WDF view needs its own float32 copy', async () => {
    const { bytes } = map()
    const partial = new Uint8Array(bytes.length + 1).subarray(1)
    partial.set(bytes)
    const session = await openMeasurement({ kind: 'wdf', source: new MemorySource(partial) })
    try {
      for (const width of [1, 3]) {
        const job = await session.plan({ ...request, roi: { ...request.roi, width } })
        const result = await session.run(job, { embedSubset: true })
        const tile = width * request.roi.height
        const offsets = 5 * 4
        const products = tile * (7 * 9 + 5 * 4)
        expect(result.observed.kernel).toMatchObject({
          peakManagedBytes: offsets + products + result.observed.execution.largestRead,
          liveLeases: 0,
        })
      }
    } finally {
      await session.close()
    }
  })

  it('rounds the WDF interval budget down to complete float32 samples before predicting reads', async () => {
    const { bytes } = wdfMap(6, 5, 24, 'x')
    const input = { kind: 'wdf' as const, source: new MemorySource(bytes) }
    const recipe = {
      ...request,
      roi: { x: 1, y: 2, width: 2, height: 2 },
      peakA: { from: 500, to: 523 },
    }
    // After the window offsets, 480 bytes allow reads of at most 93 bytes.
    // Each pixel needs two reads (23 channels then one), never a 96-byte read.
    const tight = await openMeasurement(input, {
      limits: { maxWorkingBytes: 480, maxExecutionReads: 4 },
    })
    const exact = await openMeasurement(input, {
      limits: { maxWorkingBytes: 480, maxExecutionReads: 8 },
    })
    try {
      await expect(tight.plan(recipe)).rejects.toThrow('execution budget')
      const job = await exact.plan(recipe)
      const costs = { estimatedExecutionReads: 8, estimatedExecutionBytes: 384 }
      expect(job.costs).toMatchObject(costs)
      expect(job.withSubset).toMatchObject({ ...costs, strategy: 'selected-intervals' })
      for (const embedSubset of [false, true]) {
        const result = await exact.run(job, { embedSubset })
        expect(result.observed.execution).toEqual({ reads: 8, bytes: 384, largestRead: 92 })
        const { files } = await createMeasurementBundle(result)
        await expect(
          verifyMeasurement(files, { mode: embedSubset ? 'subset' : 'integrity' }),
        ).resolves.toMatchObject({ verified: true })
      }
    } finally {
      await tight.close()
      await exact.close()
    }
  })

  it('preserves cancellation while planning or revalidating a job before any read', async () => {
    const { source, calls } = map()
    const session = await openMeasurement({ kind: 'wdf', source })
    try {
      const job = await session.plan(request)
      calls.length = 0
      for (const phase of ['plan', 'run']) {
        const controller = new AbortController()
        const options = { signal: controller.signal }
        const pending =
          phase === 'plan' ? session.plan(request, options) : session.run(job, options)
        const reason = new Error('Stop while planning')
        controller.abort(reason)
        await expect(pending).rejects.toBe(reason)
      }
      expect(calls).toEqual([])
      expect((await session.run(job)).observed.kernel.liveLeases).toBe(0)
    } finally {
      await session.close()
    }
  })

  it('cancels mid-range and permits another execution after cleanup', async () => {
    const { source, dataOffset } = map()
    const cancellation = new AbortController()
    let abort = true
    const wrapped: ImageSource = {
      size: source.size,
      async read(offset, length, options) {
        if (abort && offset >= dataOffset) cancellation.abort()
        return source.read(offset, length, options)
      },
    }
    const session = await openMeasurement({ kind: 'wdf', source: wrapped })
    try {
      const job = await session.plan(request)
      await expect(session.run(job, { signal: cancellation.signal })).rejects.toMatchObject({
        name: 'AbortError',
      })
      abort = false
      expect((await session.run(job)).observed.kernel.liveLeases).toBe(0)
    } finally {
      await session.close()
    }
  })

  it('checks each binding against physical selections and the strong content identity', async () => {
    const { source, calls, set } = map()
    const session = await openMeasurement({ kind: 'wdf', source })
    try {
      const job = await session.plan(request)
      calls.length = 0
      await expect(
        session.run({ ...job, request: { ...request, roi: { ...request.roi, x: 1 } } }),
      ).rejects.toThrow('differs')
      await expect(
        session.run({ ...job, selection: { ...job.selection, centers: [1] } }),
      ).rejects.toThrow('differs')
      await expect(session.run({ ...job, schemaVersion: 2 })).rejects.toThrow('version')
      expect(calls.length).toBe(0)
      const first = await session.run(job)
      const expectedIdentity = first.project.sourceReferences[0]?.identity
      if (expectedIdentity?.kind !== 'scientific-dataset')
        throw new Error('Missing dataset identity')
      const expected = { ...expectedIdentity, datasetId: 'other' }
      const changing = session.run(job, { expectedIdentity: expected })
      expected.datasetId = expectedIdentity.datasetId
      await expect(changing).rejects.toThrow('Original source identity mismatch')
      const options = { embedSubset: false }
      const reference = session.run(job, options)
      options.embedSubset = true
      expect((await reference).samples).toBeUndefined()
      set(2, 1, 0, 300)
      calls.length = 0
      await expect(session.run(job, { expectedIdentity })).rejects.toThrow(
        'Original source identity mismatch',
      )
      expect(calls).toEqual([{ offset: 0, length: source.size }])
      const rebound = await session.run(job)
      expect(rebound.project.hashes.graph).toBe(first.project.hashes.graph)
      expect(rebound.project.hashes.invocation).not.toBe(first.project.hashes.invocation)
      expect(rebound.values[0]).not.toEqual(first.values[0])
    } finally {
      await session.close()
    }
  })

  it('rechecks a fresh range source even when the selected samples are unchanged', async () => {
    const { bytes, set } = map()
    const connect = () =>
      HttpRangeSource.open('https://example.test/private.wdf?signature=local-only', {
        async fetch(_url, init) {
          const range = new Headers(init?.headers).get('range') ?? ''
          const match = /^bytes=(\d+)-(\d+)$/u.exec(range)
          if (!match) throw new Error('Expected a byte range')
          const start = Number(match[1])
          const end = Number(match[2])
          return new Response(bytes.slice(start, end + 1), {
            status: 206,
            headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` },
          })
        },
      })
    const source = await connect()
    const session = await openMeasurement(
      { kind: 'wdf', source },
      { limits: { maxExecutionBytes: 120, maxExecutionReads: 18 } },
    )
    try {
      const job = await session.plan(request)
      const before = source.stats
      const first = await session.run(job, { embedSubset: true })
      expect(first.observed.identityAfter.bytes).toBe(bytes.length)
      expect(source.stats.transferBytes).toBe(before.transferBytes)
      const { files } = await createMeasurementBundle(first)
      for (const data of files.values())
        expect(new TextDecoder().decode(data)).not.toMatch(/private\.wdf|local-only/u)

      set(0, 0, 0, 123)
      const fresh = await openMeasurement(
        { kind: 'wdf', source: await connect() },
        { limits: job.limits },
      )
      try {
        await expect(verifyMeasurement(files, { mode: 'original', source: fresh })).rejects.toThrow(
          'Original source identity mismatch',
        )
        const rebound = await fresh.run(job, { embedSubset: true })
        expect(rebound.observed.execution).toMatchObject({ bytes: 120, reads: 18 })
        expect(rebound.samples).toEqual(first.samples)
        expect(rebound.values).toEqual(first.values)
        expect(rebound.mask).toEqual(first.mask)
        expect(rebound.project.hashes.invocation).not.toBe(first.project.hashes.invocation)
      } finally {
        await fresh.close()
      }
    } finally {
      await session.close()
    }
  })

  it('refuses a changing source between identity passes', async () => {
    const { source, set, dataOffset } = map()
    const wrapped: ImageSource = {
      size: source.size,
      async read(offset, length) {
        if (offset >= dataOffset) set(2, 1, 0, 400)
        return source.read(offset, length)
      },
    }
    const session = await openMeasurement({ kind: 'wdf', source: wrapped })
    try {
      await expect(session.run(await session.plan(request))).rejects.toThrow(
        'changed during execution',
      )
    } finally {
      await session.close()
    }
  })

  it('rejects malformed and oversized requests without reading numeric data', async () => {
    const { calls, source } = map()
    const session = await openMeasurement({ kind: 'wdf', source })
    try {
      calls.length = 0
      for (const bad of [
        null,
        [],
        { ...request, schemaVersion: 2 },
        { ...request, path: '/secret' },
        { ...request, peakB: { from: 0, to: Infinity } },
        { ...request, roi: { ...request.roi, x: -1 } },
        { ...request, roi: { ...request.roi, width: 999999 } },
      ])
        expect(() => parseMeasurementRequest(bad)).toThrow()
      await expect(session.plan({ ...request, unit: 'nm' })).rejects.toThrow('uses cm⁻¹')
      await expect(session.plan({ ...request, roi: { ...request.roi, x: 5 } })).rejects.toThrow()
      await expect(session.plan({ ...request, spectralAxis: 'bad' })).rejects.toThrow('axis')
      await expect(session.plan({ ...request, peakB: { from: 490, to: 493 } })).rejects.toThrow()
      await expect(session.plan(request, { signal: AbortSignal.abort() })).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(calls.length).toBe(0)
    } finally {
      await session.close()
    }
  })

  it('rejects incomplete or changed profile limits before reading the new source', async () => {
    const { source, calls } = map()
    const input = { kind: 'wdf' as const, source }
    const session = await openMeasurement(input)
    try {
      const job = await session.plan(request)
      const { maxMetadataReads: _reads, ...missing } = job.limits
      calls.length = 0
      for (const limits of [
        missing,
        { ...job.limits, maxPixels: 1 },
        { ...job.limits, maxSubsetBytes: 2 ** 27 },
        { ...job.limits, maxSelectedChannels: 4097 },
        { ...job.limits, extra: 1 },
        { ...job.limits, maxExecutionBytes: 0 },
      ]) {
        await expect(openMeasurement(input, { limits })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
      }
      const limits = { ...job.limits, maxWorkingBytes: 2 ** 28 }
      await expect(openMeasurement(input, { limits })).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
      expect(calls).toEqual([])
    } finally {
      await session.close()
    }
  })

  it('enforces metadata, identity, execution and working budgets before overreading', async () => {
    const { calls, source } = map()
    const input = { kind: 'wdf' as const, source }
    await expect(openMeasurement(input, { limits: { maxMetadataBytes: 1 } })).rejects.toMatchObject(
      { code: 'LIMIT_EXCEEDED' },
    )
    await expect(openMeasurement(input, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(calls).toEqual([])
    await expect(openMeasurement(input, { limits: { maxMetadataReads: 2 } })).rejects.toThrow(
      'read count',
    )
    expect(calls).toHaveLength(2)
    for (const limits of [
      { maxWorkingBytes: 2 },
      { maxExecutionBytes: 4 },
      { maxIdentityBytes: 10 },
      { maxExecutionReads: 1 },
    ]) {
      const session = await openMeasurement(input, { limits })
      try {
        calls.length = 0
        await expect(session.plan(request)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
        expect(calls).toEqual([])
      } finally {
        await session.close()
      }
    }
  })
})
