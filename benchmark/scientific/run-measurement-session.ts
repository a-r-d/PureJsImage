// One process per sample. See docs/measurement-jobs.md for real-file examples.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { requireFile } from '../../src/analysis/measurements/bundle.ts'
import { readJobJson } from '../../src/analysis/measurements/directory.ts'
import {
  createMeasurementBundle,
  parseMeasurementRequest,
  verifyMeasurement,
} from '../../src/analysis/measurements/index.ts'
import { openMeasurementFile } from '../../src/analysis/measurements/node.ts'
import { resolveMeasurementLimits } from '../../src/analysis/measurements/source.ts'

const [format, file, recipe, mode, budget, ...extra] = process.argv.slice(2)
if (
  extra.length ||
  (format !== 'bcf' && format !== 'wdf' && format !== 'sentinel2') ||
  !file ||
  !recipe ||
  (mode !== 'cold' && mode !== 'warm')
)
  throw new Error('Expected wdf|bcf|sentinel2 INPUT REQUEST.json cold|warm [LIMITS.json]')
const gc = globalThis.gc
if (!gc) throw new Error('Use node --expose-gc')
const request = parseMeasurementRequest(await readJobJson(recipe, {}))
const limits = resolveMeasurementLimits(
  budget === undefined ? undefined : await readJobJson(budget, {}),
)

async function reclaimed(collect: () => void) {
  let previous = -1
  for (let attempt = 0; attempt < 10; attempt++) {
    await setImmediate()
    collect()
    const { rss, external, arrayBuffers, heapUsed } = process.memoryUsage()
    if (attempt >= 2 && arrayBuffers === previous) return { rss, external, arrayBuffers, heapUsed }
    previous = arrayBuffers
  }
  throw new Error('ArrayBuffer bytes did not stabilize')
}

async function run(reader: 'wdf' | 'bcf' | 'sentinel2', path: string, collect: () => void) {
  const start = performance.now()
  const session = await openMeasurementFile(reader, path, { limits })
  try {
    const opened = performance.now()
    const job = await session.plan(request)
    const planned = performance.now()
    const retained = await reclaimed(collect)
    // Do not charge forced collection to the planner or numeric operation.
    const ready = performance.now()
    const result = await session.run(job, { embedSubset: true })
    const finished = performance.now()
    const peakThroughRun = process.resourceUsage().maxRSS * 1024
    const { files, summary } = await createMeasurementBundle(result)
    const check = await verifyMeasurement(files, { mode: 'subset' })
    assert(check.verified)
    assert.equal(result.observed.kernel.liveLeases, 0)
    if (reader === 'wdf') {
      assert.equal(result.observed.execution.bytes, job.withSubset?.estimatedExecutionBytes)
      assert.equal(result.observed.execution.reads, job.withSubset?.estimatedExecutionReads)
    }
    const numericSha256 = createHash('sha256')
      .update(requireFile(files, 'values.npy'))
      .update(requireFile(files, 'mask.npy'))
      .digest('hex')
    const { width, height } = request.roi
    const runMs = finished - ready
    return {
      numericSha256,
      invocation: summary.hashes.invocation,
      shape: job.output.shape,
      limits,
      withSubset: job.withSubset,
      observed: result.observed,
      retained,
      openMs: opened - start,
      planMs: planned - opened,
      runMs,
      pixelsPerSecond: (width * height * 1000) / runMs,
      peakThroughRun,
      peakThroughVerification: process.resourceUsage().maxRSS * 1024,
    }
  } finally {
    await session.close()
  }
}

const cold = await reclaimed(gc)
const warmup = mode === 'warm' ? await run(format, file, gc) : undefined
const baseline = warmup ? await reclaimed(gc) : cold
if (baseline.arrayBuffers - cold.arrayBuffers > 65536)
  throw new Error('Warmup retained more than 64 KiB of ArrayBuffers')
const measured = await run(format, file, gc)
if (warmup) {
  assert.equal(measured.numericSha256, warmup.numericSha256)
  assert.equal(measured.invocation, warmup.invocation)
}
console.log(
  JSON.stringify({
    format,
    mode,
    node: process.version,
    cold,
    baseline,
    ...measured,
    retainedArrayBufferDelta: measured.retained.arrayBuffers - baseline.arrayBuffers,
  }),
)
