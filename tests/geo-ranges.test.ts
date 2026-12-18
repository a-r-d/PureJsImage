import { test, expect } from 'vitest'
import { exerciseRangeGrid, rangeGrids, rangeResponse } from './helpers/geo-ranges.ts'

test.each(rangeGrids)(
  'bounds $id transfers and retries after in-flight cancellation',
  async (g) => {
    const result = await exerciseRangeGrid(g)
    expect(result.size).toBeGreaterThan(1_500_000_000)
    expect(result.transferBytes).toBeLessThanOrEqual(16385)
  },
)
test('rejects full files, excessive ranges and unrelated blocks in the server', () => {
  for (const grid of rangeGrids)
    for (const range of [null, 'bytes=0-65535', 'bytes=8192-12287'])
      expect(() => rangeResponse(grid, range)).toThrow()
})
