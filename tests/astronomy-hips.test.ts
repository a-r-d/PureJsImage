import { describe, expect, it } from 'vitest'
import {
  healpixCenter,
  hipsTilePath,
  openHips,
  parseHipsProperties,
  projectHips,
  selectHipsOrder,
} from '../src/scientific/astronomy/healpix.ts'
import { createCelestialWcs } from '../src/scientific/astronomy/wcs.ts'
import { encodeFits } from '../src/scientific/formats/fits-writer.ts'

const properties = `# tiny all-sky image survey
hips_order = 3
hips_version = 1.4
hips_tile_width = 2
hips_tile_format = fits png jpeg
hips_frame = equatorial
dataproduct_type = image
hips_service_url = https://other.invalid
`

const base = 'https://example.org/dss'
const grid = (cell: number) => {
  const { lon, lat } = healpixCenter(2, cell)
  const cards = Object.entries({
    CTYPE1: 'RA---TAN',
    CTYPE2: 'DEC--TAN',
    CRVAL1: lon,
    CRVAL2: lat,
    CRPIX1: 1,
    CRPIX2: 1,
  }).map(([keyword, value]) => ({ keyword, value }))
  return { width: 1, height: 1, wcs: createCelestialWcs({ cards }) }
}
describe('HiPS image access', () => {
  it('selects an order and rejects ambiguous, unsupported and excessive inputs', () => {
    const p = parseHipsProperties(properties)
    expect(selectHipsOrder(p, 30)).toBe(0)
    expect(selectHipsOrder(p, 10)).toBe(2)
    expect(selectHipsOrder(p, 0.0001)).toBe(3)
    expect(hipsTilePath(6, 10302, 'jpeg')).toEqual('Norder6/Dir10000/Npix10302.jpg')
    expect(() => hipsTilePath(6, 50_000, 'png')).toThrow()
    for (const bad of [
      `${properties}hips_frame = galactic`,
      properties.replace('equatorial', 'ecliptic'),
      properties.replace('width = 2', 'width = 3'),
      properties.replace('order = 3', 'order = 29'),
      properties.replace('image', 'catalog').replace('= image', '= cube'),
    ])
      expect(() => parseHipsProperties(bad)).toThrow()
  })
  it('follows IVOA figure 4 for bottom-up FITS and top-down PNG', async () => {
    const file = await encodeFits({
      dimensions: [2, 2],
      values: new Float64Array([11.25, 12.25, 13.25, NaN]),
    })
    const survey = await openHips(base, {
      fetch: async (url) => new Response(url.endsWith('properties') ? properties : file),
    })
    const decode = async () => ({
      width: 2,
      height: 2,
      data: new Uint8Array([13, 0, 0, 255, 14, 0, 0, 0, 11, 0, 0, 255, 12, 0, 0, 255]),
    })
    const expected = [13, 11, NaN, 12]
    for (let i = 0; i < 4; i++) {
      const sky = grid(i)
      const value = expected[i] ?? NaN
      for await (const view of projectHips(survey, sky, { format: 'fits', order: 0 })) {
        expect(view.data[0]).toBe(value + 0.25)
        expect(view.mask[0]).toBe(Number(Number.isFinite(value)))
      }
      for await (const view of projectHips(survey, sky, { format: 'png', decode, order: 0 })) {
        expect(view.data[0]).toBe(Number.isFinite(value) ? value : 14)
        expect(view.mask[0]).toBe(Number(Number.isFinite(value)))
      }
    }
  })
  it('fetches only requested local paths, handles gaps and progressively replaces the view', async () => {
    const urls: string[] = []
    const survey = await openHips(base, {
      fetch: async (url) => {
        urls.push(url)
        if (url.endsWith('properties')) return new Response(properties)
        if (url.includes('Norder1')) return new Response(null, { status: 404 })
        return new Response(new Uint8Array([1]))
      },
    })
    const decode = async () => ({ width: 2, height: 2, data: new Uint8Array(16).fill(255) })
    const sky = { ...grid(5), width: 2 }
    const views = []
    for await (const view of projectHips(survey, sky, {
      format: 'jpeg',
      decode,
      order: 2,
      fromOrder: 0,
    }))
      views.push([view.order, view.tilesRead, view.mask[0]])
    expect(views[0]).toEqual([0, 1, 1])
    expect(views[1]).toEqual([1, 0, 0])
    expect(views[2]?.[2]).toBe(1)
    expect(urls[1]).toBe(`${base}/Norder0/Dir0/Npix1.jpg`)
    expect(urls.every((url) => url.startsWith(base))).toBe(true)
    await expect(
      projectHips(survey, sky, {
        format: 'jpeg',
        decode,
        order: 2,
        signal: AbortSignal.abort(),
      }).next(),
    ).rejects.toThrow()
    await expect(
      projectHips(survey, sky, { format: 'jpeg', decode, order: 2, maxPixels: 1 }).next(),
    ).rejects.toThrow()
    await expect(
      projectHips(
        survey,
        { ...sky, width: 90 },
        { format: 'jpeg', decode, order: 2, maxTiles: 1 },
      ).next(),
    ).rejects.toThrow()
  })
  it('limits streamed bytes before decode and rejects inconsistent tile shapes', async () => {
    const survey = await openHips(base, {
      maxTileBytes: 4,
      fetch: async (url) =>
        new Response(url.endsWith('properties') ? properties : new Uint8Array(5)),
    })
    await expect(survey.tile(0, 0, 'png')).rejects.toThrow('byte limit')
    await expect(survey.tile(4, 0, 'png')).rejects.toThrow()
    await expect(openHips('file:///tmp/test')).rejects.toThrow()
    const ok = await openHips(base, {
      fetch: async (url) => new Response(url.endsWith('properties') ? properties : 'tiny'),
    })
    await expect(
      projectHips(ok, grid(0), {
        format: 'png',
        order: 0,
        decode: async () => ({ width: 1, height: 1, data: new Uint8Array(4) }),
      }).next(),
    ).rejects.toThrow('dimensions')
  })
})
