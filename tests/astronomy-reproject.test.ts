import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { type AstroRegion, astroPlane } from '../src/scientific/astronomy/frame.ts'
import { mosaicSky, reprojectSky } from '../src/scientific/astronomy/reproject.ts'
import { createCelestialWcs } from '../src/scientific/astronomy/wcs.ts'
import { openFits } from '../src/scientific/formats/fits.ts'

const grid = (overrides: Record<string, number | string> = {}) =>
  createCelestialWcs({
    cards: Object.entries({
      CTYPE1: 'RA---TAN',
      CTYPE2: 'DEC--TAN',
      CRPIX1: 1,
      CRPIX2: 1,
      CRVAL1: 0,
      CRVAL2: 0,
      CD1_1: -1,
      CD2_2: 1,
      ...overrides,
    }).map(([keyword, value]) => ({ keyword, value })),
  })

const close = (got: Float64Array, reference: readonly number[], tolerance: number) => {
  expect(got.length).toBe(reference.length)
  for (const [i, value] of reference.entries()) {
    if (Number.isNaN(value)) expect(got[i], `pixel ${i}`).toBeNaN()
    else expect(Math.abs((got[i] ?? NaN) - value), `pixel ${i}`).toBeLessThan(tolerance)
  }
}

describe('celestial reprojection', () => {
  // astropy 8.0.3 / reproject 0.21.0. Regenerate with docs/astronomy-reprojection.md.
  it('agrees with reproject_interp and reproject_exact across RA=0 on skewed grids', async () => {
    const source = {
      width: 4,
      height: 3,
      data: Int32Array.of(1, 2, 4, 8, 3, -5, 7, 9, 5, 11, -13, 17),
    }
    const wcs = grid({
      CRPIX1: 2.25,
      CRPIX2: 1.9,
      CRVAL1: 359.4,
      CRVAL2: 80.5,
      CD1_1: -1.1,
      CD1_2: 0.12,
      CD2_1: 0.04,
      CD2_2: 0.92,
    })
    const target = {
      width: 4,
      height: 4,
      wcs: grid({
        CRPIX1: 2.1,
        CRPIX2: 2.3,
        CRVAL1: 0.5,
        CRVAL2: 80.1,
        CD1_1: -0.97,
        CD1_2: -0.41,
        CD2_1: -0.35,
        CD2_2: 1.22,
      }),
    }
    const observation = { source, wcs }
    const interp = await reprojectSky(observation, target)
    close(
      interp.data,
      [
        NaN,
        NaN,
        NaN,
        NaN,
        2.1366710402565383,
        1.1158381616092148,
        3.233432808194306,
        NaN,
        6.743344374524089,
        0.737492515433751,
        7.275415241057419,
        8.493820776023904,
        NaN,
        NaN,
        7.577609559066349,
        NaN,
      ],
      1e-10,
    )
    expect(Array.from(interp.mask)).toEqual([0, 0, 0, 0, 1, 1, 1, 0, 1, 1, 1, 1, 0, 0, 1, 0])
    const surface = await reprojectSky(observation, target, { method: 'area' })
    close(
      surface.data,
      [
        1,
        1,
        NaN,
        NaN,
        1.9670877350101719,
        0.2660199873918756,
        3.365882069620598,
        6.086667382646045,
        6.217607502045044,
        -0.5390723540827728,
        4.812040019218505,
        8.341883473072112,
        11,
        -8.205722981283474,
        6.646783347788604,
        14.71972399063567,
      ],
      1e-8,
    )
    close(
      surface.footprint,
      [
        0.162306603762609, 0.03647548300331809, 0, 0, 0.9448564399629265, 0.9517793640163673,
        0.6512176043249861, 0.31414674072320825, 0.9542206183517593, 0.9999999999978015,
        0.9999999999989004, 0.9709276781480911, 0.03869565224808434, 0.3303268153800969,
        0.6675552522415693, 0.4585624005988424,
      ],
      1e-9,
    )
    const flux = await reprojectSky(observation, target, {
      method: 'area',
      quantity: 'integrated-flux',
    })
    close(
      flux.data,
      [
        0.21164394953652146,
        0.047589214401437416,
        NaN,
        NaN,
        2.4261846562419263,
        0.3310685423295232,
        2.8607806258460378,
        2.494828821445776,
        7.741309399210453,
        -0.7029218568066598,
        6.278369288812527,
        10.566708454707193,
        0.5541830503425232,
        -3.532085438308993,
        5.792031933241084,
        8.79151573762125,
      ],
      1e-8,
    )
    expect(flux.footprint).toEqual(surface.footprint)
  })

  it.each([1.8, 0.00001])(
    'conserves signed integrated flux across rotations, masks and scale changes at %s deg',
    async (scale) => {
      const centre = { CRVAL1: 301, CRVAL2: -87 }
      const source = {
        width: 4,
        height: 3,
        data: Float64Array.of(-1, 3, 4, NaN, 100, 2.25, 9, 7, -9, 8, 4, 1),
        mask: Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1),
      }
      const wcs = grid({ ...centre, CRPIX1: 2.5, CRPIX2: 2, CD1_1: -scale, CD2_2: scale })
      const target = {
        width: 16,
        height: 16,
        wcs: grid({
          ...centre,
          CRPIX1: 8.25,
          CRPIX2: 8.7,
          CD1_1: -0.4 * scale,
          CD1_2: 0.3 * scale,
          CD2_1: 0.3 * scale,
          CD2_2: 0.4 * scale,
        }),
      }
      const flux = await reprojectSky({ source, wcs }, target, {
        method: 'area',
        quantity: 'integrated-flux',
      })
      const total = flux.data.reduce((sum, v, i) => (flux.mask[i] ? sum + v : sum), 0)
      expect(total).toBeCloseTo(28.25, 10)
    },
  )

  it('reprojects a selected real Hubble cube plane without decoding other bands or the full image', async () => {
    const file = await openFits(readFileSync('docs-astro/public/fixtures/astronomy/galaxy.fits'))
    const image = await file.openImage(0)
    const wcs = createCelestialWcs(image.hdu)
    const source = astroPlane(image, { fixedIndices: [{ axisId: 'z', index: 1 }] })
    const target = { width: source.width, height: source.height, wcs }
    const region = { x: 150, y: 243, width: 71, height: 5 }
    const before = file.sourceBytesRead
    const projected = await reprojectSky({ source, wcs }, target, {
      method: 'area',
      quantity: 'integrated-flux',
      region,
      limits: { maxSourcePixels: 32 },
    })
    expect(file.sourceBytesRead - before).toBe(region.width * region.height * 2)
    const reference = await source.read(region)
    expect(projected.data).toEqual(reference.data)
    expect(projected.footprint.every((v) => v === 1)).toBe(true)
  })

  it('preserves exact mask boundaries across two independently parsed TAN headers', async () => {
    const cards = {
      CRPIX1: 2.5,
      CRPIX2: 2,
      CRVAL1: 301,
      CRVAL2: -87,
      CD1_1: -0.00001,
      CD2_2: 0.00001,
    }
    const source = {
      width: 4,
      height: 3,
      data: Float64Array.of(-1, 3, 4, NaN, 100, 2.25, 9, 7, -9, 8, 4, 1),
      mask: Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1),
    }
    const target = { width: 4, height: 3, wcs: grid(cards) }
    for (const method of ['nearest', 'bilinear', 'bicubic', 'area'] as const) {
      const sky = await reprojectSky({ source, wcs: grid(cards) }, target, { method })
      expect(sky.data).toEqual(Float64Array.of(-1, 3, 4, NaN, NaN, 2.25, 9, 7, -9, 8, 4, 1))
      expect(sky.footprint).toEqual(Float64Array.of(1, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1))
    }
  })

  it.each(['SIN', 'CAR', 'AIT', 'ZEA', 'MOL', 'SFL', 'TAN-SIP', 'TPV'])(
    'preserves exact centers on independently parsed %s grids',
    async (projection) => {
      const make = () =>
        grid({
          CTYPE1: `RA---${projection}`,
          CTYPE2: `DEC--${projection}`,
          CRVAL1: 15,
          CRVAL2: 25,
          CRPIX1: 2,
          CRPIX2: 2,
          CD1_1: -0.001,
          CD2_2: 0.001,
          ...(projection === 'TAN-SIP' ? { A_ORDER: 2, B_ORDER: 2, A_2_0: 0.001 } : {}),
          ...(projection === 'TPV' ? { PV1_4: 0.001 } : {}),
        })
      const source = {
        width: 3,
        height: 3,
        data: Float64Array.of(10, 20, 30, 40, NaN, 60, 70, 80, 90),
      }
      for (const method of ['bilinear', 'bicubic'] as const) {
        const result = await reprojectSky(
          { source, wcs: make() },
          { width: 3, height: 3, wcs: make() },
          { method },
        )
        expect(result.data).toEqual(source.data)
        expect(result.mask).toEqual(Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1))
        expect(result.footprint).toEqual(Float64Array.from(result.mask))
      }
    },
  )

  it('preserves masked samples when equivalent SIP cards appear in different orders', async () => {
    const cards = {
      CTYPE1: 'RA---TAN-SIP',
      CTYPE2: 'DEC--TAN-SIP',
      A_ORDER: 2,
      B_ORDER: 2,
      CRVAL1: 15,
      CRVAL2: 25,
      CRPIX1: 2,
      CRPIX2: 2,
      CD1_1: -0.001,
      CD2_2: 0.001,
    }
    const source = { width: 3, height: 3, data: Float64Array.of(0, 1, 2, 3, NaN, 5, 6, 7, 8) }
    const wcs = grid({ ...cards, A_1_1: 0.01, A_2_0: 0.002 })
    const target = grid({ ...cards, A_2_0: 0.002, A_1_1: 0.01 })
    const result = await reprojectSky({ source, wcs }, { width: 3, height: 3, wcs: target })
    expect(result.data).toEqual(source.data)
    expect(result.mask[4]).toBe(0)
  })

  it('keeps SIN domain gaps and genuine small translations on similar sky grids', async () => {
    const source = { width: 2, height: 1, data: Float64Array.of(0, 1) }
    const sin = { CTYPE1: 'RA---SIN', CTYPE2: 'DEC--SIN', CD1_1: 60 }
    const result = await reprojectSky(
      { source, wcs: grid(sin) },
      { width: 2, height: 1, wcs: grid(sin) },
    )
    expect(result.mask).toEqual(Uint8Array.of(1, 0))
    const shifted = await reprojectSky(
      { source, wcs: grid(sin) },
      { width: 1, height: 1, wcs: grid({ ...sin, CRPIX1: 1 - 1e-10 }) },
    )
    expect(shifted.data[0]).toBeCloseTo(1e-10, 14)
  })

  it('keeps valid bilinear weights and requires complete cubic support', async () => {
    const wcs = grid()
    const source = {
      width: 4,
      height: 4,
      data: Float64Array.from({ length: 16 }, (_, i) => (i % 4) ** 2 + Math.floor(i / 4) ** 2),
    }
    const target = { width: 1, height: 1, wcs: grid({ CRPIX1: -0.5, CRPIX2: -0.25 }) }
    const result = await reprojectSky({ source, wcs }, target, { method: 'bicubic' })
    expect(result.data[0]).toBeCloseTo(1.5 ** 2 + 1.25 ** 2, 10)
    const mask = new Uint8Array(16).fill(1)
    mask[5] = 0
    const observation = { source: { ...source, mask }, wcs }
    const missing = await reprojectSky(observation, target, { method: 'bicubic' })
    expect(missing.mask[0]).toBe(0)
    expect(missing.footprint[0]).toBe(0)
    const partial = await reprojectSky(observation, target)
    expect(partial.data[0]).toBeCloseTo((5 * 3 + 5 + 8) / 5, 11)
    expect(partial.footprint[0]).toBeCloseTo(5 / 8, 11)
  })

  it('weights overlapping fields by valid support and exposure weight', async () => {
    const wcs = grid()
    const a = { width: 3, height: 1, data: Int16Array.of(3, -4, 9), mask: Uint8Array.of(1, 1, 0) }
    const b = { width: 2, height: 1, data: Float32Array.of(4, 8) }
    const target = { width: 4, height: 1, wcs }
    const mosaic = await mosaicSky(
      [
        { source: a, wcs },
        { source: b, wcs: grid({ CRPIX1: 0 }), weight: 3 },
      ],
      target,
      { method: 'nearest' },
    )
    expect(Array.from(mosaic.data)).toEqual([3, 2, 8, NaN])
    expect(Array.from(mosaic.mask)).toEqual([1, 1, 1, 0])
    expect(Array.from(mosaic.weights)).toEqual([1, 4, 3, 0])
    expect(Array.from(mosaic.footprint)).toEqual([1, 2, 1, 0])
    const partial = await mosaicSky(
      [
        { source: a, wcs },
        { source: b, wcs: grid({ CRPIX1: 0.5 }), weight: 3 },
      ],
      target,
      { method: 'area' },
    )
    expect(partial.footprint[0]).toBeCloseTo(1.5, 11)
    expect(partial.weights[0]).toBeCloseTo(2.5, 11)
    expect(partial.data[0]).toBeCloseTo(3.6, 11)
  })

  it('converts Galactic to ICRS and masks projection-domain gaps', async () => {
    const source = { width: 1, height: 1, data: Float64Array.of(Math.PI) }
    const wcs = grid({
      CRVAL1: 266.4049882865447,
      CRVAL2: -28.93617776179147,
      CD1_1: -0.001,
      CD2_2: 0.001,
    })
    const target = { width: 1, height: 1, wcs: grid({ CTYPE1: 'GLON-TAN', CTYPE2: 'GLAT-TAN' }) }
    expect((await reprojectSky({ source, wcs }, target)).data[0]).toBe(Math.PI)
    const outside = await reprojectSky(
      { source, wcs: grid({ CRVAL1: 180 }) },
      { ...target, wcs: grid() },
    )
    expect(outside.mask[0]).toBe(0)
    expect(outside.data[0]).toBeNaN()
  })

  it('enforces source and output budgets, cancellation, and measurement assumptions', async () => {
    const wcs = grid()
    const read = vi.fn(async ({ width, height }: AstroRegion) => ({
      width,
      height,
      data: new Float32Array(width * height),
    }))
    const source = { width: 16, height: 16, read }
    const target = { width: 16, height: 16, wcs }
    const observation = { source, wcs }
    await expect(
      reprojectSky(observation, target, { limits: { maxOutputBytes: 4351 } }),
    ).rejects.toThrow(/maxOutputBytes/)
    await expect(
      reprojectSky(observation, target, { limits: { maxWorkingBytes: 100 } }),
    ).rejects.toThrow(/maxWorkingBytes/)
    await expect(
      reprojectSky(
        observation,
        { ...target, wcs: grid({ CD1_1: -3, CD2_2: 3 }) },
        { method: 'area', limits: { maxSourcePixels: 1 } },
      ),
    ).rejects.toThrow(/source window/)
    await expect(
      reprojectSky(observation, target, { signal: AbortSignal.abort() }),
    ).rejects.toThrow()
    await expect(
      reprojectSky(observation, target, { quantity: 'integrated-flux' }),
    ).rejects.toThrow(/Integrated/)
    await expect(
      reprojectSky(
        observation,
        { ...target, wcs: grid({ CTYPE1: 'RA---SIN', CTYPE2: 'DEC--SIN' }) },
        { method: 'area' },
      ),
    ).rejects.toThrow(/undistorted TAN/)
    await expect(
      mosaicSky([observation], target, { method: 'area', quantity: 'integrated-flux' }),
    ).rejects.toThrow(/Integrated/)
    await expect(mosaicSky([{ ...observation, weight: 0 }], target)).rejects.toThrow(/weight/)
    await expect(mosaicSky([], target)).rejects.toThrow(/At least one/)
    expect(read).not.toHaveBeenCalled()
    const controller = new AbortController()
    read.mockImplementationOnce(async ({ width, height }) => {
      controller.abort()
      return { width, height, data: new Float32Array(width * height) }
    })
    await expect(reprojectSky(observation, target, { signal: controller.signal })).rejects.toThrow()
    expect(read).toHaveBeenCalledOnce()
  })
})
