import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  createMeasurementBundle,
  type MeasurementInput,
  openMeasurement,
  openMeasurementPreview,
  type PeakRatioRequest,
  verifyMeasurement,
} from '../src/analysis/measurements/index.ts'
import { createScientificFileContext } from '../src/scientific/browser.ts'
import { MemorySource } from '../src/source.ts'

const request: PeakRatioRequest = {
  schemaVersion: 1,
  operation: 'peak-ratio',
  datasetId: 'raster',
  spectralAxis: 'channel',
  unit: 'nm',
  roi: { x: 0, y: 0, width: 2, height: 2 },
  peakA: { from: 410, to: 415 },
  backgroundA: { from: 400, to: 400 },
  peakB: { from: 490, to: 490 },
  backgroundB: { from: 470, to: 470 },
}

// Four spectra. The second pixel has a missing peak, the third a zero
// denominator. The missing sample in the last pixel is outside all windows.
function cube(order: 'bip' | 'bil' | 'bsq' = 'bip', unsigned = false) {
  const missing = unsigned ? 65535 : -32768
  const pixels = [
    [2, 4, 6, 7, 7, 10],
    [1, missing, 9, 7, 7, 8],
    [4, 4, 8, 7, 7, 7],
    [5, 2, 3, missing, 7, 8],
  ]
  const header = `ENVI
samples = 2
lines = 2
bands = 6
header offset = 3
description = {Private acquisition}
file type = ENVI Standard
data type = ${unsigned ? 12 : 2}
byte order = ${order === 'bil' ? 1 : 0}
interleave = ${order}
data ignore value = ${missing}
wavelength = {400,410,415,460,470,490}
wavelength units = nm
`
  const data = new Uint8Array(3 + 24 * 2)
  const view = new DataView(data.buffer)
  for (const [p, point] of pixels.entries()) {
    for (const [k, value] of point.entries()) {
      const index =
        order === 'bip'
          ? p * 6 + k
          : order === 'bsq'
            ? k * 4 + p
            : Math.floor(p / 2) * 12 + k * 2 + (p % 2)
      view.setUint16(3 + index * 2, value, order !== 'bil')
    }
  }
  return { header, data, missing }
}

function pair(header: string, data: Uint8Array): MeasurementInput {
  const file = new MemorySource(data)
  let resolved = false
  return {
    kind: 'envi',
    source: new MemorySource(new TextEncoder().encode(header)),
    primaryName: 'Private/photo.hdr',
    companions: {
      async resolve(req) {
        if (req.kind !== 'role' || req.role !== 'data' || req.relativeName !== 'Private/photo.bin')
          return undefined
        if (resolved) throw new Error('A replay must use the same data object')
        resolved = true
        return { id: 'Private/photo.bin', source: file }
      },
    },
  }
}

describe('ENVI wavelength measurements', () => {
  for (const order of ['bip', 'bil', 'bsq'] as const) {
    it(`retains the native ${order} samples, marker and both resource identities`, async () => {
      const unsigned = order === 'bil'
      const { header, data, missing } = cube(order, unsigned)
      const input = pair(header, data)
      const session = await openMeasurement(input)
      try {
        expect(session.inspection.sourceBytes).toBe(header.length + data.length)
        const job = await session.plan(request)
        expect(job.selection).toMatchObject({
          axis: { unit: 'nm', calibration: { kind: 'sidecar', resourceId: 'header' } },
          sampleType: unsigned ? 'uint16' : 'int16',
          sampleUnit: null,
          missingSamples: [missing],
          selectedIndices: [0, 1, 2, 4, 5],
          centers: [400, 410, 415, 470, 490],
        })
        expect(job.costs).toMatchObject({
          identityBytesPerPass: header.length + data.length,
          selectedSampleBytes: 40,
        })
        expect(job.access.strategy).toBe(
          order === 'bip' ? 'interleaved-spectra' : 'selected-planes',
        )
        for (const embedSubset of [true, false]) {
          const result = await session.run(job, { embedSubset })
          expect([...result.values.slice(-4)]).toEqual([2, NaN, NaN, -5])
          expect([...result.mask.slice(-4)]).toEqual([1, 0, 0, 1])
          expect(result.observed.execution.bytes).toBe(order === 'bip' ? 48 : 40)
          expect(result.observed.identityBefore.bytes).toBe(header.length + data.length)
          expect(result.observed.identityAfter).toEqual(result.observed.identityBefore)
          const { identity } = result.project.sourceReferences[0] ?? {}
          expect(identity).toMatchObject({
            resources: [
              { id: 'data', identity: { digest: createHash('sha256').update(data).digest('hex') } },
              {
                id: 'header',
                identity: { digest: createHash('sha256').update(header).digest('hex') },
              },
            ],
          })
          const { files, summary } = await createMeasurementBundle(result)
          expect(summary.embeddedSampleBytes).toBe(embedSubset ? 40 : 0)
          for (const [name, bytes] of files) {
            if (name.endsWith('.json'))
              expect(new TextDecoder().decode(bytes)).not.toContain('Private')
          }
          if (embedSubset) {
            expect(result.samples).toBeInstanceOf(unsigned ? Uint16Array : Int16Array)
            expect(result.samples?.[6]).toBe(missing)
            await expect(verifyMeasurement(files, { mode: 'subset' })).resolves.toMatchObject({
              verified: true,
            })
          } else {
            await expect(verifyMeasurement(files, { mode: 'subset' })).rejects.toThrow(
              'No numeric subset',
            )
          }
          await expect(
            verifyMeasurement(files, { mode: 'original', source: session }),
          ).resolves.toMatchObject({ verified: true })
        }
      } finally {
        await session.close()
      }
    })
  }

  it('keeps unitless cubes available for raw planes and refuses unsupported calibration', async () => {
    const { header, data } = cube()
    for (const [text, diagnostic] of [
      [header.replace('wavelength units = nm', ''), /explicit nm units/u],
      [header.replace('units = nm', 'units = um'), /explicit nm units/u],
      [header.replace('-32768', '-32769'), /ignore value/u],
    ] as const) {
      const session = await openMeasurement(pair(text, data))
      try {
        expect(session.inspection.datasets[0]?.rawReads).toContain('plane')
        expect(session.inspection.operations[0]).toMatchObject({ available: false })
        await expect(session.plan(request)).rejects.toThrow(diagnostic)
      } finally {
        await session.close()
      }
    }
  })

  it('rejects changes to the marker, sidecar or read ledger even with new file digests', async () => {
    const { header, data } = cube()
    const session = await openMeasurement(pair(header, data))
    try {
      const job = await session.plan(request)
      const result = await session.run(job, { embedSubset: true })
      const selection = job.selection
      if (selection.kind !== 'spectral') throw new Error('Expected ENVI windows')
      for (const [replacement, diagnostic] of [
        [{ ...selection, missingSamples: [65535] }, /ignore value/u],
        [{ ...selection, missingSamples: [] }, /project/iu],
        [{ ...selection, axis: { ...selection.axis, calibration: null } }, /calibration/u],
      ] as const) {
        const { files } = await createMeasurementBundle({
          ...result,
          job: { ...job, selection: replacement },
        })
        await expect(verifyMeasurement(files, { mode: 'integrity' })).rejects.toThrow(diagnostic)
      }
      const { observed } = result
      const { files } = await createMeasurementBundle({
        ...result,
        observed: { ...observed, execution: { reads: 2, bytes: 47, largestRead: 24 } },
      })
      await expect(verifyMeasurement(files, { mode: 'integrity' })).rejects.toThrow(
        'Recorded ENVI reads',
      )
    } finally {
      await session.close()
    }
  })

  it('binds directory-picker companions and detects changes outside the chosen samples', async () => {
    const { header, data } = cube()
    const bind = (files: File[], text = header) => {
      const { primary, companions } = createScientificFileContext(new File([text], 'private.hdr'), {
        companions: files,
      })
      if (!primary.name || !companions) throw new Error('Invalid file set')
      return openMeasurement({
        kind: 'envi',
        source: primary.source,
        primaryName: primary.name,
        companions,
      })
    }
    const binary = new File([data], 'private')
    const duplicate = new File([data], 'private.bin')
    await expect(bind([])).rejects.toThrow('companion')
    await expect(bind([binary, duplicate])).rejects.toThrow('unique ENVI')
    const session = await bind([binary])
    try {
      const { files } = await createMeasurementBundle(
        await session.run(await session.plan(request), { embedSubset: true }),
      )
      const altered = data.slice()
      altered[0] = 1
      for (const source of [
        await bind([binary], header.replace('Private', 'Changed')),
        await bind([new File([altered], 'private.bin')]),
      ]) {
        try {
          await expect(verifyMeasurement(files, { mode: 'original', source })).rejects.toThrow(
            'identity mismatch',
          )
        } finally {
          await source.close()
        }
      }
    } finally {
      await session.close()
    }
  })

  it('accounts for two-byte intervals, preview reads and both resources in the budgets', async () => {
    const { header, data } = cube()
    const limits = { maxExecutionBytes: 40, maxIdentityBytes: header.length + data.length - 1 }
    const preview = await openMeasurementPreview(pair(header, data), { limits })
    const session = await openMeasurement(pair(header, data), { limits })
    try {
      const result = await preview.preview(request)
      expect(result.access.strategy).toBe('selected-intervals')
      expect(result.observed.execution.bytes).toBe(40)
      expect(result.estimatedExecutionBytes).toBe(40)
      expect(result.estimatedExecutionReads).toBe(result.observed.execution.reads)
      await expect(session.plan(request)).rejects.toThrow('maxIdentityBytes')
    } finally {
      await preview.close()
      await session.close()
    }
  })
})
