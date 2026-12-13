import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openFits } from '../src/scientific/formats/fits.ts'
import {
  createFitsTanProjection,
  type FitsTanProjection,
} from '../src/scientific/formats/fits-tan.ts'

const reference = {
  CTYPE1: 'RA---TAN',
  CTYPE2: 'DEC--TAN',
  CRPIX1: 11.5,
  CRPIX2: 22.25,
  CRVAL1: 359.75,
  CRVAL2: -35,
  CUNIT1: 'deg',
  CUNIT2: 'deg',
}
const scales = { CDELT1: -0.05, CDELT2: 0.08 }
const cards = (entries: Readonly<Record<string, unknown>>) =>
  Object.entries(entries).map(([keyword, value]) => ({ keyword, value }))
const make = (changes: Readonly<Record<string, unknown>> = {}) =>
  createFitsTanProjection({ cards: cards({ ...reference, ...scales, ...changes }) })

// Independent astropy.wcs 8.0.3 all_pix2world([[x,y]], origin=0) golden values.
// Verify both directions against the oracle, including points far off the tangent point.
const check = (projection: FitsTanProjection, x: number, y: number, ra: number, dec: number) => {
  const sky = projection.pixelToSky(x, y)
  expect(sky.ra).toBeCloseTo(ra, 10)
  expect(sky.dec).toBeCloseTo(dec, 10)
  const pixel = projection.skyToPixel(ra, dec)
  expect(pixel.x).toBeCloseTo(x, 7)
  expect(pixel.y).toBeCloseTo(y, 7)
}

describe('FITS primary celestial TAN projection', () => {
  it('uses rotated CD matrices from the actual Hubble image and filter cube headers', async () => {
    for (const name of ['galaxy', 'nebula']) {
      const doc = await openFits(readFileSync(`docs-astro/public/fixtures/astronomy/${name}.fits`))
      const hdu = doc.hdus[0]
      if (!hdu) throw new Error('Missing Hubble FITS primary image')
      const projection = createFitsTanProjection(hdu)
      if (name === 'galaxy') {
        check(projection, 0, 0, 202.391320974593, 47.1345980249558)
        check(projection, 347.5, 235.5, 202.468236403585, 47.2118471227229)
        check(projection, 695, 471, 202.545376467092, 47.2890449124386)
      } else {
        check(projection, 0, 0, 274.722440684658, -13.8130813498712)
        check(projection, 359.5, 239.5, 274.710289274017, -13.8149788380898)
        check(projection, 719, 479, 274.698137665574, -13.8168757287094)
      }
    }
  })
  it('converts one-based fractional reference pixels, wraps right ascension and leaves out-of-image points unclipped', () => {
    const p = make()
    check(p, 10.5, 21.25, 359.75, -35)
    check(p, 0, 0, 0.404475897482826, -36.6977103027007)
    check(p, -12, 35, 1.10490143791952, -33.8927185770677)
    check(p, 1500, 1320, 324.792279996035, 21.8979796456938)
    expect(p.skyToPixel(-0.25, -35)).toEqual(p.skyToPixel(359.75, -35))
  })
  it('scales PC rows with unequal CDELT and accepts explicit default orientation', () => {
    const p = make({
      PC1_1: 0.8,
      PC1_2: -0.6,
      PC2_1: 0.6,
      PC2_2: 0.8,
      LONPOLE: 180,
      LATPOLE: -35,
      PC1_3: 0,
    })
    check(p, 0, 0, 359.478294109285, -36.8630335894029)
    check(p, -12, 35, 1.35577192618274, -35.1893995572425)
    check(p, 1500, 1320, 351.105728801095, 34.3612896801085)
  })
  it('defaults absent CD entries to zero and accepts a small but well-conditioned matrix', () => {
    const p = createFitsTanProjection({ cards: cards({ ...reference, CD1_1: -1e-9, CD2_2: 1e-9 }) })
    const sky = p.pixelToSky(10.5, 21.25)
    expect(sky.ra).toBeCloseTo(359.75, 10)
    expect(sky.dec).toBeCloseTo(-35, 10)
  })
  it.each([
    { CTYPE1: 'DEC--TAN', CTYPE2: 'RA---TAN' },
    { CTYPE2: 'DEC--SIN' },
    { CTYPE1: 'RA---TAN-SIP' },
    { CUNIT1: 'rad' },
    { LONPOLE: 90 },
    { LATPOLE: 5 },
    { CRVAL2: 90 },
    { CROTA2: 90 },
    { CD1_1: 1 },
    { PC1_3: 1 },
    { PC3_2: 1 },
    { A_ORDER: 2 },
    { BP_2_1: 0.5 },
    { PV1_0: 1 },
    { CPDIS1: 'LOOKUP' },
    { D2IMDIS2: 'LOOKUP' },
  ])('rejects unsupported projection or distortion options %j', (changes) => {
    expect(() => make(changes)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }))
  })
  it('rejects mixed CD and PC even when no CDELT values appear', () => {
    expect(() =>
      createFitsTanProjection({ cards: cards({ ...reference, CD1_1: 1, CD2_2: 1, PC1_1: 1 }) }),
    ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }))
  })
  it.each([
    { CRVAL1: undefined },
    { CRVAL2: -91 },
    { CRPIX2: '4' },
    { CDELT1: 0 },
    { CDELT1: Infinity },
    { CDELT2: NaN },
    { CRPIX1: 2n },
    { PC1_1: 1, PC1_2: 2, PC2_1: 1, PC2_2: 2 },
  ])('rejects an invalid or singular header %#', (changes) => {
    expect(() => make(changes)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  })
  it('does not silently pick between duplicate cards', () => {
    const header = cards({ ...reference, ...scales })
    header.push({ keyword: 'CRVAL1', value: 1 })
    expect(() => createFitsTanProjection({ cards: header })).toThrow(/repeats CRVAL1/)
  })
  it('rejects invalid coordinates, the tangent horizon and the back hemisphere', () => {
    const p = make({ CRVAL1: 0, CRVAL2: 0 })
    expect(() => p.pixelToSky(NaN, 1)).toThrow(/finite/)
    expect(() => p.pixelToSky(1, Infinity)).toThrow(/finite/)
    expect(() => p.skyToPixel(Infinity, 0)).toThrow(/finite/)
    expect(() => p.skyToPixel(0, 91)).toThrow(/declination/)
    for (const ra of [90, 180, 270]) expect(() => p.skyToPixel(ra, 0)).toThrow(/hemisphere/)
  })
})
