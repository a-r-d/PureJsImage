import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { relative, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { startVitest } from 'vitest/node'
import history from './test-durations.json' with { type: 'json' }
import { balanceFiles, durationKey, shardWorkers, slowShardCount } from './test-schedule.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    slow: { type: 'boolean' },
    baseline: { type: 'string' },
    output: { type: 'string' },
    refresh: { type: 'boolean' },
    workers: { type: 'string' },
    pool: { type: 'string' },
  },
})
const tier = values.slow ? 'slow' : 'fast'
const workers = values.workers ? Number(values.workers) : Math.max(1, availableParallelism() - 1)
if (!Number.isInteger(workers) || workers < 1) throw new Error('Expected a positive worker count')
if (values.pool && values.pool !== 'forks' && values.pool !== 'threads')
  throw new Error('Use forks or threads')
if (values.refresh && positionals.length) throw new Error('Refresh requires a complete tier')

const baseline: unknown = values.baseline
  ? JSON.parse(readFileSync(values.baseline, 'utf8'))
  : undefined
const start = performance.now()
const ctx = await startVitest('test', positionals, {
  project: [tier],
  watch: false,
  run: true,
  maxWorkers: workers,
  ...(values.pool ? { pool: values.pool } : {}),
  reporters: ['default'],
  logHeapUsage: true,
})
try {
  const wallMs = Math.round(performance.now() - start)
  const files = ctx.state
    .getTestModules()
    .map((module) => {
      const { duration, collectDuration, prepareDuration, heap } = module.diagnostic()
      return {
        path: relative(process.cwd(), module.moduleId).split(sep).join('/'),
        ms: Math.round(duration),
        importMs: Math.round(collectDuration),
        prepareMs: Math.round(prepareDuration),
        heap,
        tests: Array.from(module.children.allTests(), (test) => ({
          name: test.fullName,
          state: test.result().state,
          ms: Math.round(test.diagnostic()?.duration ?? 0),
        })),
      }
    })
    .sort((a, b) => b.ms - a.ms)
  const cases = files.flatMap((file) => file.tests.map((test) => ({ ...test, path: file.path })))
  const durations = new Map(files.map((file) => [file.path, file.ms]))
  const shards =
    tier === 'slow' && files.length >= slowShardCount
      ? balanceFiles(
          [...durations.keys()],
          slowShardCount,
          shardWorkers,
          (path) => durations.get(path) ?? 0,
        )
      : []
  const report = {
    tier,
    node: process.version,
    cpu: cpus()[0]?.model,
    cpus: availableParallelism(),
    totalMemory: totalmem(),
    memoryLimit: process.constrainedMemory(),
    ci: process.env.CI ?? null,
    pool: ctx.config.pool,
    workers,
    wallMs,
    tests: cases.length,
    passed: cases.filter((test) => test.state === 'passed').length,
    testMs: files.reduce((total, file) => total + file.ms, 0),
    importMs: files.reduce((total, file) => total + file.importMs, 0),
    transformMs: Math.round(ctx.state.transformTime),
    runnerUsage: process.resourceUsage(),
    shardWorkers,
    shards,
    files,
  }
  mkdirSync('.tmp', { recursive: true })
  const output = values.output ?? `.tmp/tests-${tier}.json`
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
  console.log(
    `${tier}: ${files.length} files, ${cases.length} tests, ${workers} ${report.pool}, ${wallMs} ms wall, ${report.testMs} ms summed tests. Saved ${output}`,
  )
  console.table(
    cases
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5)
      .map(({ ms, path, name }) => ({ ms, path, name: name.slice(0, 72) })),
  )
  if (shards.length)
    console.log(
      'Estimated shard ms',
      shards.map((s) => s.wallMs),
    )
  if (values.baseline) {
    const prior = baseline
    if (
      !prior ||
      typeof prior !== 'object' ||
      !('tier' in prior) ||
      prior.tier !== tier ||
      !('wallMs' in prior) ||
      typeof prior.wallMs !== 'number' ||
      !('testMs' in prior) ||
      typeof prior.testMs !== 'number' ||
      !('tests' in prior) ||
      typeof prior.tests !== 'number'
    )
      throw new Error('Invalid baseline or wrong tier')
    console.log('Change from baseline', {
      wallMs: wallMs - prior.wallMs,
      testMs: report.testMs - prior.testMs,
      tests: cases.length - prior.tests,
    })
  }
  if (values.refresh) {
    if (process.exitCode || !files.length || !report.passed)
      throw new Error('Cannot refresh from a failed or empty run')
    const next: Record<string, number> = { ...history }
    for (const { path, ms } of files) {
      const key = durationKey(path)
      if (tier === 'slow' || ms >= 5000) next[key] = ms
      else delete next[key]
    }
    writeFileSync(
      'scripts/test-durations.json',
      `${JSON.stringify(Object.fromEntries(Object.entries(next).sort()), null, 2)}\n`,
    )
  }
} finally {
  await ctx.close()
}
