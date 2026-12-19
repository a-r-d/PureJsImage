// An operator starts a task, gives only work/ to the candidate, then grades the saved files.
// This harness never launches an agent. Use --practice for scripted validation.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, opendir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { isTask, stage, type Task, tasks } from './agent-tasks.ts'

function argumentsForRun() {
  return parseArgs({
    allowPositionals: true,
    options: {
      run: { type: 'string' },
      task: { type: 'string' },
      corpus: { type: 'string' },
      practice: { type: 'boolean' },
      neutral: { type: 'boolean' },
      interventions: { type: 'string' },
      tokens: { type: 'string' },
    },
  })
}

type Options = ReturnType<typeof argumentsForRun>['values']

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function integer(value: unknown) {
  assert(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, 'Invalid counter')
  return value
}

function count(value: string | undefined, name: string) {
  assert(value && /^\d+$/.test(value), `Supply --${name} as a nonnegative integer`)
  return integer(Number(value))
}

async function read(path: string) {
  const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
  assert(record(parsed) && parsed.schemaVersion === 1, 'Invalid evaluation record')
  return parsed
}

async function save(path: string, data: Record<string, unknown>) {
  await writeFile(path, `${JSON.stringify({ schemaVersion: 1, ...data })}\n`, { flag: 'wx' })
}

async function attempts(run: string, task: Task) {
  const dir = join(run, task)
  if (!(await readdir(run)).includes(task)) return []
  const names = await readdir(dir)
  const results = []
  for (let i = 1; i <= names.length; i++) {
    const folder = join(dir, String(i))
    const begin = await read(join(folder, 'start.json'))
    assert(begin.task === task && begin.attempt === i, 'Unexpected attempt order')
    const result = (await readdir(folder)).includes('score.json')
      ? await read(join(folder, 'score.json'))
      : null
    assert(result || i === names.length, 'An earlier attempt was never submitted')
    results.push({ folder, begin, result })
  }
  return results
}

async function start(run: string, task: Task, practice: boolean, neutral: boolean) {
  await mkdir(run, { recursive: true })
  const kind = practice ? 'practice' : 'agent'
  const config = join(run, 'campaign.json')
  if ((await readdir(run)).includes('campaign.json')) {
    const existing = await read(config)
    assert(existing.kind === kind, 'Use separate directories for practice and agent trials')
    assert(
      (existing.neutral ?? false) === neutral,
      'Use separate directories for different deliverables',
    )
  } else await save(config, { kind, neutral })
  const existing = await attempts(run, task)
  assert(!existing.length || existing.at(-1)?.result, 'Finish the open attempt before retrying')
  const attempt = existing.length + 1
  await mkdir(join(run, task), { recursive: true })
  const dir = join(run, task, String(attempt))
  await mkdir(dir)
  const work = join(dir, 'work')
  try {
    const sizes = await stage(task, work, neutral)
    const begin = { task, attempt, kind, neutral, ...sizes, startedMs: Date.now() }
    await save(join(dir, 'start.json'), begin)
    return { ...begin, work, prompt: join(work, 'TASK.md') }
  } catch (error) {
    // This directory was created exclusively and never handed to the candidate.
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

// Include unsuccessful submissions in byte totals. Do not follow links or
// walk an unbounded tree. Report unknown size separately from an empty answer.
async function answerSize(work: string) {
  if (!(await lstat(work)).isDirectory()) return null
  const queue = [join(work, 'answer')]
  let bytes = 0
  for (const path of queue) {
    const file = await lstat(path)
    if (file.isDirectory()) {
      for await (const child of await opendir(path)) {
        if (queue.length >= 160) return null
        queue.push(join(path, child.name))
      }
    } else if (file.isFile() && Number.isSafeInteger(bytes + file.size)) bytes += file.size
    else return null
  }
  return bytes
}

async function finish(run: string, task: Task, values: Options) {
  const submittedMs = Date.now()
  const current = (await attempts(run, task)).at(-1)
  assert(current && !current.result, 'Start a new attempt before grading')
  const { folder, begin } = current
  const elapsedMs = integer(submittedMs - integer(begin.startedMs))
  const interventions = count(values.interventions, 'interventions')
  const tokens = values.tokens === undefined ? null : count(values.tokens, 'tokens')
  const work = join(folder, 'work')
  const answerBytes = await answerSize(work).catch(() => null)
  const corpus = resolve(values.corpus ?? join(import.meta.dirname, '../../../PureJsImage-corpus'))
  const grader =
    begin.neutral === true ? 'score_measurement_outcome.py' : 'score_measurement_task.py'
  const text = execFileSync(
    join(corpus, '.cache/oracles/bin/python'),
    ['-B', join(corpus, 'oracles', grader), task, work],
    {
      cwd: corpus,
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 65536,
      env: {
        ...process.env,
        OPJ_NUM_THREADS: '1',
        GDAL_NUM_THREADS: '1',
        OPENBLAS_NUM_THREADS: '1',
      },
    },
  )
  const grade: unknown = JSON.parse(text)
  assert(record(grade) && typeof grade.passed === 'boolean', 'Invalid grader response')
  if (grade.passed) {
    assert(
      record(grade.evidence) &&
        grade.evidence.answerBytes === answerBytes &&
        grade.evidence.inputBytes === begin.inputBytes,
      'Staged and scored byte totals differ',
    )
  }
  const score = {
    task,
    attempt: integer(begin.attempt),
    elapsedMs,
    interventions,
    tokens,
    answerBytes,
    grade,
  }
  await save(join(folder, 'score.json'), score)
  if (!grade.passed) process.exitCode = 1
  return { ...begin, ...score }
}

async function report(run: string) {
  const { kind, neutral = false } = await read(join(run, 'campaign.json'))
  assert(kind === 'agent' || kind === 'practice')
  assert(typeof neutral === 'boolean')
  const rows = []
  for (const task of tasks) {
    const history = await attempts(run, task)
    for (const { begin, result } of history) {
      assert(begin.kind === kind && (begin.neutral ?? false) === neutral)
      if (!result) continue
      const { grade } = result
      assert(
        record(grade) &&
          typeof grade.passed === 'boolean' &&
          result.task === task &&
          result.attempt === begin.attempt,
      )
      rows.push({
        task,
        attempt: integer(begin.attempt),
        passed: grade.passed,
        elapsedMs: integer(result.elapsedMs),
        interventions: integer(result.interventions),
        tokens: result.tokens === null ? null : integer(result.tokens),
        promptBytes: integer(begin.promptBytes),
        inputBytes: integer(begin.inputBytes),
        answerBytes: result.answerBytes === null ? null : integer(result.answerBytes),
        reportedSourceBytes:
          record(grade.evidence) && grade.evidence.reportedSourceBytes !== undefined
            ? integer(grade.evidence.reportedSourceBytes)
            : null,
      })
    }
  }
  const first = rows.filter((r) => r.attempt === 1)
  const passed = first.filter((r) => r.passed)
  const tokenRows = first.filter((r) => r.tokens !== null)
  return {
    schemaVersion: 1,
    kind,
    neutral,
    tasks: tasks.length,
    submitted: first.length,
    unsubmitted: tasks.filter((t) => !first.some((r) => r.task === t)),
    firstAttempts: {
      correct: passed.length,
      accuracy: first.length ? passed.length / first.length : null,
      unassistedCorrect: passed.filter((r) => !r.interventions).length,
      elapsedMs: first.reduce((s, r) => s + r.elapsedMs, 0),
      interventions: first.reduce((s, r) => s + r.interventions, 0),
      promptBytes: first.reduce((s, r) => s + r.promptBytes, 0),
      inputBytes: first.reduce((s, r) => s + r.inputBytes, 0),
      answerBytes: first.every((r) => r.answerBytes !== null)
        ? first.reduce((s, r) => s + (r.answerBytes ?? 0), 0)
        : null,
      tasksWithTokens: tokenRows.length,
      reportedTokens: tokenRows.length ? tokenRows.reduce((s, r) => s + (r.tokens ?? 0), 0) : null,
    },
    eventuallyCorrect: new Set(rows.filter((r) => r.passed).map((r) => r.task)).size,
    attempts: rows,
  }
}

async function run() {
  const { positionals, values } = argumentsForRun()
  const [action] = positionals
  const usage =
    'Use start|finish|report --run DIR [--task ' +
    tasks.join('|') +
    '] [--practice] [--neutral] [--interventions N] [--tokens N] [--corpus DIR]'
  assert(values.run && positionals.length === 1, usage)
  const dir = resolve(values.run)
  if (action !== 'finish')
    assert(
      values.interventions === undefined && values.tokens === undefined && !values.corpus,
      usage,
    )
  if (action !== 'start') assert(!values.practice && !values.neutral, usage)
  if (action === 'report') {
    assert(!values.task, usage)
    return report(dir)
  }
  assert(isTask(values.task), usage)
  if (action === 'start')
    return start(dir, values.task, values.practice ?? false, values.neutral ?? false)
  if (action === 'finish') return finish(dir, values.task, values)
  throw new Error(usage)
}

try {
  console.log(JSON.stringify(await run()))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Evaluation failed')
  process.exitCode = 2
}
