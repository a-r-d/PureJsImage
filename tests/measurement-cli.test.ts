import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../src/analysis/canonical-json.ts'
import { recordValue } from '../src/scientific/dataset.ts'
import { sparseBcf, uncalibratedBcf } from './helpers/bcf.ts'

const input = ['--reader', 'wdf', '--input', 'tests/fixtures/scientific-containers/raman.wdf']
const request = ['--request', 'examples/verified-measurements/raman.json']
function run(...args: string[]) {
  const processResult = spawnSync(process.execPath, ['src/analysis/measurements/cli.ts', ...args], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, FORCE_COLOR: undefined },
  })
  if (processResult.error) throw processResult.error
  const { status, stdout, stderr } = processResult
  return { status, stdout, stderr }
}
function success(...args: string[]) {
  const result = run(...args)
  expect(result.stderr).toEqual('')
  expect(result.status).toBe(0)
  return recordValue(JSON.parse(result.stdout), 'CLI output')
}
function failure(...args: string[]) {
  const { status, stdout, stderr } = run(...args)
  expect(status).toBe(1)
  expect(stdout).toEqual('')
  const result = recordValue(JSON.parse(stderr), 'CLI diagnostic')
  expect(result.schemaVersion).toBe(1)
  return recordValue(result.error, 'CLI error')
}

describe('measurement command line', () => {
  it('explains every command without opening a source or silently picking a reader', () => {
    const usage = success('--help')
    expect(usage).toMatchObject({
      schemaVersion: 1,
      defaults: { maxIdentityBytes: 512 * 1024 * 1024 },
      exitCodes: { success: 0, errorOrMismatch: 1, cancelled: 130 },
    })
    for (const action of ['inspect', 'plan', 'run', 'verify']) {
      const page = success(action, '--help')
      expect(page.schemaVersion).toBe(1)
      expect(page.commands).toContainEqual(expect.stringMatching(`^${action} `))
      expect(page.examples).toContainEqual(expect.stringMatching(`^purejsimage ${action} `))
      if (action === 'plan')
        expect(page.examples).toContainEqual(
          expect.stringMatching(/> job\.json 2> diagnostic\.json$/u),
        )
      expect(usage.commands).toContainEqual(expect.stringMatching(`^${action} `))
    }
    expect(success('-h')).toEqual(usage)
    expect(failure('run', '--help', '--embed-subset')).toMatchObject({ code: 'INVALID_INPUT' })
    expect(failure('inspect', '--input', 'raman.wdf')).toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringMatching(/--reader/),
    })
  }, 30_000)

  it('inspects a partial SAFE directory and refuses to plan without a tile grid', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'private-scene-'))
    try {
      const path = join(dir, 'MTD_MSIL2A.xml')
      await writeFile(path, await readFile('tests/fixtures/optical/MTD_MSIL2A.xml'))
      const args = ['--reader', 'sentinel2', '--input', path]
      const inspection = success('inspect', ...args)
      expect(inspection).toMatchObject({
        datasets: [],
        missingCompanions: ['tile'],
        operations: [{ operation: 'ndvi', available: false }],
      })
      expect(JSON.stringify(inspection)).not.toContain(dir)
      expect(
        failure('plan', ...args, '--request', 'examples/verified-measurements/ndvi.json'),
      ).toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
        message: 'Missing Sentinel-2 tile metadata MTD_TL.xml.',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reopens the ENVI header and the single binary sibling in fresh processes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'private ENVI '))
    try {
      const base = join(dir, 'private cube')
      const args = ['--reader', 'envi', '--input', `${base}.hdr`]
      await writeFile(
        `${base}.hdr`,
        `ENVI
samples = 1
lines = 1
bands = 4
file type = ENVI Standard
data type = 12
byte order = 1
interleave = bil
wavelength = {400,410,470,490}
wavelength units = nm
`,
      )
      const data = Uint8Array.of(0, 2, 0, 8, 0, 7, 0, 9)
      const recipe = join(dir, 'request.json')
      const job = join(dir, 'plan.json')
      const output = join(dir, 'results')
      await writeFile(
        recipe,
        JSON.stringify({
          schemaVersion: 1,
          operation: 'peak-ratio',
          datasetId: 'raster',
          spectralAxis: 'channel',
          unit: 'nm',
          roi: { x: 0, y: 0, width: 1, height: 1 },
          peakA: { from: 410, to: 410 },
          backgroundA: { from: 400, to: 400 },
          peakB: { from: 490, to: 490 },
          backgroundB: { from: 470, to: 470 },
        }),
      )
      await writeFile(`${base}.bin.bin`, data)
      expect(failure('inspect', ...args).message).toMatch(/companion/u)
      await writeFile(`${base}.bin`, data)
      expect(success('inspect', ...args)).toMatchObject({
        operations: [{ available: true, datasetId: 'raster' }],
      })
      const plan = success('plan', ...args, '--request', recipe)
      expect(JSON.stringify(plan)).not.toContain('private')
      await writeFile(job, JSON.stringify(plan))
      success('run', ...args, '--plan', job, '--output', output, '--embed-subset')
      const saved = ['verify', '--bundle', output, '--mode']
      expect(success(...saved, 'subset')).toMatchObject({ verified: true })
      expect(success(...saved, 'original', ...args)).toMatchObject({ verified: true })
      await writeFile(base, data)
      const ambiguous = failure('inspect', ...args)
      expect(ambiguous.message).toMatch(/unique ENVI/u)
      expect(JSON.stringify(ambiguous)).not.toContain('private')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('explains sparse maps and missing calibration without rejecting the BCF document', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'measurement-cli-'))
    try {
      const data = await readFile('tests/fixtures/scientific-containers/bcf-map.bcf')
      const path = join(directory, 'local.bcf')
      const args = ['--reader', 'bcf', '--input', path]
      const recipe = ['--request', 'examples/verified-measurements/eds.json']
      await writeFile(path, sparseBcf(data))
      const reason = 'BCF maps require complete rows'
      expect(success('inspect', ...args)).toMatchObject({
        datasets: [
          { id: 'image/0', rawReads: ['plane'] },
          { id: 'SpectrumData0', rawReads: ['series'] },
        ],
        skipped: [{ datasetId: 'map/0', reason }],
        operations: [{ operation: 'peak-ratio', available: false, reason }],
      })
      expect(failure('plan', ...args, ...recipe)).toEqual({
        code: 'UNSUPPORTED_OPERATION',
        message: reason,
      })
      await writeFile(path, uncalibratedBcf(data))
      expect(success('inspect', ...args)).toMatchObject({
        skipped: [],
        operations: [{ available: false, reason: expect.stringMatching(/no keV calibration/) }],
      })
      expect(failure('plan', ...args, ...recipe)).toEqual({
        code: 'UNSUPPORTED_OPERATION',
        message: expect.stringMatching(/raw channel indices/),
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 30000)

  it('names the affected field without printing a private property or supplied unit', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'measurement-errors-'))
    const key = 'https://private.invalid/acquisition?signature=do-not-log'
    try {
      const file = join(directory, 'request.json')
      const recipe = recordValue(
        JSON.parse(await readFile('examples/verified-measurements/raman.json', 'utf8')),
        'recipe',
      )
      await writeFile(file, JSON.stringify({ ...recipe, peakA: { [key]: 0 } }))
      expect(failure('plan', ...input, '--request', file)).toEqual({
        code: 'INVALID_INPUT',
        message: 'Unknown property in peakA',
      })
      await writeFile(file, JSON.stringify({ [key]: 1 }))
      expect(failure('inspect', ...input, '--limits', file)).toEqual({
        code: 'INVALID_INPUT',
        message: 'Unknown property in measurement limits',
      })
      await writeFile(file, JSON.stringify({ ...recipe, unit: key }))
      expect(failure('plan', ...input, '--request', file)).toEqual({
        code: 'INVALID_INPUT',
        message: 'Axis shift uses cm⁻¹. Specify windows in that unit.',
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('limits metadata and sends deterministic machine-readable diagnostics to stderr', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'measurement-cli-'))
    try {
      const file = join(directory, 'private.json')
      const budget = join(directory, 'limits.json')
      await writeFile(file, JSON.stringify({ schemaVersion: 2 }))
      await writeFile(budget, JSON.stringify({ maxMetadataBytes: 8 }))
      const first = failure('plan', ...input, '--request', file)
      expect(first).toEqual({
        code: 'INVALID_INPUT',
        message: 'Unsupported measurement request version',
      })
      expect(failure('plan', ...input, '--request', file)).toEqual(first)
      await writeFile(file, '{not-json')
      expect(failure('plan', ...input, '--request', file)).toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Expected valid UTF-8 measurement JSON',
      })
      expect(failure('inspect', ...input, '--limits', budget)).toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
      expect(failure('inspect', ...input, '--input', 'private')).toMatchObject({
        message: 'Unexpected or duplicate --input',
      })
      expect(
        JSON.stringify(
          failure('inspect', '--reader', 'wdf', '--input', join(directory, 'private-location')),
        ),
      ).not.toContain('private-location')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 30000)

  it('reports an unavailable replay before opening the original source', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'measurement replay '))
    try {
      await cp('tests/fixtures/measurement-v1/raman-embedded', directory, { recursive: true })
      const manifest = join(directory, 'measurement.json')
      const data = recordValue(JSON.parse(await readFile(manifest, 'utf8')), 'manifest')
      const implementation = recordValue(data.implementation, 'implementation')
      const edited = canonicalJson({
        ...data,
        implementation: { ...implementation, implementationVersion: '2.0.0' },
      })
      await writeFile(manifest, edited)
      const sha256 = createHash('sha256').update(edited).digest('hex')
      await writeFile(
        join(directory, 'complete.json'),
        canonicalJson({ schemaVersion: 1, manifest: { bytes: Buffer.byteLength(edited), sha256 } }),
      )
      const args = ['verify', '--bundle', directory, '--mode']
      expect(success(...args, 'integrity')).toMatchObject({
        verified: true,
        replay: { original: 'incompatible', subset: 'incompatible' },
      })
      expect(failure(...args, 'original', '--reader', 'wdf', '--input', 'missing.wdf')).toEqual({
        code: 'UNSUPPORTED_OPERATION',
        message: 'Unsupported measurement implementation version for replay',
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('executes the saved plan unchanged in fresh processes with nondefault limits', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'measurement-cli-'))
    try {
      const budget = join(directory, 'limits.json')
      const job = join(directory, 'job.json')
      const destination = join(directory, 'quantitative')
      await writeFile(budget, JSON.stringify({ maxWorkingBytes: 8192, maxExecutionReads: 2 }))
      const inspection = success('inspect', ...input)
      expect(inspection).toMatchObject({
        schemaVersion: 1,
        observedMetadata: { reads: 17, bytes: 844 },
      })
      expect(inspection).toEqual(success('inspect', ...input))
      const plan = success('plan', ...input, ...request, '--limits', budget)
      expect(plan).toMatchObject({
        output: { shape: [7, 2, 2] },
        limits: { maxWorkingBytes: 8192 },
      })
      await writeFile(job, JSON.stringify(plan))
      const result = success('run', ...input, '--plan', job, '--output', destination)
      expect(result).toMatchObject({
        embeddedSampleBytes: 0,
        observed: { execution: { reads: 2, bytes: 64 } },
        costs: {
          logical: { identity: { bytes: 1840 }, total: { reads: 38, bytes: 3592 } },
          output: { valuesBytes: 224, maskBytes: 28, arrayBytes: 252 },
          transport: { requests: null, bytes: null },
        },
      })
      expect(await readdir(destination)).not.toContain('samples.npy')
      const args = ['--bundle', destination, '--mode']
      expect(success('verify', ...args, 'integrity')).toMatchObject({
        verified: true,
        checks: { numericValuesAndMaskMatched: null },
      })
      expect(failure('verify', ...args, 'subset')).toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
      expect(success('verify', ...args, 'original', ...input)).toMatchObject({
        verified: true,
        summary: { hashes: result.hashes },
      })
      const receipt = join(destination, 'complete.json')
      const before = await readFile(receipt)
      expect(failure('run', ...input, '--plan', job, '--output', destination)).toMatchObject({
        message: 'Measurement destination already exists',
      })
      expect(await readFile(receipt)).toEqual(before)
      // A saved plan cannot be silently enlarged by passing a fresh limits file.
      await writeFile(budget, JSON.stringify({ maxWorkingBytes: 16384 }))
      for (const action of [
        ['run', '--plan', job, '--output', destination],
        ['verify', '--mode', 'original', '--bundle', destination],
      ])
        expect(
          failure(...action, '--reader', 'wdf', '--input', 'absent', '--limits', budget),
        ).toMatchObject({
          code: 'INVALID_INPUT',
          message: 'Limits differ from the saved job. Plan again to change the budgets.',
        })
      const incomplete = { ...plan, limits: { maxWorkingBytes: 8192, maxExecutionReads: 2 } }
      await writeFile(job, JSON.stringify(incomplete))
      for (const override of [[], ['--limits', budget]]) {
        const invalid = failure(
          'run',
          '--reader',
          'wdf',
          '--input',
          'absent',
          '--plan',
          job,
          '--output',
          destination,
          ...override,
        )
        expect(invalid).toEqual({
          code: 'INVALID_INPUT',
          message: 'Measurement limits differ from the profile',
        })
      }
      await writeFile(receipt, '{"schemaVersion":2}')
      expect(failure('verify', ...args, 'integrity')).toEqual({
        code: 'INVALID_INPUT',
        message: 'Unsupported measurement receipt version',
      })
      await writeFile(receipt, before.toString().replace(/[a-f0-9]{64}/u, '0'.repeat(64)))
      const failed = failure('verify', ...args, 'original', '--reader', 'wdf', '--input', 'absent')
      expect(failed.message).toMatch(/manifest digest/)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 30000)
})
