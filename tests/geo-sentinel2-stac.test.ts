import { describe, expect, it } from 'vitest'
import { searchStacItems } from '../src/geo/browser.ts'
import { analyzeSatelliteRegion } from '../src/geo/index.ts'
import {
  openSentinel2StacScene,
  type Sentinel2StacSceneOptions,
} from '../src/geo/readers/sentinel2.ts'
import { type CogOptions, rangeServer, tiledGeoTiff } from './helpers/stac-cog.ts'

const origin = 'https://cogs.example'
const ten = [10, 0, 499980, 0, -10, 4200000] as const
const twenty = [20, 0, 499980, 0, -20, 4200000] as const
const dn = { blue: 1200, green: 1800, red: 2400, nir: 4800 } as const
// Per-asset coefficients. Near infrared differs to prove each asset's own values are used.
const coefficients = {
  blue: [0.0001, -0.1],
  green: [0.0001, -0.1],
  red: [0.0001, -0.1],
  nir: [0.0002, -0.05],
} as const
const sample = (key: keyof typeof dn) => (x: number, y: number) =>
  key === 'red' && x === 0 && y === 0 ? 0 : dn[key] + 7 * x + 11 * y
const scl = (x: number, y: number) => (x + 5 * y) % 12
const reflectance = (key: keyof typeof dn, x: number, y: number) => {
  const [scale, offset] = coefficients[key]
  return sample(key)(x, y) * scale + offset
}
const maskCode = (x: number, y: number) => {
  const code = scl(Math.floor(x / 2), Math.floor(y / 2))
  return code < 2 ? 255 : [3, 8, 9, 10].includes(code) ? 1 : 0
}

function band(key: keyof typeof dn, change: Partial<CogOptions> = {}) {
  return tiledGeoTiff({
    width: 40,
    height: 36,
    tile: 16,
    bits: 16,
    transform: ten,
    epsg: 32610,
    noData: 0,
    sample: sample(key),
    ...change,
  })
}
const sceneClasses = (change: Partial<CogOptions> = {}) =>
  tiledGeoTiff({
    width: 20,
    height: 18,
    tile: 16,
    bits: 8,
    transform: twenty,
    epsg: 32610,
    sample: scl,
    ...change,
  })

type Fields = Record<string, unknown>
function feature(
  change: Record<string, Fields | undefined> = {},
  collection = 'sentinel-2-c1-l2a',
  properties: Fields = {},
) {
  const assets: Record<string, Fields> = {
    visual: { href: `${origin}/TCI.tif` },
    scl: {
      href: `${origin}/SCL.tif`,
      'raster:bands': [{ nodata: 0, data_type: 'uint8', spatial_resolution: 20 }],
    },
  }
  for (const key of ['blue', 'green', 'red', 'nir'] as const) {
    const [scale, offset] = coefficients[key]
    assets[key] = {
      href: `${origin}/${key}.tif`,
      'raster:bands': [{ nodata: 0, data_type: 'uint16', scale, offset }],
    }
  }
  for (const [key, fields] of Object.entries(change)) {
    if (fields) assets[key] = { ...assets[key], ...fields }
    else delete assets[key]
  }
  return {
    type: 'Feature',
    stac_version: '1.0.0',
    id: 'S2B_T10SEG_20240627T185741_L2A',
    collection,
    properties: { 'proj:epsg': 32610, ...properties },
    assets,
  }
}

function server(files: Record<string, Uint8Array> = {}) {
  return rangeServer(
    new Map(
      Object.entries({
        '/blue.tif': band('blue'),
        '/green.tif': band('green'),
        '/red.tif': band('red'),
        '/nir.tif': band('nir'),
        '/SCL.tif': sceneClasses(),
        ...files,
      }),
    ),
  )
}

async function item(
  change?: Record<string, Fields | undefined>,
  collection = 'sentinel-2-c1-l2a',
  properties?: Fields,
) {
  const page = { type: 'FeatureCollection', features: [feature(change, collection, properties)] }
  const [found] = await searchStacItems({
    endpoint: 'https://stac.example/v1/search',
    collections: [collection],
    bbox: [-123, 37, -122, 38],
    fetch: async () => Response.json(page),
  })
  if (!found) throw Error('Missing item')
  return found
}

function options(
  fetch: typeof globalThis.fetch,
  more: Partial<Sentinel2StacSceneOptions> = {},
): Sentinel2StacSceneOptions {
  return { allowedOrigins: [origin], fetch, ...more }
}

describe('Sentinel-2 STAC scenes', () => {
  it('computes products from per-asset coefficients and aligns SCL across tiles', async () => {
    const { fetch, requests } = server()
    const signed: typeof globalThis.fetch = (input, init) => {
      const url = new URL(String(input))
      expect(url.search).toBe('?sig=1')
      return fetch(input, init)
    }
    const scene = await openSentinel2StacScene(
      await item(),
      options(signed, { sign: async (href) => `${href}?sig=1` }),
    )
    try {
      expect(scene.reader.id).toBe('purejsimage/geo/sentinel2-stac')
      expect(scene.datasets.map((d) => d.id).sort()).toEqual([
        'B02',
        'B03',
        'B04',
        'B08',
        'SCL_20m',
      ])
      expect([...new Set(requests)].sort()).toEqual([
        '/SCL.tif',
        '/blue.tif',
        '/green.tif',
        '/nir.tif',
        '/red.tif',
      ])
      const region = { x: 13, y: 15, width: 7, height: 5 }
      const result = await analyzeSatelliteRegion(scene, {
        region,
        products: ['cloud-mask', 'ndvi', 'ndwi', 'true-color', 'false-color'],
        maskClouds: true,
      })
      expect(result.pixelToWorld).toEqual([10, 0, 500110, 0, -10, 4199850])
      expect(result.spatialReference.code).toBe(32610)
      const [mask, ndvi, ndwi, color, infrared] = result.layers
      if (!mask || !ndvi || !ndwi || !color || !infrared) throw Error('Missing products')
      for (let j = 0; j < region.height; j++)
        for (let i = 0; i < region.width; i++) {
          const k = j * region.width + i,
            x = region.x + i,
            y = region.y + j
          const code = maskCode(x, y)
          const blue = reflectance('blue', x, y),
            green = reflectance('green', x, y),
            red = reflectance('red', x, y),
            nir = reflectance('nir', x, y)
          const value = (v: number) => (code ? NaN : Math.fround(v))
          expect(mask.data[k]).toBe(code)
          expect(ndvi.data[k]).toBe(value((nir - red) / (nir + red)))
          expect(ndwi.data[k]).toBe(value((green - nir) / (green + nir)))
          expect([...color.data.slice(3 * k, 3 * k + 3)]).toEqual([red, green, blue].map(value))
          expect([...infrared.data.slice(3 * k, 3 * k + 3)]).toEqual([nir, red, green].map(value))
        }
      expect(mask.data).toContain(0)
      expect(mask.data).toContain(1)
    } finally {
      await scene.close?.()
    }
  })

  it('opens only the assets the selected products need', async () => {
    const ndvi = server()
    const scene = await openSentinel2StacScene(
      await item(),
      options(ndvi.fetch, { products: ['ndvi'] }),
    )
    expect([...new Set(ndvi.requests)].sort()).toEqual(['/nir.tif', '/red.tif'])
    const region = { x: 0, y: 0, width: 2, height: 1 }
    const result = await analyzeSatelliteRegion(scene, { region, products: ['ndvi'] })
    const red = reflectance('red', 1, 0),
      nir = reflectance('nir', 1, 0)
    expect(result.layers[0]?.data).toEqual(Float32Array.of(NaN, (nir - red) / (nir + red)))
    await expect(
      analyzeSatelliteRegion(scene, { region, products: ['ndvi'], maskClouds: true }),
    ).rejects.toThrow('SCL_20m')
    await scene.close?.()

    const mask = server()
    const classes = await openSentinel2StacScene(
      await item(),
      options(mask.fetch, { products: ['cloud-mask'] }),
    )
    expect([...new Set(mask.requests)].sort()).toEqual(['/SCL.tif', '/red.tif'])
    const window = { x: 3, y: 1, width: 3, height: 2 }
    const codes = await analyzeSatelliteRegion(classes, {
      region: window,
      products: ['cloud-mask'],
    })
    expect([...(codes.layers[0]?.data ?? [])]).toEqual(
      [3, 4, 5, 3, 4, 5].map((x, i) => maskCode(x, i < 3 ? 1 : 2)),
    )
    await classes.close?.()
  })

  it('rejects missing or contradictory STAC metadata before any asset request', async () => {
    const uint16 = { nodata: 0, data_type: 'uint16' }
    for (const [change, message] of [
      [{ red: { 'raster:bands': [uint16] } }, 'scale or offset'],
      [{ nir: { 'raster:bands': [{ ...uint16, scale: 0.0001 }] } }, 'scale or offset'],
      [{ green: { 'raster:bands': [{ ...uint16, scale: 0, offset: 0 }] } }, 'scale or offset'],
      [{ red: { 'raster:bands': undefined } }, 'raster:bands'],
      [{ red: { 'raster:bands': [{ ...uint16, nodata: 1, scale: 1, offset: 0 }] } }, 'nodata 0'],
      [
        { red: { 'raster:bands': [{ nodata: 0, data_type: 'uint8', scale: 1, offset: 0 }] } },
        'nodata 0',
      ],
      [{ scl: { 'raster:bands': [{ nodata: 0, data_type: 'uint8', scale: 0.5 }] } }, 'unscaled'],
      [{ blue: undefined }, 'Missing STAC asset blue'],
      [{ nir: { href: `${origin}/red.tif` } }, 'share a file'],
    ] as const) {
      const { fetch, requests } = server()
      await expect(openSentinel2StacScene(await item(change), options(fetch))).rejects.toThrow(
        message,
      )
      expect(requests).toEqual([])
    }
    const { fetch, requests } = server()
    await expect(
      openSentinel2StacScene(await item({}, 'landsat-c2-l2'), options(fetch)),
    ).rejects.toThrow('sentinel-2-c1-l2a')
    // The older collection must state that its values already include the offset.
    for (const properties of [{}, { 'earthsearch:boa_offset_applied': false }])
      await expect(
        openSentinel2StacScene(await item({}, 'sentinel-2-l2a', properties), options(fetch)),
      ).rejects.toThrow('earthsearch:boa_offset_applied')
    await expect(
      openSentinel2StacScene(await item(), options(fetch, { products: ['surface-temperature'] })),
    ).rejects.toThrow('temperature')
    await expect(
      openSentinel2StacScene(await item(), options(fetch, { openSignal: AbortSignal.abort() })),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(requests).toEqual([])
  })

  it('applies the offset once to sentinel-2-l2a values that already include it', async () => {
    // Earth Search's older collection stores each value with the offset applied but still
    // declares the offset. A live read of S2B_10SEG_20240627_0_L2A against its C1 copy
    // returned red and near infrared values exactly 1000 lower, with offset -0.1 declared.
    const shifted = (key: keyof typeof dn) => {
      const [scale, offset] = coefficients[key]
      return band(key, {
        sample: (x, y) => {
          const v = sample(key)(x, y)
          return v && v + Math.round(offset / scale)
        },
      })
    }
    const region = { x: 0, y: 0, width: 6, height: 4 }
    const read = async (
      files: Record<string, Uint8Array>,
      collection: string,
      properties?: Fields,
    ) => {
      const { fetch } = server(files)
      const scene = await openSentinel2StacScene(
        await item({}, collection, properties),
        options(fetch, { products: ['ndvi', 'ndwi'] }),
      )
      try {
        const result = await analyzeSatelliteRegion(scene, { region, products: ['ndvi', 'ndwi'] })
        return result.layers.map((layer) => [...layer.data])
      } finally {
        await scene.close?.()
      }
    }
    const c1 = await read({}, 'sentinel-2-c1-l2a')
    const older = await read(
      {
        '/green.tif': shifted('green'),
        '/red.tif': shifted('red'),
        '/nir.tif': shifted('nir'),
      },
      'sentinel-2-l2a',
      { 'earthsearch:boa_offset_applied': true },
    )
    const red = reflectance('red', 1, 0),
      nir = reflectance('nir', 1, 0)
    expect(c1[0]?.[1]).toBe(Math.fround((nir - red) / (nir + red)))
    expect(older.length).toBe(2)
    for (const [layer, values] of older.entries())
      for (const [i, v] of values.entries()) {
        const expected = c1[layer]?.[i] ?? 0
        if (Number.isNaN(expected)) expect(v).toBeNaN()
        else expect(v).toBeCloseTo(expected, 6)
      }
  })

  it('rejects files that disagree with their STAC metadata', async () => {
    for (const files of [
      { '/red.tif': band('red', { bits: 8, sample: () => 7 }) },
      { '/nir.tif': band('nir', { noData: 5 }) },
      { '/SCL.tif': sceneClasses({ bits: 16 }) },
    ]) {
      const { fetch } = server(files)
      await expect(openSentinel2StacScene(await item(), options(fetch))).rejects.toThrow(
        'disagrees',
      )
    }
  })

  it('rejects 10 m bands or scene classes on another grid', async () => {
    const region = { x: 1, y: 1, width: 2, height: 2 }
    for (const files of [
      { '/nir.tif': band('nir', { transform: [10, 0, 499990, 0, -10, 4200000] }) },
      { '/green.tif': band('green', { epsg: 32611 }) },
      { '/blue.tif': band('blue', { width: 39 }) },
      { '/SCL.tif': sceneClasses({ transform: [20, 0, 499990, 0, -20, 4200000] }) },
      { '/SCL.tif': sceneClasses({ width: 40, height: 36, transform: ten }) },
    ]) {
      const { fetch } = server(files)
      const scene = await openSentinel2StacScene(await item(), options(fetch))
      try {
        await expect(
          analyzeSatelliteRegion(scene, {
            region,
            products: ['ndvi', 'true-color'],
            maskClouds: true,
          }),
        ).rejects.toThrow('registered grid')
      } finally {
        await scene.close?.()
      }
    }
  })
})
