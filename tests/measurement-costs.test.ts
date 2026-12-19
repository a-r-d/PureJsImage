import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'
import {
  createMeasurementBundle,
  type MeasurementInput,
  measurementCosts,
  openMeasurement,
  openMeasurementPreview,
  type PeakRatioRequest,
  parseMeasurementRequest,
  verifyMeasurement,
} from '../src/analysis/measurements/index.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { HttpRangeSource } from '../src/sources/http-range.ts'
import { sparseBcf, uncalibratedBcf } from './helpers/bcf.ts'

const request: PeakRatioRequest = {
  schemaVersion: 1,
  operation: 'peak-ratio',
  datasetId: 'image',
  spectralAxis: 'shift',
  unit: 'cm⁻¹',
  roi: { x: 1, y: 1, width: 3, height: 2 },
  peakA: { from: 500, to: 501 },
  backgroundA: { from: 502, to: 502 },
  peakB: { from: 504, to: 504 },
  backgroundB: { from: 507, to: 507 },
}

async function example(name: 'eds' | 'ndvi') {
  const json: unknown = JSON.parse(
    await readFile(`examples/verified-measurements/${name}.json`, 'utf8'),
  )
  return parseMeasurementRequest(json)
}

describe('measurement costs and unverified previews', () => {
  it.each(['x', 'y'] as const)(
    'reuses %s-fast metadata and counts each read once',
    async (fast) => {
      const { bytes, dataOffset } = wdfMap(5, 4, 12, fast)
      const calls: number[] = []
      const source: ImageSource = {
        size: bytes.length,
        async read(offset, length) {
          calls.push(length)
          return bytes.subarray(offset, offset + length)
        },
      }
      const input = { kind: 'wdf', source } as const
      const limited = await openMeasurement(input, {
        limits: { maxIdentityBytes: bytes.length - 1 },
      })
      const reader = await openMeasurementPreview(input, { limits: { maxIdentityBytes: 1 } })
      const full = await openMeasurement(input)
      try {
        calls.length = 0
        await expect(limited.plan(request)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
        expect(calls).toEqual([])
        const first = await reader.preview(request)
        expect(first.status).toBe('unverified')
        expect(first).not.toHaveProperty('project')
        expect(first).not.toHaveProperty('job')
        expect(first).not.toHaveProperty('samples')
        expect(first.observed).not.toHaveProperty('identityBefore')
        expect(first.estimatedExecutionReads).toBe(calls.length)
        expect(first.estimatedExecutionBytes).toBe(calls.reduce((sum, n) => sum + n, 0))
        expect(first.observed.execution.bytes).toBe(first.estimatedExecutionBytes)
        expect(first.observed.kernel.liveLeases).toBe(0)
        expect(calls.every((n) => n < dataOffset)).toBe(true)
        // A plain JavaScript caller cannot turn the display result into an archive.
        const save: unknown = createMeasurementBundle
        const verify: unknown = verifyMeasurement
        const costs: unknown = measurementCosts
        if (
          typeof save !== 'function' ||
          typeof verify !== 'function' ||
          typeof costs !== 'function'
        )
          throw new Error('Missing measurement API')
        await expect(save(first)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
        await expect(verify(first, { mode: 'integrity' })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
        expect(() => costs(first)).toThrow(/full run/)
        await expect(full.run(first)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
        const point = await reader.readSpectrum(4, 3)
        expect(point.execution).toEqual({ reads: 1, largestRead: 48, bytes: 48 })
        expect(point.coordinateUnit).toBe('cm⁻¹')
        expect(point.coordinates[11]).toBe(511)
        expect(point.values[11]).toBe(4 + 256 * 3 + 11)
        await expect(reader.readSpectrum(5, 0)).rejects.toThrow()
        const again = await reader.preview(request)
        expect(again.observed).toEqual(first.observed)
        expect(again.values).toEqual(first.values)
        expect(calls).toHaveLength(first.observed.execution.reads * 2 + 1)
        calls.length = 0
        const job = await full.plan(request)
        const result = await full.run(job, { embedSubset: true })
        expect(result.values).toEqual(first.values)
        expect(result.mask).toEqual(first.mask)
        expect(measurementCosts(result).output.bundleBytes).toBeNull()
        const { files } = await createMeasurementBundle(result)
        const { logical, memory, output, transport } = measurementCosts(result, files)
        expect(logical.run).toEqual({
          reads: calls.length,
          bytes: calls.reduce((sum, n) => sum + n, 0),
          largestRead: Math.max(...calls),
        })
        expect(logical.total.bytes).toBe(logical.run.bytes + logical.metadata.bytes)
        expect(logical.total.reads).toBe(logical.run.reads + logical.metadata.reads)
        expect(logical.identity).toEqual({
          reads: 2,
          bytes: 2 * bytes.length,
          largestRead: bytes.length,
        })
        expect(logical.revalidation).toEqual(full.inspection.observedMetadata)
        expect(output).toEqual({
          valuesBytes: 336,
          maskBytes: 42,
          samplesBytes: 120,
          classesBytes: 0,
          arrayBytes: 498,
          bundleBytes: [...files.values()].reduce((n, part) => n + part.byteLength, 0),
        })
        expect(memory).toEqual({
          peakManagedKernelBytes: result.observed.kernel.peakManagedBytes,
          peakRssBytes: null,
          readerWorkingBytes: null,
        })
        expect(transport).toEqual({ requests: null, bytes: null })
        structuredClone(result.values, { transfer: [result.values.buffer] })
        expect(() => measurementCosts(result)).toThrow(/before transferring/)
      } finally {
        await Promise.all([reader.close(), full.close(), limited.close()])
      }
      await reader.close()
      await expect(reader.preview(request)).rejects.toThrow(/closed/)
      await expect(reader.readSpectrum(0, 0)).rejects.toThrow(/closed/)
    },
  )

  it('keeps WDF acquisition order without assigning units to a unitless X list', async () => {
    const { bytes, shiftOffset } = wdfMap(5, 4, 12, 'x')
    new DataView(bytes.buffer).setUint32(shiftOffset - 4, 0, true)
    const reader = await openMeasurementPreview({ kind: 'wdf', source: new MemorySource(bytes) })
    try {
      const point = await reader.readSpectrum(2, 3)
      expect(point.coordinateUnit).toBeNull()
      expect(point.coordinates[5]).toBe(5)
      expect(point.values[5]).toBe(2 + 3 * 256 + 5)
      await expect(reader.preview(request)).rejects.toThrow(/no calibrated shift/)
    } finally {
      await reader.close()
    }
  })

  it('retains native BCF events and allows only raw indices without calibration', async () => {
    const data = await readFile('tests/fixtures/scientific-containers/bcf-map.bcf')
    const open = (bytes: Uint8Array) =>
      openMeasurementPreview({ kind: 'bcf', source: new MemorySource(bytes) })
    const map = await open(data)
    const raw = await open(uncalibratedBcf(data))
    const partial = await open(sparseBcf(data))
    const eds = await example('eds')
    try {
      const point = await map.readSpectrum(2, 1)
      expect(point.coordinateUnit).toBe('keV')
      expect(Array.from(point.coordinates)).toEqual([0.25, 0.375, 0.5, 0.625])
      expect(point.values[3]).toBe(70000)
      const indexed = await raw.readSpectrum(2, 1)
      expect(indexed.coordinateUnit).toBeNull()
      expect(indexed.coordinates).toEqual(Float64Array.of(0, 1, 2, 3))
      expect(indexed.values).toEqual(point.values)
      expect(indexed.execution.bytes).toBe(0)
      const preview = await map.preview(eds)
      expect(preview.values.at(-1)).toBe(-3 / (60 - 70000))
      expect(preview.observed.execution).toEqual({ reads: 0, bytes: 0, largestRead: 0 })
      expect(preview.observed.metadata.bytes).toBe(3380)
      await expect(raw.preview(eds)).rejects.toThrow(/no keV/)
      await expect(partial.preview(eds)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
      await expect(partial.readSpectrum(0, 0)).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    } finally {
      await Promise.all([map.close(), raw.close(), partial.close()])
    }
  })

  it('enforces read and working limits and can retry after cancelling a source read', async () => {
    const { bytes, dataOffset } = wdfMap(5, 4, 12, 'y')
    let samples = 0
    const stop = new AbortController()
    const reason = new Error('moved selection')
    const source: ImageSource = {
      size: bytes.length,
      async read(offset, length, options) {
        if (offset >= dataOffset && ++samples === 1) {
          stop.abort(reason)
          options?.signal?.throwIfAborted()
        }
        return bytes.subarray(offset, offset + length)
      },
    }
    const input = { kind: 'wdf', source } as const
    const limited = await openMeasurementPreview(input, { limits: { maxExecutionBytes: 15 } })
    const tiny = await openMeasurementPreview(input, { limits: { maxWorkingBytes: 1 } })
    const reader = await openMeasurementPreview(input)
    try {
      await expect(limited.preview(request)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      await expect(limited.readSpectrum(0, 0)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      await expect(tiny.preview(request)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      await expect(tiny.readSpectrum(0, 0)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      expect(samples).toBe(0)
      const attempt = reader.preview(request, { signal: stop.signal })
      const busy = reader.readSpectrum(0, 0)
      await expect(attempt).rejects.toBe(reason)
      await expect(busy).rejects.toThrow(/busy/)
      expect(samples).toBe(1)
      const retry = await reader.preview(request)
      expect(retry.values.at(-1)).toBe(1)
      expect(retry.observed.execution.reads).toBe(samples - 1)
    } finally {
      await Promise.all([limited.close(), tiny.close(), reader.close()])
    }
  })

  it('checks a replacement ETag on a cache miss and rejects the changed original', async () => {
    const { bytes, dataOffset } = wdfMap(5, 4, 12, 'x')
    let version = 1
    const open = () =>
      HttpRangeSource.open('https://example.test/measurement', {
        async fetch(_url, init) {
          const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '')
          if (!range) throw new Error('Expected a byte range')
          const start = Number(range[1]),
            end = Number(range[2])
          return new Response(bytes.slice(start, end + 1), {
            status: 206,
            headers: {
              'content-range': `bytes ${start}-${end}/${bytes.length}`,
              etag: `"snapshot-${version}"`,
            },
          })
        },
      })
    const first = await open()
    const input = { kind: 'wdf', source: first } as const
    const quick = await openMeasurementPreview(input)
    const session = await openMeasurement(input)
    try {
      const old = await quick.preview(request)
      const result = await session.run(await session.plan(request))
      const { files } = await createMeasurementBundle(result)
      // Change one sample outside the selected region.
      new DataView(bytes.buffer).setFloat32(dataOffset, 999, true)
      version++
      const before = first.stats.requests
      expect((await quick.preview(request)).values).toEqual(old.values)
      expect(first.stats.requests).toBe(before)
      first.clearCache()
      await expect(quick.preview(request)).rejects.toThrow(/etag changed/)
      const next = await open()
      const reopened = await openMeasurement({ kind: 'wdf', source: next })
      try {
        expect((await reopened.run(result.job)).values).toEqual(old.values)
        await expect(
          verifyMeasurement(files, { mode: 'original', source: reopened }),
        ).rejects.toThrow(/identity mismatch/)
      } finally {
        await reopened.close()
        next.clearCache()
      }
    } finally {
      await Promise.all([quick.close(), session.close()])
      first.clearCache()
    }
  })

  it('counts masked NDVI input separately and detects a changed metadata companion', async () => {
    const { primary, companions } = await createScientificPathContext(
      'tests/fixtures/optical/MTD_MSIL2A.xml',
    )
    const input: MeasurementInput = {
      kind: 'sentinel2',
      source: primary.source,
      ...(companions ? { companions } : {}),
    }
    const ndvi = await example('ndvi')
    const quick = await openMeasurementPreview(input, { limits: { maxIdentityBytes: 1 } })
    const session = await openMeasurement(input)
    const changed = await openMeasurement({
      ...input,
      companions: {
        async resolve(req, options) {
          const file = await companions?.resolve(req, options)
          if (!file || req.kind !== 'relative-name' || !req.name.endsWith('/MTD_TL.xml'))
            return file
          const content = await file.source.read(0, file.source.size)
          const xml = new TextDecoder().decode(content)
          const replacement = new TextEncoder().encode(xml.replaceAll('\n', ' '))
          expect(replacement.byteLength).toBe(content.byteLength)
          expect(replacement).not.toEqual(content)
          return { ...file, source: new MemorySource(replacement) }
        },
      },
    })
    try {
      const view = await quick.preview(ndvi)
      expect(view.estimatedExecutionBytes).toBeNull()
      expect(view.estimatedExecutionReads).toBeNull()
      expect(view.observed.execution.bytes).toBe(5821)
      await expect(quick.readSpectrum(0, 0)).rejects.toThrow(/Raman or EDS/)
      const result = await session.run(await session.plan(ndvi), { embedSubset: true })
      expect(view.values).toEqual(result.values)
      expect(view.mask).toEqual(result.mask)
      const costs = measurementCosts(result)
      expect(costs.output).toMatchObject({ samplesBytes: 60, classesBytes: 6, arrayBytes: 141 })
      expect(costs.logical.identity).toEqual({
        reads: 10,
        bytes: 27248,
        largestRead: result.observed.identityBefore.largestRead,
      })
      expect((await changed.run(result.job)).values).toEqual(view.values)
      const { files } = await createMeasurementBundle(result)
      await expect(verifyMeasurement(files, { mode: 'original', source: changed })).rejects.toThrow(
        /identity mismatch/,
      )
    } finally {
      await Promise.all([quick.close(), session.close(), changed.close()])
    }
  })
})
