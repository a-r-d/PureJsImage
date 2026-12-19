// node benchmark/scientific/run-measurement-costs.ts [paired trials]
// Each child owns one HTTP client and one reader. The parent generates the
// fixture, serves closed ranges on loopback and checks actual transfer totals.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  type MeasurementReads,
  measurementCosts,
  openMeasurement,
  openMeasurementPreview,
  type PeakRatioRequest,
} from '../../src/analysis/measurements/index.ts'
import { HttpRangeSource, type HttpRangeSourceStats } from '../../src/sources/http-range.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'
import { serveFixture } from './loopback.ts'
import { wdfMap } from './wdf-map.ts'

const sha256 = '1b4ee02671691d5d8a4c5fd5d1c96f4f0eccafa0ff999bcebd2b3142952dfba0'
const policy = { blockBytes: 262144, maxCacheBytes: 1048576 }
const steps = [
  { name: 'first', y: 5 },
  { name: 'repeat', y: 5 },
  { name: 'pan', y: 52 },
  { name: 'cleared', y: 5 },
]

function request(y: number): PeakRatioRequest {
  return {
    schemaVersion: 1,
    operation: 'peak-ratio',
    datasetId: 'image',
    spectralAxis: 'shift',
    unit: 'cm⁻¹',
    roi: { x: 9, y, width: 8, height: 4 },
    peakA: { from: 600, to: 601 },
    backgroundA: { from: 602, to: 602 },
    peakB: { from: 604, to: 604 },
    backgroundB: { from: 607, to: 607 },
  }
}

function check(
  roi: PeakRatioRequest['roi'],
  values: Float64Array | Float32Array,
  mask: Uint8Array,
) {
  const pixels = roi.width * roi.height
  assert.equal(values.length, pixels * 7)
  assert.equal(mask.length, values.length)
  // wdfMap emits x + 256*y + k at channel k and shift 500 + k.
  for (let p = 0; p < pixels; p++) {
    const a = roi.x + (p % roi.width) + 256 * (roi.y + Math.floor(p / roi.width))
    const expected = [2 * a + 201, a + 102, a + 104, a + 107, -3, -3, 1]
    for (let plane = 0; plane < expected.length; plane++) {
      assert.equal(values[p + plane * pixels], expected[plane])
      assert.equal(mask[p + plane * pixels], 1)
    }
  }
}

async function client(url: string, mode: 'preview' | 'full', trial: number) {
  assert(/^http:\/\/127\.0\.0\.1:\d+\/input$/u.test(url))
  assert(global.gc)
  global.gc()
  const baseline = process.memoryUsage()
  const start = performance.now()
  const remote = await HttpRangeSource.open(url, policy)
  const source = new CountingImageSource(remote)
  const input = { kind: 'wdf', source } as const
  const session =
    mode === 'preview' ? await openMeasurementPreview(input) : await openMeasurement(input)
  let previous: HttpRangeSourceStats | undefined
  let reads = 0
  let bytes = 0
  function snapshot(ms: number, logical: MeasurementReads) {
    const peakRssKiB = process.resourceUsage().maxRSS
    const memory = process.memoryUsage()
    const stats = remote.stats
    const totals = source.snapshot
    reads += logical.reads
    bytes += logical.bytes
    assert.equal(totals.readCalls, reads)
    assert.equal(totals.requestedBytes, bytes)
    assert.equal(totals.returnedBytes, bytes)
    assert(stats.cacheBytes <= policy.maxCacheBytes)
    const row = {
      ms,
      logical,
      requests: stats.requests - (previous?.requests ?? 0),
      transferBytes: stats.transferBytes - (previous?.transferBytes ?? 0),
      hits: stats.cacheHits - (previous?.cacheHits ?? 0),
      cacheBytes: stats.cacheBytes,
      peakRssKiB,
      memory,
    }
    previous = stats
    return row
  }
  try {
    const open = snapshot(performance.now() - start, session.inspection.observedMetadata)
    const selections = []
    for (const { name, y } of steps) {
      if (name === 'cleared') {
        await remote.quiesce()
        remote.clearCache()
        assert.equal(remote.stats.cacheBytes, 0)
      }
      const recipe = request(y)
      const t = performance.now()
      const result =
        'preview' in session
          ? await session.preview(recipe)
          : await session.run(await session.plan(recipe))
      const ms = performance.now() - t
      const { values, mask, observed } = result
      const full = 'job' in result ? measurementCosts(result).logical : null
      const row = snapshot(ms, full?.run ?? observed.execution)
      check(recipe.roi, values, mask)
      assert.equal(observed.kernel.liveLeases, 0)
      if (full) {
        assert.equal(full.identityBefore.bytes, remote.size)
        assert.equal(full.identityAfter.bytes, remote.size)
      } else {
        assert.equal(row.transferBytes === 0, name === 'repeat')
      }
      selections.push({
        name,
        roi: recipe.roi,
        ...row,
        execution: observed.execution,
        identityBefore: full?.identityBefore ?? null,
        revalidation: full?.revalidation ?? null,
        identityAfter: full?.identityAfter ?? null,
        outputBytes: values.byteLength + mask.byteLength,
        peakManagedKernelBytes: observed.kernel.peakManagedBytes,
      })
    }
    const { requests, transferBytes } = remote.stats
    console.log(
      JSON.stringify({
        trial,
        mode,
        node: process.version,
        cpu: cpus()[0]?.model,
        sha256,
        sourceBytes: remote.size,
        policy,
        baseline,
        open,
        selections,
        requests,
        transferBytes,
        logical: { reads, bytes },
      }),
    )
  } finally {
    await session.close()
    await remote.quiesce()
    remote.clearCache()
  }
}

async function paired(trials: number) {
  assert(Number.isSafeInteger(trials) && trials > 0 && trials <= 100)
  const dir = await mkdtemp(join(tmpdir(), 'measurement-costs-'))
  try {
    const path = join(dir, 'map.wdf')
    await writeFile(path, wdfMap(128, 64, 1024, 'x').bytes, { flag: 'wx' })
    const server = await serveFixture(path, sha256)
    try {
      for (let trial = 1; trial <= trials; trial++) {
        for (const mode of trial % 2 ? ['preview', 'full'] : ['full', 'preview']) {
          const before = server.stats
          const { stdout } = await promisify(execFile)(
            process.execPath,
            ['--expose-gc', import.meta.filename, String(trial), mode, server.url],
            { timeout: 120000 },
          )
          const row: unknown = JSON.parse(stdout)
          assert(row && typeof row === 'object' && 'requests' in row && 'transferBytes' in row)
          assert.equal(row.requests, server.stats.requests - before.requests)
          assert.equal(row.transferBytes, server.stats.transferBytes - before.transferBytes)
          process.stdout.write(stdout)
        }
      }
    } finally {
      await server.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const [, , count = '3', mode, url] = process.argv
if (url && (mode === 'preview' || mode === 'full')) await client(url, mode, Number(count))
else await paired(Number(count))
