import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { browserShards, ciPlan } from '../scripts/ci-scope.ts'
import { balanceFiles, duration, shardWorkers, slowShardCount } from '../scripts/test-schedule.ts'
import { slowTests } from '../vitest.config.ts'

describe('test scheduling', () => {
  it.each([slowShardCount, 3])(
    'partitions every slow file exactly once across %i runners',
    (count) => {
      const shards = balanceFiles(slowTests, count, shardWorkers)
      expect(shards).toHaveLength(count)
      expect(shards.flatMap((s) => s.files).sort()).toEqual([...slowTests].sort())
      expect(shards.every((s) => s.files.length > 0)).toBe(true)
      expect(slowTests.every((path) => existsSync(path))).toBe(true)
      expect(shards).toEqual(balanceFiles([...slowTests].reverse(), count, shardWorkers))
      const longest = [...slowTests].sort((a, b) => duration(b) - duration(a)).slice(0, count)
      expect(shards.map((s) => s.files[0]).sort()).toEqual(longest.sort())
    },
  )

  it('accounts for concurrent workers, ties and newly discovered files', () => {
    const files = ['a', 'b', 'd', 'c', 'new']
    const estimate = (name: string) => (name === 'new' ? 0 : 100_000)
    const shards = balanceFiles(files, 2, 2, estimate)
    expect(shards).toEqual([
      { files: ['a', 'c', 'new'], wallMs: 160_000 },
      { files: ['b', 'd'], wallMs: 100_000 },
    ])
    expect(() => balanceFiles(['a', 'a'], 2, 2)).toThrow(/Duplicate/)
    expect(() => balanceFiles(files, 6, 2)).toThrow(/shards/)
    expect(() => balanceFiles(files, 2, 0)).toThrow(/worker/)
  })

  it('keeps all projects, splits only the four expensive combinations and leaves changed specs together', () => {
    const { matrix } = ciPlan([])
    const jobs = browserShards(matrix)
    expect(jobs).toHaveLength(13)
    for (const { browser, suite } of matrix) {
      const total = browser !== 'chromium' && suite !== 'photos' ? 2 : 1
      expect(jobs.filter((j) => j.browser === browser && j.suite === suite)).toEqual(
        Array.from({ length: total }, (_, i) => ({ browser, suite, shard: i + 1, total })),
      )
    }
    expect(browserShards(ciPlan(['browser-tests/jpegxl-pipeline.pw.ts']).matrix)).toEqual([
      { browser: 'all', suite: 'changed', shard: 1, total: 1 },
    ])
  })
})
