import { createHash } from 'node:crypto'
import {
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../src/analysis/canonical-json.ts'
import {
  createMeasurementBundle,
  type MeasurementFiles,
  type MeasurementResult,
  openMeasurement,
  parseMeasurementRequest,
  verifyMeasurement,
} from '../src/analysis/measurements/index.ts'
import {
  openMeasurementFile,
  readMeasurementDirectory,
  writeMeasurementDirectory,
} from '../src/analysis/measurements/node.ts'
import { FileSource } from '../src/node-source.ts'
import { arrayValue, recordValue } from '../src/scientific/dataset.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const path = 'tests/fixtures/scientific-containers/raman.wdf'
const selection: unknown = JSON.parse(
  await readFile('examples/verified-measurements/raman.json', 'utf8'),
)
const request = parseMeasurementRequest(selection)
async function measure(embedSubset = true) {
  const input = Uint8Array.from(await readFile(path))
  const session = await openMeasurement({
    kind: 'wdf',
    source: new MemorySource(input, {
      identity: {
        kind: 'remote',
        stability: 'best-effort',
        strength: 'weak',
        size: input.length,
        url: 'https://example.org/secret-staff/input?signature=do-not-persist',
      },
    }),
  })
  try {
    const job = await session.plan(request)
    return await session.run(job, { embedSubset })
  } finally {
    await session.close()
  }
}
function file(files: MeasurementFiles, name: string) {
  const data = files.get(name)
  if (!data) throw new Error('Missing test payload')
  return data
}

function json(value: unknown) {
  return new TextEncoder().encode(canonicalJson(value))
}
function decode(data: Uint8Array) {
  const raw: unknown = JSON.parse(new TextDecoder().decode(data))
  return recordValue(raw, 'Test JSON')
}
function digest(data: Uint8Array) {
  return { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }
}

// Deliberately update the outer checksums to exercise semantic verification.
function repack(
  files: MeasurementFiles,
  edit: (manifest: Record<string, unknown>, files: Map<string, Uint8Array>) => void,
) {
  const result = new Map(files)
  const manifest = { ...decode(file(files, 'measurement.json')) }
  edit(manifest, result)
  const index = recordValue(manifest.files, 'File index')
  manifest.files = Object.fromEntries(
    Object.keys(index).map((name) => [name, digest(file(result, name))]),
  )
  const data = json(manifest)
  result.set('measurement.json', data)
  result.set('complete.json', json({ schemaVersion: 1, manifest: digest(data) }))
  return result
}

describe('measurement artifact verification', () => {
  it('separates recorded provenance from the current verifier and keeps the old bytes', async () => {
    const result = await measure()
    const { files } = await createMeasurementBundle(result)
    const { createdWith } = result.project
    const producer = {
      ...createdWith,
      packageVersion: createdWith.packageVersion === '0.28.0' ? '0.28.1' : '0.28.0',
    }
    const project = { ...result.project, createdWith: producer }
    const edited = repack(files, (manifest, saved) => {
      manifest.implementation = {
        ...recordValue(manifest.implementation, 'implementation'),
        ...producer,
      }
      saved.set('project.json', json(project))
    })
    const before = new Map([...edited].map(([name, bytes]) => [name, bytes.slice()]))
    const source = await openMeasurementFile('wdf', path)
    try {
      for (const options of [
        { mode: 'integrity' },
        { mode: 'subset' },
        { mode: 'original', source },
      ] as const) {
        await expect(verifyMeasurement(edited, options)).resolves.toMatchObject({
          verified: true,
          producer,
          verifier: createdWith,
          replay: { reason: null },
        })
      }
    } finally {
      await source.close()
    }
    expect(edited).toEqual(before)
    await expect(createMeasurementBundle({ ...result, project })).rejects.toThrow('different build')
    const stale = repack(files, (_, saved) => saved.set('project.json', json(project)))
    await expect(verifyMeasurement(stale, { mode: 'integrity' })).rejects.toThrow(
      'producer differs',
    )
  })

  it('checks a saved invocation without executing an unavailable provider or implementation', async () => {
    const result = await measure()
    const { files } = await createMeasurementBundle(result)
    const policy = result.project.providerPolicy
    if (policy?.mode !== 'pinned') throw new Error('Expected pinned measurements')
    const source = await openMeasurementFile('wdf', path)
    try {
      for (const [pin, implementation] of [
        [{ providerId: 'external.lab' }, { providerId: 'external.lab' }],
        [{ providerVersion: 2 }, { providerVersion: 2 }],
        [{ buildFingerprint: 'other-build' }, {}],
        [{}, { implementationVersion: '2.0.0' }],
      ] as const) {
        const different = repack(files, (manifest, saved) => {
          saved.set(
            'project.json',
            json({ ...result.project, providerPolicy: { ...policy, ...pin } }),
          )
          manifest.implementation = {
            ...recordValue(manifest.implementation, 'implementation'),
            ...implementation,
          }
        })
        const integrity = await verifyMeasurement(different, { mode: 'integrity' })
        expect(integrity).toMatchObject({
          verified: true,
          replay: { subset: 'incompatible', original: 'incompatible', reason: expect.any(String) },
          checks: { numericValuesAndMaskMatched: null, originalContentMatched: false },
        })
        for (const options of [
          { mode: 'subset' },
          {
            mode: 'original',
            source: {
              ...source,
              async run(): Promise<never> {
                throw new Error('Unexpected replay')
              },
            },
          },
        ] as const) {
          await expect(verifyMeasurement(different, options)).rejects.toMatchObject({
            code: 'UNSUPPORTED_OPERATION',
            message: integrity.replay.reason,
          })
        }
      }
      const exactPin = repack(files, (_, saved) => {
        const providerPolicy = {
          ...policy,
          buildFingerprint: result.project.createdWith.buildFingerprint,
        }
        saved.set('project.json', json({ ...result.project, providerPolicy }))
      })
      await expect(
        verifyMeasurement(exactPin, { mode: 'original', source }),
      ).resolves.toMatchObject({ verified: true })
    } finally {
      await source.close()
    }
  })

  it('declines unexpected operation versions and conflicting or missing pins after rehashing', async () => {
    const result = await measure()
    const { files } = await createMeasurementBundle(result)
    const { project } = result
    const graph = {
      ...project.graph,
      nodes: project.graph.nodes.map((node) => ({
        ...node,
        operation: { ...node.operation, version: 2 },
      })),
    }
    for (const [fields, diagnostic] of [
      [{ graph }, /operation or version/u],
      [{ graph: { ...project.graph, schemaVersion: 2 } }, /graph version/u],
      [{ providerPolicy: { mode: 'reference-only' } }, /requires a pinned provider/u],
      [{ providerPolicy: { ...project.providerPolicy, providerVersion: 2 } }, /provider pin/u],
      [{ hashes: { ...project.hashes, invocation: '0'.repeat(64) } }, /recipe and hashes/u],
    ] as const) {
      const changed = repack(files, (_, saved) =>
        saved.set('project.json', json({ ...project, ...fields })),
      )
      await expect(verifyMeasurement(changed, { mode: 'integrity' })).rejects.toThrow(diagnostic)
    }
    const forged = repack(files, (manifest) => {
      manifest.implementation = {
        ...recordValue(manifest.implementation, 'implementation'),
        details: 'arbitrary',
      }
    })
    await expect(verifyMeasurement(forged, { mode: 'integrity' })).rejects.toThrow(
      'producer differs',
    )
  })

  it('still checks the summary, masks and preview when replay is unavailable', async () => {
    const { files } = await createMeasurementBundle(await measure())
    for (const [name, diagnostic] of [
      ['summary.json', /summary differs/u],
      ['mask.npy', /mask|validity/iu],
      ['preview.bmp', /preview differs/u],
    ] as const) {
      const broken = repack(files, (manifest, saved) => {
        manifest.implementation = {
          ...recordValue(manifest.implementation, 'implementation'),
          implementationVersion: '2.0.0',
        }
        const bytes = file(saved, name).slice()
        if (name === 'summary.json') {
          saved.set(name, json({ ...decode(bytes), embeddedSampleBytes: 0 }))
        } else {
          bytes[bytes.length - 1] = 2
          saved.set(name, bytes)
        }
      })
      await expect(verifyMeasurement(broken, { mode: 'integrity' })).rejects.toThrow(diagnostic)
    }
  })

  it('checks the exact Sentinel-2 grid, 20 m classes and their effect on 10 m pixels', async () => {
    const source = await openMeasurementFile('sentinel2', 'tests/fixtures/optical/MTD_MSIL2A.xml')
    try {
      const job = await source.plan({
        schemaVersion: 1,
        operation: 'ndvi',
        datasetId: 'B04',
        roi: { x: 63, y: 63, width: 5, height: 3 },
        maskClouds: true,
      })
      const result = await source.run(job, { embedSubset: true })
      const { files } = await createMeasurementBundle(result)
      // A session adapter may return the right values but omit or convert a native plane.
      const { samples, classes, ...outputs } = result
      if (!samples || !classes) throw new Error('Expected a screened sample grid')
      for (const response of [
        outputs,
        { ...outputs, samples },
        { ...outputs, samples: Float32Array.from(samples), classes },
        { ...result, values: Float64Array.from(result.values) },
        { ...result, job: { ...job, warnings: ['Rebound to a different plan'] } },
      ]) {
        await expect(
          verifyMeasurement(files, {
            mode: 'original',
            source: {
              ...source,
              async run() {
                return response
              },
            },
          }),
        ).rejects.toThrow(/replayed/iu)
      }
      const values = result.values.slice()
      values[0] = 0
      await expect(
        verifyMeasurement(files, {
          mode: 'original',
          source: {
            ...source,
            async run() {
              return { ...result, values }
            },
          },
        }),
      ).resolves.toMatchObject({
        verified: false,
        firstDifference: { field: 'value', x: 63, y: 63, saved: 'NaN', recomputed: 0 },
      })
      const missing = new Map(files)
      missing.delete('classes.npy')
      await expect(verifyMeasurement(missing, { mode: 'subset' })).rejects.toThrow()
      const shifted = repack(files, (m) => {
        const job = recordValue(m.job, 'job')
        m.job = {
          ...job,
          selection: {
            ...recordValue(job.selection, 'selection'),
            regionPixelToWorld: [10, 0, 500640, 0, -10, 4199370],
          },
        }
      })
      await expect(verifyMeasurement(shifted, { mode: 'integrity' })).rejects.toThrow(
        /calibration/u,
      )
      const changeClass = (code: number) =>
        repack(files, (_, copy) => {
          const classes = Uint8Array.from(file(copy, 'classes.npy'))
          classes[classes.length - 6] = code
          copy.set('classes.npy', classes)
        })
      await expect(verifyMeasurement(changeClass(12), { mode: 'integrity' })).rejects.toThrow(
        /classes/u,
      )
      // Class 1 and class 3 both invalidate the pixel. Only the original
      // can catch this change to the contributing cell itself.
      const altered = changeClass(3)
      expect((await verifyMeasurement(altered, { mode: 'subset' })).verified).toBe(true)
      expect(await verifyMeasurement(altered, { mode: 'original', source })).toMatchObject({
        verified: false,
        checks: { numericValuesAndMaskMatched: true, embeddedSamplesMatched: false },
        firstDifference: {
          x: 31,
          y: 31,
          product: 'SCL_20m',
          field: 'sample',
          saved: 3,
          recomputed: 1,
        },
      })
      expect(await verifyMeasurement(changeClass(2), { mode: 'subset' })).toMatchObject({
        verified: false,
        checks: { numericValuesAndMaskMatched: false },
        firstDifference: { x: 63, y: 63, product: 'ndvi', field: 'mask', saved: 0, recomputed: 1 },
      })
    } finally {
      await source.close()
    }
  })
  it('recomputes BCF memberships from the full linear axis and preserves uint32 counts', async () => {
    const bytes = await readFile('tests/fixtures/scientific-containers/bcf-map.bcf')
    const source = await openMeasurement({ kind: 'bcf', source: new MemorySource(bytes) })
    try {
      const raw: unknown = JSON.parse(
        await readFile('examples/verified-measurements/eds.json', 'utf8'),
      )
      const plan = await source.plan(parseMeasurementRequest(raw))
      const result = await source.run(plan, { embedSubset: true })
      const { files } = await createMeasurementBundle(result)
      const samples = file(files, 'samples.npy')
      expect(new TextDecoder().decode(samples.subarray(10, 128))).toContain("'>u4'")
      expect(new DataView(samples.buffer, samples.byteOffset).getUint32(samples.length - 4)).toBe(
        70000,
      )
      await expect(verifyMeasurement(files, { mode: 'subset' })).resolves.toMatchObject({
        verified: true,
      })
      await expect(verifyMeasurement(files, { mode: 'original', source })).resolves.toMatchObject({
        verified: true,
      })
      const altered = repack(files, (m) => {
        const job = recordValue(m.job, 'job')
        const selected = recordValue(job.selection, 'selection')
        m.job = {
          ...job,
          selection: { ...selected, selectedIndices: [0, 2, 3], centers: [0.25, 0.5, 0.625] },
        }
      })
      await expect(verifyMeasurement(altered, { mode: 'subset' })).rejects.toThrow(
        /differs from energy windows/,
      )
      const reads = repack(files, (m) => {
        m.observed = {
          ...recordValue(m.observed, 'observed'),
          execution: { bytes: 512, reads: 1, largestRead: 512 },
        }
      })
      await expect(verifyMeasurement(reads, { mode: 'integrity' })).rejects.toThrow(
        /after the member scan/,
      )
      const wrongLayout = repack(files, (m) => {
        const job = recordValue(m.job, 'job')
        m.job = {
          ...job,
          withSubset: { ...recordValue(job.withSubset, 'access'), strategy: 'interleaved-spectra' },
        }
      })
      await expect(verifyMeasurement(wrongLayout, { mode: 'subset' })).rejects.toThrow(
        /Recorded access/,
      )
    } finally {
      await source.close()
    }
  })

  it('keeps a reference by default and never claims integrity establishes arithmetic', async () => {
    const result = await measure(false)
    const { files, summary } = await createMeasurementBundle(result)
    expect(files.has('samples.npy')).toBe(false)
    expect(summary.embeddedSampleBytes).toBe(0)
    expect(summary.products.at(-1)).toEqual({
      name: 'ratio',
      unit: '1',
      minimum: 3,
      maximum: 3,
      valid: 4,
      invalid: 0,
    })
    for (const [name, data] of files)
      if (name.endsWith('.json'))
        expect(new TextDecoder().decode(data)).not.toMatch(
          /secret-staff|signature|do-not-persist|https:|nameOrPath|file:\/\//u,
        )
    await expect(verifyMeasurement(files, { mode: 'integrity' })).resolves.toMatchObject({
      verified: true,
      checks: {
        integrity: true,
        subsetRecomputed: false,
        originalContentMatched: false,
        numericValuesAndMaskMatched: null,
        embeddedSamplesMatched: null,
      },
    })
    const options: { mode: 'subset' | 'integrity' } = { mode: 'subset' }
    const verification = verifyMeasurement(files, options)
    options.mode = 'integrity'
    await expect(verification).rejects.toThrow('No numeric subset')
    const source = await openMeasurement({
      kind: 'wdf',
      source: new MemorySource(await readFile(path)),
    })
    try {
      await expect(verifyMeasurement(files, { mode: 'original', source })).resolves.toMatchObject({
        verified: true,
        checks: {
          originalContentMatched: true,
          numericValuesAndMaskMatched: true,
          embeddedSamplesMatched: null,
        },
      })
    } finally {
      await source.close()
    }
  })

  it('writes deterministic big-endian planes and independently replayable samples', async () => {
    const result = await measure()
    const { files } = await createMeasurementBundle(result)
    expect(files).toEqual((await createMeasurementBundle(await measure())).files)
    const values = file(files, 'values.npy')
    const samples = file(files, 'samples.npy')
    expect(new TextDecoder().decode(values.subarray(10, 128))).toContain("'shape': (7, 2, 2)")
    expect(new TextDecoder().decode(samples.subarray(10, 128))).toContain("'shape': (2, 2, 4)")
    expect(new DataView(values.buffer, values.byteOffset).getFloat64(128)).toBe(34)
    expect(new DataView(samples.buffer, samples.byteOffset).getFloat32(128)).toBe(2)
    expect(Array.from(file(files, 'preview.bmp').slice(54, 57))).toEqual([128, 128, 128])
    expect(file(files, 'mask.npy').slice(128)).toEqual(new Uint8Array(28).fill(1))
    await expect(verifyMeasurement(files, { mode: 'subset' })).resolves.toMatchObject({
      verified: true,
      checks: {
        originalContentMatched: false,
        subsetRecomputed: true,
        numericValuesAndMaskMatched: true,
      },
    })
    await expect(
      verifyMeasurement(files, { mode: 'subset', signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('uses one snapshot even if the caller immediately reuses its result buffers', async () => {
    const result = await measure()
    const expected = await createMeasurementBundle(result)
    const pending = createMeasurementBundle(result)
    result.values.fill(0)
    result.mask.fill(0)
    result.samples?.fill(0)
    const { files } = await pending
    await expect(verifyMeasurement(files, { mode: 'subset' })).resolves.toMatchObject({
      verified: true,
    })
    expect(files).toEqual(expected.files)
  })

  it('honors cancellation while encoding the captured preview', async () => {
    const result = await measure()
    const controller = new AbortController()
    const reason = new Error('Stop saving this selection')
    const pending = createMeasurementBundle(result, { signal: controller.signal })
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
    await expect(createMeasurementBundle(result)).resolves.toHaveProperty('files')
  })

  it('keeps the original job and receipt when the caller edits its copy during encoding', async () => {
    const result = await measure()
    const roi = { ...result.job.request.roi }
    const job = { ...result.job, request: { ...result.job.request, roi } }
    const execution = { ...result.observed.execution }
    const pending = createMeasurementBundle({
      ...result,
      job,
      observed: { ...result.observed, execution },
    })
    roi.x++
    execution.bytes++
    const bundle = await pending
    expect(bundle.summary.roi).toEqual(result.job.request.roi)
    expect(bundle.files).toEqual((await createMeasurementBundle(result)).files)
  })

  it('reports the first numeric and validity difference in original coordinates', async () => {
    const result = await measure()
    const values = result.values.slice()
    values[27] = 4
    values[25] = 2.99
    const changed: MeasurementResult = { ...result, values }
    const { files } = await createMeasurementBundle(changed)
    await expect(verifyMeasurement(files, { mode: 'subset' })).resolves.toMatchObject({
      verified: false,
      firstDifference: { field: 'value', product: 'ratio', x: 2, y: 0, saved: 2.99, recomputed: 3 },
    })
    const mask = result.mask.slice()
    mask[24] = 0
    values[24] = Number.NaN
    const invalid = await createMeasurementBundle({ ...changed, mask })
    expect(Array.from(file(invalid.files, 'preview.bmp').slice(54, 57))).toEqual([255, 0, 255])
    const source = await openMeasurement({
      kind: 'wdf',
      source: new MemorySource(await readFile(path)),
    })
    try {
      await expect(
        verifyMeasurement(invalid.files, { mode: 'original', source }),
      ).resolves.toMatchObject({
        verified: false,
        firstDifference: { field: 'mask', product: 'ratio', x: 1, y: 0, saved: 0, recomputed: 1 },
      })
    } finally {
      await source.close()
    }
  })

  it('keeps the metadata budget in effect while resolving a path', async () => {
    const limits = { maxMetadataReads: 1 }
    const pending = openMeasurementFile('wdf', path, { limits })
    limits.maxMetadataReads = 8192
    await expect(pending).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('hashes and measures the same file even when the caller reuses the binding during open', async () => {
    const bytes = await readFile(path)
    const start = bytes.indexOf('DATA') + 16
    const end = bytes.indexOf('YLST')
    for (let i = start; i < end; i += 4) bytes.writeFloatLE(99, i)
    const input: { kind: 'wdf'; source: ImageSource } = {
      kind: 'wdf',
      source: await FileSource.open(path),
    }
    const pending = openMeasurement(input)
    input.source = new MemorySource(bytes)
    const selected = await pending
    const other = await openMeasurement(input)
    try {
      const result = await selected.run(await selected.plan(request), { embedSubset: true })
      expect(result.values[0]).toBe(34)
      const { files } = await createMeasurementBundle(result)
      const original = await openMeasurementFile('wdf', path, { limits: result.job.limits })
      try {
        await expect(
          verifyMeasurement(files, { mode: 'original', source: original }),
        ).resolves.toMatchObject({ verified: true })
        await expect(verifyMeasurement(files, { mode: 'original', source: other })).rejects.toThrow(
          'identity mismatch',
        )
      } finally {
        await original.close()
      }
    } finally {
      await selected.close()
      await other.close()
    }
  })

  it('rejects altered inputs, incomplete files and byte damage before numerical replay', async () => {
    const { files } = await createMeasurementBundle(await measure())
    const changed = Uint8Array.from(await readFile(path))
    changed[changed.length - 1] = 99
    const source = await openMeasurement({ kind: 'wdf', source: new MemorySource(changed) })
    try {
      await expect(verifyMeasurement(files, { mode: 'original', source })).rejects.toThrow(
        'identity mismatch',
      )
      for (const name of files.keys()) {
        const incomplete = new Map(files)
        incomplete.delete(name)
        await expect(verifyMeasurement(incomplete, { mode: 'original', source })).rejects.toThrow(
          /Incomplete|differ/,
        )
      }
      for (const name of ['values.npy', 'preview.bmp', 'samples.npy', 'project.json']) {
        const broken = new Map(files)
        const data = Uint8Array.from(file(files, name))
        data[data.length - 1] = (data.at(-1) ?? 0) ^ 1
        broken.set(name, data)
        await expect(verifyMeasurement(broken, { mode: 'original', source })).rejects.toThrow(
          'digest mismatch',
        )
      }
    } finally {
      await source.close()
    }
  })

  it('reports untrusted field names and project references without echoing their contents', async () => {
    const result = await measure()
    const { files } = await createMeasurementBundle(result)
    const marker = '/private-acquisition?token=do-not-log'
    const badJob = repack(files, (m) => {
      m.job = { ...result.job, [marker]: 0 }
    })
    const badProducer = repack(files, (m, saved) => {
      const createdWith = { ...result.project.createdWith, buildFingerprint: marker }
      m.implementation = { ...recordValue(m.implementation, 'implementation'), ...createdWith }
      saved.set('project.json', json({ ...result.project, createdWith }))
    })
    const badGrid = repack(files, (m) => {
      const [x, y] = result.job.spatialAxes
      m.job = { ...result.job, spatialAxes: [{ ...x, [marker]: 0 }, y] }
    })
    const badCost = repack(files, (m) => {
      m.observed = { ...result.observed, [marker]: 0 }
    })
    const badProject = repack(files, (_, map) => {
      const project = decode(file(map, 'project.json'))
      const bindings = arrayValue(project.bindings, 'bindings')
      const changed = bindings.map((item) => {
        const binding = recordValue(item, 'binding')
        return binding.input === 'selection'
          ? { ...binding, value: { kind: 'roi', roiId: marker } }
          : binding
      })
      map.set('project.json', json({ ...project, bindings: changed }))
    })
    for (const changed of [badJob, badCost, badGrid, badProject, badProducer]) {
      await expect(verifyMeasurement(changed, { mode: 'integrity' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.not.stringContaining(marker),
      })
    }
  })

  it('rejects impossible WDF read and allocation receipts even with fresh digests', async () => {
    const result = await measure()
    const { files } = await createMeasurementBundle(result)
    const { observed, job } = result
    const access = job.withSubset
    if (!access) throw new Error('Expected an embedded access plan')
    const bytes = 2 * access.maxReadBytes
    for (const patch of [
      { identityBefore: { ...observed.identityBefore, reads: 2 } },
      { execution: { bytes: 0, reads: 0, largestRead: 0 } },
      { execution: { bytes, reads: 1, largestRead: bytes } },
      { execution: { bytes: 63, reads: 3, largestRead: 21 } },
      { kernel: { ...observed.kernel, peakManagedBytes: access.maxKernelBytes + 1 } },
    ]) {
      const changed = repack(files, (manifest) => {
        manifest.observed = { ...observed, ...patch }
      })
      await expect(verifyMeasurement(changed, { mode: 'subset' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
  })

  it('cross-checks the version, rectangle, channel membership, recipe and array shapes after hashing', async () => {
    const { files } = await createMeasurementBundle(await measure())
    const incompatible = repack(files, (m) => {
      m.schemaVersion = 2
    })
    await expect(verifyMeasurement(incompatible, { mode: 'integrity' })).rejects.toThrow('version')
    const edits = [
      (job: Record<string, unknown>) => ({
        ...job,
        limits: { ...recordValue(job.limits, 'limits'), maxSubsetBytes: 123 },
      }),
      (job: Record<string, unknown>) => ({
        ...job,
        access: { ...recordValue(job.access, 'access'), strategy: 'packed-spectra' },
      }),
      (job: Record<string, unknown>) => ({
        ...job,
        request: { ...request, roi: { ...request.roi, x: 0 } },
      }),
      (job: Record<string, unknown>) => ({
        ...job,
        request: { ...request, peakA: { from: 525, to: 525 } },
      }),
      (job: Record<string, unknown>) => ({
        ...job,
        selection: { ...recordValue(job.selection, 'selection'), selectedIndices: [0, 1, 1, 3] },
      }),
      (job: Record<string, unknown>) => ({
        ...job,
        output: { ...recordValue(job.output, 'output'), absoluteTolerance: 1 },
      }),
    ]
    for (const edit of edits) {
      const broken = repack(files, (m) => {
        m.job = edit({ ...recordValue(m.job, 'job') })
      })
      await expect(verifyMeasurement(broken, { mode: 'subset' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    const wrongShape = repack(files, (_, map) => {
      const data = Uint8Array.from(file(map, 'samples.npy'))
      data[10] = 88
      map.set('samples.npy', data)
    })
    await expect(verifyMeasurement(wrongShape, { mode: 'integrity' })).rejects.toThrow('NPY')
    for (const [name, diagnostic] of [
      ['project.json', /project version/u],
      ['summary.json', /summary version/u],
      ['complete.json', /receipt version/u],
    ] as const) {
      const edited = json({ ...decode(file(files, name)), schemaVersion: 99 })
      const wrongVersion =
        name === 'complete.json'
          ? new Map(files).set(name, edited)
          : repack(files, (_, map) => map.set(name, edited))
      await expect(verifyMeasurement(wrongVersion, { mode: 'integrity' })).rejects.toThrow(
        diagnostic,
      )
    }
    const incorrectReadLedger = repack(files, (m) => {
      const observed = recordValue(m.observed, 'observed')
      m.observed = { ...observed, identityAfter: { reads: 1, bytes: 1, largestRead: 1 } }
    })
    await expect(verifyMeasurement(incorrectReadLedger, { mode: 'integrity' })).rejects.toThrow(
      'source size',
    )
  })
})

describe('exclusive measurement directories', () => {
  it('commits once, never overwrites an existing directory and rejects symlinks', async () => {
    const { files } = await createMeasurementBundle(await measure())
    const root = await mkdtemp(join(tmpdir(), 'pji-write-'))
    const destination = join(root, 'measurement')
    try {
      await writeMeasurementDirectory(destination, files)
      const saved = await readMeasurementDirectory(destination)
      expect(saved).toEqual(files)
      await expect(writeMeasurementDirectory(destination, files)).rejects.toThrow('already exists')
      await expect(verifyMeasurement(saved, { mode: 'subset' })).resolves.toMatchObject({
        verified: true,
      })
      await unlink(join(destination, 'mask.npy'))
      await symlink(join(destination, 'samples.npy'), join(destination, 'mask.npy'))
      await expect(readMeasurementDirectory(destination)).rejects.toThrow('entry')
      await unlink(join(destination, 'mask.npy'))
      await expect(readMeasurementDirectory(destination)).rejects.toThrow('Missing mask')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('cleans only its own files after interruption, replacement or failed readback', async () => {
    const { files } = await createMeasurementBundle(await measure())
    const root = await mkdtemp(join(tmpdir(), 'pji-interrupt-'))
    const destination = join(root, 'measurement')
    try {
      const controller = new AbortController()
      await expect(
        writeMeasurementDirectory(destination, files, {
          signal: controller.signal,
          async onFile(name) {
            if (name === 'mask.npy') {
              await expect(readMeasurementDirectory(destination)).rejects.toThrow(
                'Missing complete',
              )
              controller.abort()
            }
          },
        }),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(await readdir(root)).toEqual([])
      await expect(
        writeMeasurementDirectory(destination, files, {
          async onFile(name) {
            if (name === 'measurement.json')
              await writeFile(join(destination, 'values.npy'), 'changed')
          },
        }),
      ).rejects.toThrow('readback')
      expect(await readdir(root)).toEqual([])
      await expect(
        writeMeasurementDirectory(destination, files, {
          async onFile(name) {
            if (name === 'values.npy') {
              await rename(join(destination, name), join(root, 'original'))
              await writeFile(join(destination, name), 'someone else')
              throw new Error('interrupted')
            }
          },
        }),
      ).rejects.toThrow('interrupted')
      expect(await readdir(destination)).toEqual(['values.npy'])
      expect(await readFile(join(destination, 'values.npy'), 'utf8')).toBe('someone else')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
