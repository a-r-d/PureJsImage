// This is a manual snapshot update. The site build never reads the corpus or a report.
// node scripts/render-measurement-corpus.ts CORPUS_CHECKOUT FULL_REPORT.json [--write]
import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const baseline = 'ed9956d09da3fb820195508898a290f1ee805313'
const corpus = 'd175ac8f7e93a76d24ff4476be9a0125b7906672'
const library = '3a1f7676a4b061fa7e93e156246790685924bcf9'
const distSha256 = '9a87c5fce52c96f0aca41d41351a1eae72a7ee440f71664aed6f4b9fcd667dd2'
const output = 'docs-astro/src/data/measurement-corpus.json'
const [checkout, reportFile, mode] = process.argv.slice(2)
if (!checkout || !reportFile || (mode !== undefined && mode !== '--write')) {
  throw new Error('Supply the corpus checkout and full offline report, then optionally --write.')
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a JSON object')
  }
  return Object.fromEntries(Object.entries(value))
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected an array')
  return value
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('Expected a nonempty string')
  return value
}
function readGit(revision: string, path: string) {
  return record(
    JSON.parse(
      execFileSync('git', ['show', `${revision}:${path}`], { cwd: checkout, encoding: 'utf8' }),
    ),
  )
}

const report = record(JSON.parse(readFileSync(reportFile, 'utf8')))
const producer = record(report.library)
equal(producer.gitRevision, library)
equal(producer.gitDirty, false)
equal(producer.distSha256, distSha256)
equal(record(report.selection).kind, 'all')
const results = list(report.results).map(record)
const passed = new Set(
  results.filter((row) => row.verdict === 'pass').map((row) => string(row.caseId)),
)
const unsupported = results
  .filter((row) => row.verdict === 'unsupported')
  .map((row) => string(row.caseId))
equal(results.length, 713)
equal(passed.size, 712)
deepStrictEqual(unsupported, ['geo/gsc/gsc-fakegsc-gsc'])
const catalogIds = execFileSync('git', ['show', `${corpus}:generated/cases.jsonl`], {
  cwd: checkout,
  encoding: 'utf8',
  maxBuffer: 4 * 1024 * 1024,
})
  .trim()
  .split('\n')
  .map((line) => string(record(JSON.parse(line)).id))
deepStrictEqual(results.map((row) => string(row.caseId)).sort(), catalogIds.sort())

const oldPaths = new Set(
  execFileSync('git', ['ls-tree', '-r', '--name-only', baseline, 'catalog/cases'], {
    cwd: checkout,
    encoding: 'utf8',
  })
    .trim()
    .split('\n'),
)
const collection = (name: string) =>
  list(readGit(corpus, `catalog/collections/${name}.json`).caseIds).map(string)
const smoke = new Set(collection('verified-measurements-smoke'))
const ids = collection('verified-measurements')
equal(new Set(ids).size, 29)
equal(ids.filter((id) => smoke.has(id)).length, 8)

function selections(entry: Record<string, unknown>) {
  const comparison = record(record(entry.expected).comparison)
  const windows =
    comparison.satellite === undefined ? [] : list(record(comparison.satellite).windows)
  return { regions: list(comparison.regions).map(record), windows }
}

const addedRegions = new Set<string>()
const datasets = new Set<string>()
const newDatasets = new Set<string>()
const cases = ids.map((id) => {
  ok(passed.has(id) && /^(geo|scientific)\/[a-z0-9-]+\/[a-z0-9-]+$/.test(id))
  const path = `catalog/cases/${id.split('/')[0]}/${id.replaceAll('/', '-')}.json`
  const entry = readGit(corpus, path)
  equal(entry.id, id)
  equal(record(entry.provenance).method, smoke.has(id) ? 'generated' : 'downloaded')
  const old = oldPaths.has(path) ? readGit(baseline, path) : undefined
  const change =
    old === undefined ? 'New' : entry.caseRevision === old.caseRevision ? 'Control' : 'Revised'
  if (change === 'Control') deepStrictEqual(old, entry)
  const { regions, windows } = selections(entry)
  const prior = old ? selections(old) : { regions: [], windows: [] }
  deepStrictEqual(windows.slice(0, prior.windows.length), prior.windows)
  deepStrictEqual(regions.slice(0, prior.regions.length), prior.regions)
  const dataset = id.startsWith('scientific/envi/signal-') ? 'scientific/envi/signal' : id
  if (change !== 'Control') datasets.add(dataset)
  if (change === 'New') newDatasets.add(dataset)
  // Matched ENVI and HSpy layouts can have the same data and selection.
  // Count those once, while keeping each calibrated or raw check in its case.
  for (const region of regions.slice(prior.regions.length)) {
    const key =
      dataset === 'scientific/envi/signal' || dataset === 'scientific/hspy/signal'
        ? [dataset, region.selection, region.peakRatio, region.values, region.validMask]
        : [id, region]
    addedRegions.add(JSON.stringify(key))
  }
  const operations = new Set<string>()
  const verification = new Set<string>()
  for (const region of regions) {
    if (!region.peakRatio && !region.reduction) operations.add('Raw samples')
    if (region.peakRatio) operations.add('Peak ratio')
    if (region.reduction) operations.add('Reduction')
    if (region.values) verification.add('Values')
    if (region.sha256) verification.add('Digest')
    if (region.validMask) verification.add('Mask')
    if (region.pixelToWorld) verification.add('Georeferencing')
    if (region.unavailableWindow) operations.add('Calibration refusal')
  }
  if (windows.length > 0) {
    operations.add('NDVI')
    verification.add('Digest')
  }
  if (id === 'scientific/bcf/bruker-test-tem-bcf') operations.add('Stored spectrum')
  const rights = record(entry.rights)
  const rightsUrl = string(rights.evidenceUrl)
  equal(new URL(rightsUrl).protocol, 'https:')
  const evidence = list(record(entry.certification).evidence).map(record)
  const recipes = new Set<string>()
  for (const item of evidence) {
    if (item.operation === 'bcf_measurements.sumA' || item.operation === 'bcf_measurements.sumB')
      continue
    if (item.implementation === 'FabIO') continue // Original EIGER reference predates the replay.
    const name = string(item.operation)
    ok(/^[a-z0-9_]+\.py$/.test(name))
    recipes.add(name)
  }
  ok(recipes.size > 0)
  return {
    id,
    title: string(entry.title),
    family: string(record(entry.format).family),
    change,
    offline: smoke.has(id),
    operations: [...operations],
    verification: [...verification],
    extraRegions: regions.length - prior.regions.length,
    extraWindows: windows.length - prior.windows.length,
    rights:
      rights.redistribution === 'unknown' ? 'Unknown' : string(rights.spdx ?? rights.licenseName),
    rightsUrl,
    recipes: [...recipes],
  }
})
const summary = {
  schemaVersion: 1,
  date: '2026-12-19',
  baseline,
  corpus,
  library,
  distSha256,
  catalog: { total: results.length, passed: passed.size, unsupported },
  distinctAddedRegions: addedRegions.size,
  datasets: datasets.size,
  newDatasets: newDatasets.size,
  cases,
}
equal(summary.distinctAddedRegions, 57)
equal(summary.datasets, 21)
equal(summary.newDatasets, 9)
if (mode === '--write') {
  const formatted = execFileSync(
    process.execPath,
    ['node_modules/@biomejs/biome/bin/biome', 'format', '--stdin-file-path', output],
    { input: JSON.stringify(summary), encoding: 'utf8' },
  )
  writeFileSync(output, formatted)
} else {
  deepStrictEqual(JSON.parse(readFileSync(output, 'utf8')), summary)
}
