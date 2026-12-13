import { describe, expect, it } from 'vitest'
import {
  convertCelestial,
  convertSpectral,
  createCelestialWcs,
  createSpectralAxis,
  WcsConvergenceError,
  WcsDomainError,
} from '../src/scientific/astronomy/wcs.ts'
import oracles from './astronomy-wcs-oracles.json' with { type: 'json' }

const cards = (entries: Readonly<Record<string, unknown>>) =>
  Object.entries(entries).map(([keyword, value]) => ({ keyword, value }))
const simple = { CRPIX1: 1, CRPIX2: 1, CRVAL1: 0, CRVAL2: 0 }
const make = (code = 'TAN', extra: Readonly<Record<string, unknown>> = {}) =>
  createCelestialWcs({
    cards: cards({ ...simple, CTYPE1: `RA---${code}`, CTYPE2: `DEC--${code}`, ...extra }),
  })

describe('Celestial coordinates', () => {
  // Astropy 8.0.3 + WCSLIB 8.6. Regeneration and sources in docs/astronomy-wcs.md.
  it.each(oracles)(
    'matches both directions of WCSLIB for $header.CTYPE1 case %#',
    ({ header, expected }) => {
      const wcs = createCelestialWcs({ cards: cards(header) })
      for (const [x, y, lon, lat] of expected) {
        if (x === undefined || y === undefined || lon === undefined || lat === undefined)
          throw new Error('Incomplete WCS reference')
        const sky = wcs.pixelToSky(x, y)
        expect(Math.abs(sky.lon - lon)).toBeLessThan(1e-9)
        expect(Math.abs(sky.lat - lat)).toBeLessThan(1e-9)
        const p = wcs.skyToPixel(lon - 360, lat)
        expect(Math.abs(p.x - x)).toBeLessThan(1e-7)
        expect(Math.abs(p.y - y)).toBeLessThan(1e-7)
      }
    },
  )
  it('uses FITS one-based reference pixels and pole conventions', () => {
    const wcs = make('TAN', { CRVAL1: 370, CRVAL2: 90, CRPIX1: 2.5, CRPIX2: -5 })
    expect(wcs.pixelToSky(1.5, -6)).toEqual({ lon: 10, lat: 90 })
    expect(wcs.skyToPixel(17, 90)).toEqual({ x: 1.5, y: -6 })
    expect(make('CAR', { CRVAL1: -3, CRVAL2: -90 }).pixelToSky(0, 0)).toEqual({
      lon: 357,
      lat: -90,
    })
    expect(
      make('CAR', { CUNIT1: 'arcsec', CUNIT2: 'arcmin' }).pixelToSky(3600, 60).lat,
    ).toBeCloseTo(1, 10)
    expect(make('TAN', { CRVAL1: 1, CD1_1: 2, CD2_2: 3, CDELT1: 100 }).tangentPlane).toEqual({
      lon: 1,
      lat: 0,
      lonPole: 180,
      crpixX: 0,
      crpixY: 0,
      xx: 2,
      xy: 0,
      yx: 0,
      yy: 3,
    })
    expect(make('TAN-SIP', { A_ORDER: 2, B_ORDER: 2 }).tangentPlane).toBeUndefined()
  })
  it('resolves the ambiguous unmarked SIP convention only on request', () => {
    const header = {
      cards: cards({
        ...simple,
        CTYPE1: 'RA---TAN',
        CTYPE2: 'DEC--TAN',
        A_ORDER: 2,
        B_ORDER: 2,
        A_2_0: 0.02,
        WAT0_001: 'system=image',
        WAT1_001: 'wtype=tan axtype=ra',
        WAT2_001: 'wtype=tan axtype=dec',
      }),
    }
    expect(() => createCelestialWcs(header)).toThrow('Unsupported FITS WCS parameter')
    const linear = createCelestialWcs(header, { unmarkedSip: 'ignore' })
    expect(linear.pixelToSky(8, 0)).toEqual(make().pixelToSky(8, 0))
    const sip = createCelestialWcs(header, { unmarkedSip: 'apply' })
    const sky = sip.pixelToSky(8, 0)
    expect(sky.lon).toBeCloseTo(make().pixelToSky(9.28, 0).lon, 10)
    expect(sip.skyToPixel(sky.lon, sky.lat).x).toBeCloseTo(8, 7)
  })
  it('distinguishes projection boundaries from an unsolvable SIP inverse', () => {
    for (const code of ['SIN', 'CAR', 'ZEA', 'MOL', 'AIT', 'SFL'])
      expect(() => make(code).pixelToSky(200, 0)).toThrow(WcsDomainError)
    for (const code of ['SIN', 'TAN', 'ZEA'])
      expect(() => make(code).skyToPixel(180, 0)).toThrow(WcsDomainError)
    const fold = make('TAN-SIP', { A_ORDER: 2, B_ORDER: 2, A_2_0: 1 })
    // u + u^2 = -1 has no real root.
    const sky = make().pixelToSky(-1, 0)
    expect(() => fold.skyToPixel(sky.lon, sky.lat)).toThrow(WcsConvergenceError)
    expect(() => make('MOL').skyToPixel(0, 91)).toThrow()
    expect(() => make().pixelToSky(NaN, 2)).toThrow()
  })
  it('handles the seam and projected poles on equal-area all-sky grids', () => {
    for (const code of ['MOL', 'AIT', 'ZEA', 'SFL']) {
      for (const [lon, lat] of [
        [179.9, 34],
        [-179.9, -35],
        [0, 90],
        [0, -90],
        [13, 89.95],
      ] as const) {
        const wcs = make(code)
        const p = wcs.skyToPixel(lon, lat)
        const sky = wcs.pixelToSky(p.x, p.y)
        expect(sky.lat).toBeCloseTo(lat, 6)
        if (Math.abs(lat) !== 90) expect(sky.lon).toBeCloseTo((lon + 360) % 360, 6)
      }
    }
  })
  it('rejects inconsistent, singular and unsupported metadata', () => {
    for (const extra of [
      { CTYPE1: 'DEC--TAN' },
      { PC1_1: 0 },
      { PC2_4: 1 },
      { CD1_1: 1, PC2_2: 1 },
      { RADESYS: 'FK5', EQUINOX: 1950 },
      { CUNIT2: 'invalid' },
      { PV1_8: 2 },
      { CROTA2: 5 },
      { WAT1_001: 'wtype=tnx' },
      { CPDIS1: 'LOOKUP' },
      { CRPIX2: NaN },
    ])
      expect(() => make('TAN', extra)).toThrow()
    for (const extra of [
      { A_ORDER: 10 },
      { A_ORDER: 2, A_1_2: 2 },
      { A_ORDER: 2, A_1_0: 3 },
      { A_ORDER: 2, AP_ORDER: 3 },
    ])
      expect(() => make('TAN-SIP', { B_ORDER: 2, ...extra })).toThrow()
    expect(() => make('TPV', { CD1_1: 1, CD2_2: 1, PV2_40: 1 })).toThrow()
    expect(() => make('TPV', { CDELT1: 1, PV1_1: 1 })).toThrow()
    expect(() => make('CAR', { LONPOLE: 0, CRVAL2: -1 })).toThrow()
    expect(() => make('MOL', { LONPOLE: 90, LATPOLE: -25 })).toThrow()
    expect(() => createCelestialWcs({ cards: [...cards(simple), ...cards(simple)] })).toThrow(
      'Duplicate',
    )
  })
  it('rotates directions with the ICRS and J2000 FK5 frame bias from Astropy coordinates', () => {
    for (const [frame, lon, lat] of [
      ['ICRS', 244.7607677200382, 5.055464381030668],
      ['FK5', 244.7607592922472, 5.055462527667451],
    ] as const) {
      const p = convertCelestial(123.451, -25.3, frame, 'Galactic')
      expect(p.lon).toBeCloseTo(lon, 10)
      expect(p.lat).toBeCloseTo(lat, 10)
      const q = convertCelestial(lon, lat, 'Galactic', frame)
      expect(q.lon).toBeCloseTo(123.451, 10)
      expect(q.lat).toBeCloseTo(-25.3, 10)
    }
    expect(() => convertCelestial(0, 0, 'ICRS', 'FK4')).toThrow()
    expect(make('CAR', { EQUINOX: 1950 }).frame).toEqual('FK4')
  })
})

describe('Linear spectral WCS and spectral equivalencies', () => {
  it('reproduces L1448 optical velocity channels from Astropy with no rest frequency', () => {
    const h = oracles.find(({ header }) => header.CTYPE3 === 'VOPT')
    if (!h) throw new Error('Missing L1448 oracle')
    const axis = createSpectralAxis({ cards: cards(h.header) })
    expect(axis.unit).toEqual('m s-1')
    expect(axis.referenceFrame).toEqual('LSRK')
    expect(axis.pixelToWorld(0)).toBeCloseTo(2528.194896950001, 10)
    expect(axis.worldToPixel(3391.7018269500004)).toBeCloseTo(13, 10)
  })
  it('preserves descending axes, units and the physical Doppler convention', () => {
    const axis = createSpectralAxis(
      {
        cards: cards({
          CTYPE1: 'FREQ',
          CUNIT1: 'MHz',
          CRVAL1: 1421,
          CRPIX1: 1,
          CDELT1: -0.25,
          PC1_1: 2,
          RESTFRQ: 1420405751,
        }),
      },
      1,
    )
    const nu = axis.pixelToWorld(2) * axis.siScale
    expect(nu).toBe(1420000000)
    expect(axis.step).toBe(-0.5)
    for (const [kind, kmPerS] of [
      ['VRAD', 85.63826888218713],
      ['VOPT', 85.662739173233],
      ['VELO', 85.65050053212505],
    ] as const) {
      const speed = convertSpectral(nu, 'FREQ', kind, axis.restFrequencyHz)
      expect(speed / 1000).toBeCloseTo(kmPerS, 8)
      expect(convertSpectral(speed, kind, 'WAVE', axis.restFrequencyHz)).toBeCloseTo(
        299792458 / nu,
        12,
      )
    }
    expect(() => convertSpectral(nu, 'FREQ', 'VELO')).toThrow()
    expect(() => convertSpectral(299792458, 'VELO', 'VOPT')).toThrow()
    const wavelength = createSpectralAxis({
      cards: cards({
        CTYPE3: 'WAVE',
        CUNIT3: 'Angstrom',
        CRVAL3: 6563,
        CRPIX3: 1,
        CD3_3: 0.4,
        RESTWAV: 6.563e-7,
      }),
    })
    expect(wavelength.siScale).toBe(1e-10)
    expect(wavelength.pixelToWorld(0.5)).toBeCloseTo(6563.2)
    for (const extra of [
      { CTYPE3: 'FREQ-LOG' },
      { CUNIT3: 'deg' },
      { CDELT3: 0 },
      { PC3_1: 0.1 },
      { RESTFRQ: -1 },
    ])
      expect(() =>
        createSpectralAxis({ cards: cards({ CTYPE3: 'FREQ', CRVAL3: 1, CRPIX3: 1, ...extra }) }),
      ).toThrow()
  })
})
