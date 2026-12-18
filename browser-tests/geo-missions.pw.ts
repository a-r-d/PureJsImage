import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const remote: typeof import('../src/geo/browser.ts')
test('discovers a STAC item and opens just the selected range', async ({ page }) => {
  await loadBundles(page, { remote: 'src/geo/browser.ts' })
  const value = await page.evaluate(async () => {
    const origin = 'https://data.example'
    const [item] = await remote.searchStacItems({
      endpoint: `${origin}/search`,
      collections: ['test'],
      bbox: [1, 2, 3, 4],
      fetch: async () =>
        Response.json({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              stac_version: '1.0.0',
              collection: 'test',
              properties: {},
              assets: { red: { href: `${origin}/band` } },
              id: 'scene',
            },
          ],
        }),
    })
    if (!item) throw Error()
    const source = await remote.openStacAsset(item, 'red', {
      allowedOrigins: [origin],
      blockBytes: 1,
      fetch: async (_, init) => {
        const last = new Headers(init?.headers).get('range') === 'bytes=9-9'
        return new Response(new Uint8Array([last ? 77 : 0]), {
          status: 206,
          headers: { 'content-range': last ? 'bytes 9-9/10' : 'bytes 0-0/10' },
        })
      },
    })
    return [(await source.read(9, 1))[0], source.stats.bytesFetched]
  })
  expect(value).toEqual([77, 2])
})
