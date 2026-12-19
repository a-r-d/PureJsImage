import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  measurementBenchmarks,
  measurementCells,
} from '../docs-astro/src/data/measurement-benchmarks.ts'
import {
  corpusCounts,
  measurementCases,
  referenceUrl,
} from '../docs-astro/src/data/measurement-cases.ts'
import snapshot from '../docs-astro/src/data/measurement-corpus.json' with { type: 'json' }
import { measurementGuides } from '../docs-astro/src/data/measurement-guides.ts'
import baseline from '../docs-astro/src/data/scientific-reader-benchmark.json' with { type: 'json' }
import { GET as benchmarkMarkdown } from '../docs-astro/src/pages/scientific/benchmarks/index.md.ts'
import { GET as benchmarks } from '../docs-astro/src/pages/scientific/benchmarks.json.ts'
import { GET as corpusMarkdown } from '../docs-astro/src/pages/scientific/corpus/index.md.ts'
import { GET as corpus } from '../docs-astro/src/pages/scientific/corpus.json.ts'

describe('public measurement evidence', () => {
  it('adds measurement data to the existing reader snapshot without dropping workloads', async () => {
    expect(await benchmarks().json()).toEqual({ ...baseline, measurements: measurementBenchmarks })
    const text = await benchmarkMarkdown().text()
    for (const row of baseline.workloads) expect(text).toContain(row.title)
    const tables = measurementBenchmarks.tables
    expect(tables.map((table) => table.id)).toEqual([
      'measurement-costs',
      'wdf',
      'bcf',
      'hdf5',
      'conversion',
      'ndvi',
    ])
    for (const table of tables) {
      const paths = [...table.command.matchAll(/benchmark\/scientific\/[a-z0-9-]+\.ts/g)]
      expect(paths.length).toBeGreaterThan(0)
      for (const [path] of paths) expect(existsSync(path)).toBe(true)
      expect(measurementGuides.map((guide) => guide.href)).toContain(table.guide.split('#')[0])
      expect(text).toContain(table.command)
      for (const row of measurementCells(table)) expect(text).toContain(row.join(' | '))
    }
  })
  it('counts changes separately from controls and keeps repeated layouts out of the distinct total', () => {
    expect(snapshot.catalog).toEqual({
      total: 713,
      passed: 712,
      unsupported: ['geo/gsc/gsc-fakegsc-gsc'],
    })
    expect(corpusCounts).toEqual({
      new: 12,
      revised: 12,
      controls: 5,
      rawRegions: 63,
      windows: 5,
      offline: 8,
      unknownRights: 17,
    })
    expect(snapshot.distinctAddedRegions).toBe(corpusCounts.rawRegions - 5 - 1)
    expect(snapshot.datasets).toBe(21)
    expect(snapshot.newDatasets).toBe(9)
    for (const testCase of measurementCases) {
      if (testCase.change === 'Control')
        expect(testCase.extraRegions + testCase.extraWindows).toBe(0)
      if (testCase.rights === 'Unknown') expect(testCase.source).toBe('External')
    }
  })
  it('links every case and independent recipe at one revision and keeps the public summary small', async () => {
    const text = await corpusMarkdown().text()
    expect(text).toContain(referenceUrl)
    const json = await corpus().text()
    expect(new TextEncoder().encode(json).length).toBeLessThan(32768)
    expect(json).not.toMatch(/"assets"|"worker"|"resolvedUrl"|\/home\/|\/media\/|\.cache\//)
    expect(new Set(measurementCases.map((row) => row.key)).size).toBe(29)
    for (const row of measurementCases) {
      expect(row.checks.length).toBeGreaterThan(0)
      for (const link of [row.url, ...row.checks.map((check) => check.url)]) {
        expect(link).toContain(`/blob/${snapshot.corpus}/`)
        expect(text).toContain(link)
        expect(json).toContain(link)
      }
      expect(text).toContain(row.rightsUrl)
    }
  })
})
