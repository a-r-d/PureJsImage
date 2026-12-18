import { describe, expect, it } from 'vitest'
import {
  analyzeSatelliteRegion,
  type GeoRasterDataset,
  type GeoRasterDocument,
  renderSatelliteLayer,
} from '../src/geo/index.ts'
import { landsatReader } from '../src/geo/readers/landsat.ts'
import { sentinel2Reader } from '../src/geo/readers/sentinel2.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import { missions } from './helpers/optical.ts'

const region = { x: 63, y: 63, width: 5, height: 3 }
const s2 = async () =>
  sentinel2Reader.open(await createScientificPathContext('tests/fixtures/optical/MTD_MSIL2A.xml'))
function wrap(
  doc: GeoRasterDocument,
  change: (ds: GeoRasterDataset, id: string) => GeoRasterDataset,
): GeoRasterDocument {
  return {
    ...doc,
    async openDataset(id, options) {
      return change(await doc.openDataset(id, options), id)
    },
  }
}

describe('satellite analysis', () => {
  it('shares bands and aligns odd SCL windows across tile boundaries', async () => {
    const doc = await s2()
    const requests: string[] = []
    const source = wrap(doc, (ds, id) => {
      requests.push(id)
      return ds
    })
    const result = await analyzeSatelliteRegion(source, {
      region,
      products: ['cloud-mask', 'false-color', 'ndvi', 'ndwi', 'true-color'],
      maskClouds: true,
    })
    expect(requests.sort()).toEqual(['B02', 'B03', 'B04', 'B08', 'SCL_20m'])
    expect(result.pixelToWorld).toEqual([10, 0, 500630, 0, -10, 4199370])
    expect(result.pixelRegistration).toBe('pixel-is-area')
    expect(result.spatialReference.code).toBe(32610)
    const [mask, infrared, ndvi, ndwi, color] = result.layers
    if (!mask || !infrared || !ndvi || !ndwi || !color) throw Error('Missing products')
    for (let j = 0; j < region.height; j++)
      for (let i = 0; i < region.width; i++) {
        const k = j * region.width + i,
          x = region.x + i,
          y = region.y + j
        const code = (Math.floor(y / 2) * 90 + Math.floor(x / 2)) % 12
        const expected = code < 2 ? 255 : [3, 8, 9, 10].includes(code) ? 1 : 0
        expect(mask.data[k]).toBe(expected)
        const b = 37 * x + 61 * y - 1000
        const [blue, green, red, nir] = [1200 + b, 1800 + b, 2400 + b, 4800 + b] as const
        const value = (v: number) => (expected ? NaN : Math.fround(v))
        expect(ndvi.data[k]).toBe(value((nir - red) / (nir + red)))
        expect(ndwi.data[k]).toBe(value((green - nir) / (green + nir)))
        expect(Array.from(color.data.slice(3 * k, 3 * k + 3))).toEqual(
          [red, green, blue].map((v) => value(v / 10000)),
        )
        expect(Array.from(infrared.data.slice(3 * k, 3 * k + 3))).toEqual(
          [nir, red, green].map((v) => value(v / 10000)),
        )
      }
    expect(mask.data).toContain(0)
    expect(mask.data).toContain(1)
  })
  it('keeps raw zero invalid, calibrated zero valid and zero denominators missing', async () => {
    const doc = await s2()
    const source = wrap(doc, (ds, id) => ({
      ...ds,
      createView(selection) {
        const view = ds.createView(selection)
        return {
          ...view,
          async *readPixelRegion(request) {
            for await (const tile of view.readPixelRegion(request)) {
              yield {
                ...tile,
                data: Uint16Array.from(
                  id === 'B04' ? [0, 1000, 700, 800] : [1100, 1200, 1300, 1300],
                ),
              }
            }
          },
        }
      },
    }))
    const result = await analyzeSatelliteRegion(source, {
      region: { x: 0, y: 0, width: 4, height: 1 },
      products: ['ndvi'],
    })
    expect(result.layers[0]?.data).toEqual(Float32Array.of(NaN, 1, NaN, 5))
  })
  it('uses MTL offsets without requiring optional quality for unscreened windows', async () => {
    const mission = missions.find((m) => m.reader === landsatReader)
    if (!mission) throw Error('Missing mission')
    const doc = await landsatReader.open(
      await createScientificPathContext(`tests/fixtures/optical/${mission.primary}`),
    )
    try {
      const region = { x: 15, y: 15, width: 4, height: 2 }
      const result = await analyzeSatelliteRegion(doc, { region, products: ['ndvi'] })
      const red = (2400 + 15 * 98) * 0.0000275 - 0.2,
        nir = (3000 + 15 * 98) * 0.0000275 - 0.2
      expect(result.layers[0]?.data[0]).toBe(Math.fround((nir - red) / (nir + red)))
      await expect(
        analyzeSatelliteRegion(doc, { region, products: ['ndvi'], maskClouds: true }),
      ).rejects.toThrow('QA_PIXEL')
      await expect(
        analyzeSatelliteRegion(doc, { region, products: ['surface-temperature'] }),
      ).rejects.toThrow('ST_B10')
    } finally {
      await doc.close?.()
    }
  })
  it('rejects inconsistent grids, prior calibration and unknown thermal measurements', async () => {
    const doc = await s2()
    const shifted = wrap(doc, (ds, id) =>
      id === 'SCL_20m'
        ? {
            ...ds,
            descriptor: {
              ...ds.descriptor,
              grid: { ...ds.descriptor.grid, pixelToWorld: [20, 0, 500001, 0, -20, 4200000] },
            },
          }
        : ds,
    )
    await expect(
      analyzeSatelliteRegion(shifted, { region, products: ['ndvi'], maskClouds: true }),
    ).rejects.toThrow('registered grid')
    await expect(
      analyzeSatelliteRegion(
        { ...doc, metadata: { calibrationApplied: true } },
        { region, products: ['ndvi'] },
      ),
    ).rejects.toThrow('unscaled')
    await expect(
      analyzeSatelliteRegion(doc, { region, products: ['surface-temperature'] }),
    ).rejects.toThrow('temperature')
  })
  it('checks bounds, cancellation and selections before any input read', async () => {
    const doc = wrap(await s2(), () => {
      throw Error('Unexpected read')
    })
    await expect(
      analyzeSatelliteRegion(doc, { region, signal: AbortSignal.abort(), products: ['ndvi'] }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await expect(
      analyzeSatelliteRegion(doc, {
        region: { ...region, width: 1025, height: 1024 },
        products: ['ndvi'],
      }),
    ).rejects.toThrow('1,048,576')
    await expect(
      analyzeSatelliteRegion(doc, { region, products: ['ndvi', 'ndvi'] }),
    ).rejects.toThrow('Duplicate')
    await expect(
      analyzeSatelliteRegion(doc, { region: { ...region, x: -1 }, products: ['ndvi'] }),
    ).rejects.toThrow('invalid')
  })
  it.each(['overlap', 'gap', 'abort'])('releases every tile on %s', async (mode) => {
    const doc = await s2()
    const controller = new AbortController()
    let released = 0
    const source = wrap(doc, (ds) => ({
      ...ds,
      createView(selection) {
        const view = ds.createView(selection)
        return {
          ...view,
          async *readPixelRegion(request) {
            for await (const tile of view.readPixelRegion(request)) {
              const altered = {
                ...tile,
                width: tile.width - 1,
                release() {
                  released++
                  tile.release()
                },
              }
              if (mode === 'abort') controller.abort()
              yield altered
              if (mode === 'overlap')
                yield {
                  ...altered,
                  release() {
                    released++
                  },
                }
            }
          },
        }
      },
    }))
    const read = analyzeSatelliteRegion(source, {
      region: { x: 1, y: 0, width: 5, height: 2 },
      signal: controller.signal,
      products: ['ndwi'],
    })
    await expect(read).rejects.toThrow(
      mode === 'abort' ? /abort/i : mode === 'overlap' ? /Overlapping/ : /Incomplete/,
    )
    expect(released).toBe(mode === 'overlap' ? 2 : 1)
  })
  it('stretches only display values and honors missing samples and valid zero', () => {
    const layer = {
      product: 'true-color',
      unit: 'reflectance',
      data: Float32Array.of(-1, 0.5, 2, 1, NaN, 0),
    } as const
    expect([...renderSatelliteLayer(layer, [0, 1])]).toEqual([0, 128, 255, 255, 0, 0, 0, 0])
    expect([...layer.data]).toEqual([-1, 0.5, 2, 1, NaN, 0])
    expect(() => renderSatelliteLayer(layer, [1, 1])).toThrow('range')
    expect([
      ...renderSatelliteLayer({
        product: 'cloud-mask',
        unit: 'code',
        data: Uint8Array.of(0, 1, 255),
      }),
    ]).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0])
    expect(() =>
      renderSatelliteLayer({ product: 'cloud-mask', unit: 'code', data: Uint8Array.of(2) }),
    ).toThrow('mask code')
  })
})
