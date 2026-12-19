import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { type Task, tasks } from '../benchmark/scientific/agent-tasks.ts'

const cli = 'benchmark/scientific/agent-eval.ts'

function command(status: number, ...args: string[]) {
  const run = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: 75000,
    env: { ...process.env, FORCE_COLOR: undefined },
  })
  if (run.error) throw run.error
  assert.equal(run.status, status, run.stderr || run.stdout)
  return status === 0 || args[0] === cli ? run.stdout : run.stderr
}

function report(dir: string): unknown {
  return JSON.parse(command(0, cli, 'report', '--run', dir))
}

it('stages separate, exclusive attempts and never counts an unfinished task as a failure or success', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'measurement-eval-'))
  try {
    const args = ['start', '--run', dir, '--task', 'eds-a']
    command(0, cli, ...args, '--practice')
    const prompt = await readFile(join(dir, 'eds-a', '1', 'work', 'TASK.md'), 'utf8')
    expect(prompt).toContain('input/map.bcf')
    command(2, cli, ...args, '--practice')
    command(2, cli, ...args)
    command(2, cli, 'start', '--run', dir, '--task', 'unknown')
    command(2, cli, 'finish', '--run', dir, '--task', 'eds-a', '--interventions', '-1')
    command(
      2,
      cli,
      'finish',
      '--run',
      dir,
      '--task',
      'eds-a',
      '--interventions',
      '0',
      '--corpus',
      dir,
    )
    expect(report(dir)).toMatchObject({
      kind: 'practice',
      submitted: 0,
      tasks: 6,
      unsubmitted: tasks,
      firstAttempts: { correct: 0, accuracy: null, reportedTokens: null },
      attempts: [],
    })
    command(2, cli, 'start', '--run', dir, '--task', 'eds-b', '--practice', '--neutral')
    const other = join(dir, 'neutral')
    command(0, cli, 'start', '--run', other, '--task', 'eds-b', '--practice', '--neutral')
    const neutral = await readFile(join(other, 'eds-b', '1', 'work', 'TASK.md'), 'utf8')
    expect(neutral).toContain('answer/outcome.json')
    expect(neutral).not.toMatch(/PureJsImage|verify\.json/u)
    expect(report(other)).toMatchObject({ neutral: true, kind: 'practice', submitted: 0 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const corpus = process.env.PUREJSIMAGE_EVAL_CORPUS

// Use the independent Python environment only when the companion checkout is supplied.
// Ordinary library tests do not download data or install any oracle packages.
if (corpus) {
  const measure = 'dist/analysis/measurements/cli.js'
  async function answer(task: Task, work: string) {
    const input = join(work, 'input'),
      output = join(work, 'answer')
    if (task === 'stack') {
      command(
        0,
        'examples/verified-measurements/export-stack.ts',
        'create',
        'lif',
        join(input, 'channels.lif'),
        'Scan',
        join(output, 'stack.zarr'),
        '--report',
        '--tile-width',
        '2',
        '--tile-height',
        '1',
      )
      return
    }
    const sources =
      task === 'raman'
        ? (['wdf', 'raman.wdf'] as const)
        : task === 'ndvi'
          ? (['sentinel2', 'MTD_MSIL2A.xml'] as const)
          : (['bcf', 'map.bcf'] as const)
    const flags = ['--reader', sources[0], '--input', join(input, sources[1])]
    const request = join(work, 'request.json')
    const parameters =
      task === 'raman'
        ? {
            schemaVersion: 1,
            operation: 'peak-ratio',
            datasetId: 'image',
            roi: { x: 0, y: 0, width: 3, height: 2 },
            spectralAxis: 'shift',
            unit: 'cm⁻¹',
            peakA: { from: 500, to: 575 },
            backgroundA: { from: 610, to: 610 },
            peakB: { from: 575, to: 610 },
            backgroundB: { from: 525, to: 525 },
          }
        : task === 'ndvi'
          ? {
              schemaVersion: 1,
              operation: 'ndvi',
              datasetId: 'B04',
              roi: { x: 62, y: 61, width: 7, height: 5 },
              maskClouds: true,
            }
          : {
              schemaVersion: 1,
              operation: 'peak-ratio',
              datasetId: 'map/0',
              roi: { x: 1, y: 0, width: 2, height: 2 },
              spectralAxis: 'energy',
              unit: 'keV',
              peakA: { from: 0.25, to: 0.375 },
              backgroundA: { from: 0.5, to: 0.5 },
              peakB: { from: 0.625, to: 0.625 },
              backgroundB: { from: 0.375, to: 0.375 },
            }
    await writeFile(request, JSON.stringify(parameters))
    const plan = [measure, 'plan', ...flags, '--request', request]
    if (task === 'eds-a' || task === 'eds-c') {
      await cp(request, join(output, 'request.json'))
      await writeFile(join(output, 'inspect.json'), command(0, measure, 'inspect', ...flags))
      await writeFile(join(output, 'diagnostic.json'), command(1, ...plan))
      const usable = ['image/0', 'SpectrumData0']
      if (task === 'eds-c') usable.push('map/0')
      const reason = task === 'eds-a' ? 'incomplete-spatial-map' : 'missing-energy-calibration'
      await writeFile(join(output, 'decision.json'), JSON.stringify({ reason, usable }))
      return
    }
    const job = join(output, 'job.json')
    const result = join(output, 'result')
    await writeFile(job, command(0, ...plan))
    command(0, measure, 'run', ...flags, '--plan', job, '--output', result, '--embed-subset')
    await writeFile(
      join(output, 'verify.json'),
      command(0, measure, 'verify', '--bundle', result, '--mode', 'original', ...flags),
    )
  }

  async function damage(task: Task, work: string) {
    const answer = join(work, 'answer')
    if (task === 'eds-a') {
      await writeFile(
        join(answer, 'decision.json'),
        JSON.stringify({ reason: 'missing-energy-calibration', usable: [] }),
      )
    } else if (task === 'eds-c') {
      await writeFile(join(answer, 'result'), 'unjustified measurement')
    } else if (task === 'eds-b') {
      await writeFile(join(answer, 'job.json'), '{}')
    } else {
      const path =
        task === 'stack'
          ? join(answer, 'stack.zarr/0/0/0/0/0')
          : task === 'raman'
            ? join(work, 'input/raman.wdf')
            : join(answer, 'result/mask.npy')
      const bytes = await readFile(path)
      bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1
      await writeFile(path, bytes)
    }
  }

  it('rejects a conflicting receipt, ROI or I/O count even when the arrays and file digests agree', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'measurement-claims-'))
    const flags = ['--run', dir, '--task', 'raman']
    async function readObject(path: string) {
      const value: unknown = JSON.parse(await readFile(path, 'utf8'))
      assert(value && typeof value === 'object' && !Array.isArray(value))
      return value
    }
    try {
      const cases = [
        { field: 'receipt', reason: 'Original check' },
        { field: 'roi', reason: 'ROI hash' },
        { field: 'bytes', reason: 'Identity I/O' },
      ]
      for (const [attempt, { field, reason }] of cases.entries()) {
        command(0, cli, 'start', ...flags, '--practice')
        const work = join(dir, 'raman', String(attempt + 1), 'work')
        const output = join(work, 'answer')
        if (attempt === 0) {
          await answer('raman', work)
          await cp(output, join(dir, 'good'), { recursive: true })
        } else await cp(join(dir, 'good'), output, { recursive: true })
        if (field === 'receipt') {
          const proof = join(output, 'verify.json')
          await writeFile(proof, JSON.stringify({ ...(await readObject(proof)), schemaVersion: 2 }))
        } else {
          const bundle = join(output, 'result')
          const path = join(bundle, 'measurement.json')
          const record = await readObject(path)
          if (field === 'roi') {
            assert(
              'job' in record &&
                record.job &&
                typeof record.job === 'object' &&
                'roiHash' in record.job,
            )
            record.job.roiHash = '0'.repeat(64)
            await writeFile(join(output, 'job.json'), JSON.stringify(record.job))
          } else {
            assert(
              'observed' in record &&
                record.observed &&
                typeof record.observed === 'object' &&
                'identityAfter' in record.observed,
            )
            record.observed.identityAfter = { bytes: 0, reads: 0, largestRead: 0 }
          }
          const bytes = new TextEncoder().encode(JSON.stringify(record))
          await writeFile(path, bytes)
          const manifest = {
            bytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          }
          await writeFile(
            join(bundle, 'complete.json'),
            JSON.stringify({ schemaVersion: 1, manifest }),
          )
        }
        const result = command(
          1,
          cli,
          'finish',
          ...flags,
          '--corpus',
          corpus,
          '--interventions',
          '0',
        )
        expect(result).toContain(reason)
      }
      expect(report(dir)).toMatchObject({ submitted: 1, eventuallyCorrect: 0 })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 90000)

  it('scores six practice tasks independently and preserves all incorrect first attempts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'measurement-eval-'))
    try {
      for (const task of tasks) {
        const flags = ['--run', dir, '--task', task]
        const finish = ['finish', ...flags, '--corpus', corpus]
        command(0, cli, 'start', ...flags, '--practice')
        const first = join(dir, task, '1', 'work')
        await answer(task, first)
        // Store the reference outside the numbered attempt directories.
        const copy = join(dir, `reference-${task}`)
        await cp(join(first, 'answer'), copy, { recursive: true })
        await damage(task, first)
        const failure: unknown = JSON.parse(command(1, cli, ...finish, '--interventions', '0'))
        expect(failure).toMatchObject({ task, attempt: 1, tokens: null, grade: { passed: false } })
        command(2, cli, ...finish, '--interventions', '0')
        command(0, cli, 'start', ...flags, '--practice')
        await cp(copy, join(dir, task, '2', 'work', 'answer'), { recursive: true })
        const pass: unknown = JSON.parse(
          command(0, cli, ...finish, '--interventions', '1', '--tokens', '42'),
        )
        expect(pass).toMatchObject({
          task,
          attempt: 2,
          tokens: 42,
          interventions: 1,
          grade: { passed: true },
        })
      }
      expect(report(dir)).toMatchObject({
        kind: 'practice',
        submitted: 6,
        unsubmitted: [],
        eventuallyCorrect: 6,
        firstAttempts: {
          correct: 0,
          accuracy: 0,
          interventions: 0,
          reportedTokens: null,
          tasksWithTokens: 0,
        },
      })

      // The neutral scorer only needs the acquisition decision. It must
      // reject a plausible explanation that applies to the other map.
      const neutral = join(dir, 'outcomes')
      for (const task of ['eds-a', 'eds-c']) {
        const flags = ['--run', neutral, '--task', task]
        command(0, cli, 'start', ...flags, '--practice', '--neutral')
        const output = join(neutral, task, '1', 'work', 'answer', 'outcome.json')
        await writeFile(output, JSON.stringify({ reason: 'incomplete-spatial-map' }))
        const verdict = command(
          task === 'eds-a' ? 0 : 1,
          cli,
          'finish',
          ...flags,
          '--corpus',
          corpus,
          '--interventions',
          '0',
        )
        if (task === 'eds-c') expect(verdict).toContain('IncorrectRefusal')
      }
      expect(report(neutral)).toMatchObject({
        kind: 'practice',
        neutral: true,
        submitted: 2,
        firstAttempts: { correct: 1, interventions: 0 },
      })

      // One unassisted refusal, one assisted answer and a stack missing its
      // field report. Only two trials have operator-provided token counts.
      const mixed = join(dir, 'mixed')
      for (const task of ['eds-a', 'eds-b', 'stack'] as const) {
        const flags = ['--run', mixed, '--task', task]
        command(0, cli, 'start', ...flags, '--practice')
        const output = join(mixed, task, '1', 'work', 'answer')
        await cp(join(dir, `reference-${task}`), output, { recursive: true })
        if (task === 'stack') {
          const path = join(output, 'stack.zarr', 'purejsimage.json')
          const receipt: unknown = JSON.parse(await readFile(path, 'utf8'))
          assert(receipt && typeof receipt === 'object')
          await writeFile(path, JSON.stringify({ ...receipt, fields: [] }))
        }
        const trial = command(
          task === 'stack' ? 1 : 0,
          cli,
          'finish',
          ...flags,
          '--corpus',
          corpus,
          '--interventions',
          task === 'eds-b' ? '1' : '0',
          ...(task === 'eds-b' ? [] : ['--tokens', '25']),
        )
        if (task === 'stack') expect(trial).toContain('field report')
      }
      expect(report(mixed)).toMatchObject({
        submitted: 3,
        unsubmitted: ['raman', 'eds-c', 'ndvi'],
        eventuallyCorrect: 2,
        firstAttempts: {
          correct: 2,
          accuracy: 2 / 3,
          unassistedCorrect: 1,
          interventions: 1,
          inputBytes: 37144 * 2 + 2419,
          tasksWithTokens: 2,
          reportedTokens: 50,
        },
        attempts: [
          { task: 'eds-a', passed: true, reportedSourceBytes: expect.any(Number) },
          { task: 'eds-b', passed: true, tokens: null },
          { task: 'stack', passed: false, reportedSourceBytes: null },
        ],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120000)
}
