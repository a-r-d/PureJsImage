import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { recordValue } from '../src/scientific/dataset.ts'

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
      await writeFile(receipt, '{}')
      const failed = failure('verify', ...args, 'original', '--reader', 'wdf', '--input', 'absent')
      expect(failed.message).toMatch(/manifest digest/)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 30000)
})
