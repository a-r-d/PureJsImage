import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'
declare const geo: typeof import('../src/geo/index.ts')
test('positions points with RPC and GCP models and splits geographic overlap', async ({ page }) => {
  await loadBundles(page, { geo: 'src/geo/index.ts' })
  const output = await page.evaluate(() => {
    const tag = new Array<number>(92).fill(0)
    tag.splice(0, 12, -1, -1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1)
    tag[14] = tag[32] = tag[53] = tag[72] = 1
    const gcp = geo.createGeoGcpTransform(
      [
        [0, 0],
        [5, 0],
        [0, 5],
      ].map(([x = 0, y = 0]) => ({ raster: { x, y }, model: { x: x + 10, y: y - 10 } })),
    )
    const crs = geo.normalizeGeoSpatialReference({
      schemaVersion: 1,
      coordinateSystemType: 'geographic',
      authority: 'EPSG',
      code: 4326,
      formalAxes: [],
      applicationAxes: { x: { name: 'longitude' }, y: { name: 'latitude' } },
      state: 'complete',
      diagnostics: [],
      evidence: [],
    })
    const grid = geo.proposeGeoTargetGrid({
      crs,
      bounds: { minX: 178, minY: 0, maxX: 182, maxY: 1 },
      width: 4,
      height: 1,
      origin: 'upper-left',
      pixelRegistration: 'pixel-is-area',
      sampleType: 'float32',
      noData: { kind: 'nan' },
      bandLayout: { componentCount: 1, layout: 'interleaved' },
      geographicBounds: { west: 178, east: -178, south: 0, north: 1, crossesAntimeridian: true },
    })
    return [
      geo.createGeoRpcTransform(tag).pixelToGround(1, 1, 0)[0],
      gcp.pixelToWorld(2, 3)[0],
      geo.overlappingGeoGridExtents(grid, grid).length,
    ]
  })
  expect(output).toEqual([expect.closeTo(0.5, 7), expect.closeTo(12, 7), 2])
})
