// A Sentinel-2 STAC scene served from memory over HTTP Range, shared by the
// Node and browser checks of openSentinel2StacScene.
import { searchStacItems } from '../../src/geo/browser.ts'
import { analyzeSatelliteRegion } from '../../src/geo/index.ts'
import { openSentinel2StacScene } from '../../src/geo/readers/sentinel2.ts'
import { rangeServer, tiledGeoTiff } from './stac-cog.ts'

const origin = 'https://cogs.example'
const dn = { red: 2400, nir: 4800 } as const

export async function sentinel2StacExample() {
  const band = (key: keyof typeof dn) =>
    tiledGeoTiff({
      width: 40,
      height: 36,
      tile: 16,
      bits: 16,
      transform: [10, 0, 499980, 0, -10, 4200000],
      epsg: 32610,
      noData: 0,
      sample: (x, y) => dn[key] + 7 * x + 11 * y,
    })
  const { fetch, requests } = rangeServer(
    new Map([
      ['/red.tif', band('red')],
      ['/nir.tif', band('nir')],
    ]),
  )
  const raster = (scale: number, offset: number) => [
    { nodata: 0, data_type: 'uint16', scale, offset },
  ]
  const feature = {
    type: 'Feature',
    stac_version: '1.0.0',
    id: 'S2B_T10SEG_20240627T185741_L2A',
    collection: 'sentinel-2-c1-l2a',
    properties: { 'proj:epsg': 32610 },
    assets: {
      red: { href: `${origin}/red.tif`, 'raster:bands': raster(0.0001, -0.1) },
      nir: { href: `${origin}/nir.tif`, 'raster:bands': raster(0.0002, -0.05) },
      blue: { href: `${origin}/blue.tif`, 'raster:bands': raster(0.0001, -0.1) },
    },
  }
  const [item] = await searchStacItems({
    endpoint: 'https://stac.example/v1/search',
    collections: ['sentinel-2-c1-l2a'],
    bbox: [-123, 37, -122, 38],
    fetch: async () => Response.json({ type: 'FeatureCollection', features: [feature] }),
  })
  if (!item) throw Error('Missing item')
  const scene = await openSentinel2StacScene(item, {
    allowedOrigins: [origin],
    fetch,
    products: ['ndvi'],
  })
  try {
    const result = await analyzeSatelliteRegion(scene, {
      region: { x: 15, y: 14, width: 3, height: 2 },
      products: ['ndvi'],
    })
    const ndvi = result.layers[0]
    if (!ndvi) throw Error('Missing NDVI')
    return {
      ndvi: [...ndvi.data],
      files: [...new Set(requests)].sort(),
    }
  } finally {
    await scene.close?.()
  }
}
