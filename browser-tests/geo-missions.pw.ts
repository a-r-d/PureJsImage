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

declare const iw: typeof import('../tests/helpers/iw.ts')
test('debursts original signed measurements on an IW sub-swath', async ({ page }) => {
  const { readFileSync } = await import('node:fs')
  const { iwStem } = await import('../tests/helpers/stripmap.ts')
  const xml = readFileSync(`tests/fixtures/iw-pair/${iwStem}.xml`, 'utf8')
  await loadBundles(page, { iw: 'tests/helpers/iw.ts' })
  const result = await page.evaluate((text) => iw.iwExample(text), xml)
  expect(result.lines).toEqual([1, 2, 4])
  expect(result.power[0]).toBe(Math.fround(100 / 3.5 ** 2))
})

declare const nc: typeof import('../src/geo/readers/netcdf4.ts')
declare const cog: typeof import('../src/geo/readers/geotiff.ts')
test('reads packed thermal values and MODIS indices from local files', async ({ page }) => {
  const { readFileSync } = await import('node:fs')
  await loadBundles(page, {
    remote: 'src/geo/browser.ts',
    nc: 'src/geo/readers/netcdf4.ts',
    cog: 'src/geo/readers/geotiff.ts',
  })
  const files = ['abi.nc', 'viirs.nc', 'slstr.nc', 'control.tif'].map((f) => [
    ...readFileSync(`tests/fixtures/earth-observation/${f}`),
  ])
  const output = await page.evaluate(async (arrays) => {
    const results = []
    for (const [i, bytes] of arrays.entries()) {
      const primary = { id: 'file', source: new remote.MemorySource(Uint8Array.from(bytes)) }
      const r =
        i === 3
          ? await cog.readModisVegetation({ primary }, { x: 512, y: 511, width: 2, height: 1 })
          : await nc.readSatelliteTemperature({ primary }, { x: 1, y: 1, width: 5, height: 2 })
      results.push(r.values[1])
    }
    return results
  }, files)
  expect(output).toEqual([200.125, 537.5, 200, Math.fround(0.1279)])
})

test('stops waiting for a pending STAC asset signature', async ({ page }) => {
  await loadBundles(page, { remote: 'src/geo/browser.ts' })
  expect(
    await page.evaluate(async () => {
      const origin = 'https://data.example'
      const ac = new AbortController()
      const result = remote.openStacAsset(
        {
          id: 'scene',
          collection: 'test',
          properties: {},
          assets: new Map([['red', { href: `${origin}/band`, fields: {} }]]),
        },
        'red',
        { allowedOrigins: [origin], lifetimeSignal: ac.signal, sign: () => new Promise(() => {}) },
      )
      ac.abort()
      return result.then(
        () => false,
        (error: unknown) => error === ac.signal.reason,
      )
    }),
  ).toBe(true)
})

declare const s2: typeof import('../tests/helpers/sentinel2-stac-example.ts')
test('calculates NDVI from Sentinel-2 STAC band files', async ({ page }) => {
  const { sentinel2StacExample } = await import('../tests/helpers/sentinel2-stac-example.ts')
  await loadBundles(page, { s2: 'tests/helpers/sentinel2-stac-example.ts' })
  const browser = await page.evaluate(() => s2.sentinel2StacExample())
  const node = await sentinel2StacExample()
  expect(browser).toEqual(node)
  expect(browser.files).toEqual(['/nir.tif', '/red.tif'])
  expect(browser.ndvi[0]).toBeCloseTo(0.70577, 5)
})
