import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, test } from '@playwright/test'
import { rangeGrids, rangeResponse } from '../tests/helpers/geo-ranges.ts'
import { loadBundles } from './load-bundles.ts'

declare const grids: typeof import('../tests/helpers/geo-ranges.ts')

test('reads distant windows through HTTP 206 with an 8 KiB cache', async ({ page }) => {
  const server = createServer((req, res) => {
    if (req.url === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Ranges</title>')
    const g = rangeGrids.find((item) => req.url === `/${item.name}`)
    if (!g) return res.writeHead(404).end()
    try {
      const { data, headers } = rangeResponse(g, req.headers.range ?? null)
      res.writeHead(206, { ...headers, 'Cache-Control': 'no-store' }).end(data)
    } catch {
      res.writeHead(416).end()
    }
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback address')
    await page.goto(`http://127.0.0.1:${address.port}/`)
    await loadBundles(page, { grids: 'tests/helpers/geo-ranges.ts' })
    const results = await page.evaluate(async () => {
      const rows = []
      for (const grid of grids.rangeGrids)
        rows.push(await grids.exerciseRangeGrid(grid, `${location.origin}/${grid.name}`))
      return rows
    })
    expect(results.map((r) => r.id)).toEqual(rangeGrids.map((g) => g.id))
  } finally {
    server.close()
    server.closeAllConnections()
  }
})
