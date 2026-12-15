import { describe, expect, it } from 'vitest'
import {
  convertHealpix,
  healpixCenter,
  healpixChildren,
  healpixCone,
  healpixCount,
  healpixIndex,
  healpixParent,
  openHealpixMap,
  projectHealpix,
} from '../src/scientific/astronomy/healpix.ts'
import { createCelestialWcs } from '../src/scientific/astronomy/wcs.ts'
import { openFits } from '../src/scientific/formats/fits.ts'
import { encodeFits } from '../src/scientific/formats/fits-writer.ts'

// astropy-healpix 2.0.1. HEALPix(nside=n,order="nested").
// Columns are n, cell, healpix_to_lonlat in degrees, nested_to_ring,
// then an independent sky position and lonlat_to_healpix.
const reference = [
  [1, 4, 0, 0, 4, 127.74698822532486, -25.229494736310272, 9],
  [2, 16, 0, -19.47122063449069, 28, 267.95396765569717, -57.9846690729645, 41],
  [4, 64, 0, -30.000000000000004, 136, 17.421309793710144, -41.92130939840677, 138],
  [8, 256, 0, -35.68533471265205, 592, 194.0871600052674, -35.34142611398075, 683],
  [16, 1024, 0, -38.68218745348944, 2464, 287.0321261060344, -41.84578363209129, 2981],
  [32, 3952, 339, 67.93492864899142, 476, 332.5825481003216, -82.2386800274192, 11271],
  [
    64, 15707, 352.741935483871, 67.18972162985978, 1981, 65.21285329462792, 71.74928674804312,
    3555,
  ],
  [
    256, 264430, 353.49609375, -31.039240010397883, 596461, 314.04421786284064, 38.17837918791139,
    212871,
  ],
  [
    1024, 4514982, 20.6103515625, -5.379378991112074, 6879466, 339.0474958601687,
    -48.11794308719276, 11855445,
  ],
  [
    32768, 4467624213, 344.6946716308594, -20.832153152283627, 8733649467, 213.34160576834768,
    -5.795942757120244, 6781791561,
  ],
  [
    1048576, 4529790180509, 6.220879554748535, -14.366102707034889, 8233911655198,
    102.35081716034637, 25.294366416487463, 6449860996805,
  ],
  [
    16777216, 1146208965541684, 9.434857964515686, -24.155602558231365, 2379954425353793,
    57.30826053480267, -58.76541946897483, 2285778228394782,
  ],
] as const

describe('HEALPix', () => {
  it('matches astropy-healpix from order 0 to 24 including indices above uint32', () => {
    for (const [n, cell, lon, lat, ring, l, b, id] of reference) {
      const p = healpixCenter(n, cell)
      expect(p.lon).toBeCloseTo(lon, 10)
      expect(p.lat).toBeCloseTo(lat, 10)
      expect(convertHealpix(n, cell, 'NESTED')).toBe(ring)
      expect(convertHealpix(n, ring, 'RING')).toBe(cell)
      expect(healpixIndex(n, l, b)).toBe(id)
      expect(healpixIndex(n, l - 360, b, 'RING')).toBe(convertHealpix(n, id, 'NESTED'))
    }
  })
  it('round trips every cell through both orderings and the hierarchy', () => {
    let mismatches = 0
    for (let i = 0; i < healpixCount(16); i++) {
      const r = convertHealpix(16, i, 'NESTED')
      const p = healpixCenter(16, r, 'RING')
      if (
        healpixIndex(16, p.lon, p.lat) !== i ||
        convertHealpix(16, r, 'RING') !== i ||
        !healpixChildren(8, healpixParent(16, i)).includes(i)
      )
        mismatches++
    }
    expect(mismatches).toBe(0)
    expect(() => healpixParent(1, 0)).toThrow()
    expect(() => healpixCount(2 ** 25)).toThrow()
    expect(() => healpixIndex(3, 0, 0)).toThrow()
    expect(() => healpixCenter(1, 12)).toThrow()
  })
  it.each(['RING', 'NESTED'] as const)('retains the antipode of a full-sky %s cone', (ordering) => {
    const { lon, lat } = healpixCenter(2, 0, 'RING')
    const cells = healpixCone(2, lon, lat, 180, { ordering, maxPixels: 48 })
    expect(cells.sort((a, b) => a - b)).toEqual(Array.from({ length: 48 }, (_, i) => i))
    expect(() => healpixCone(2, lon, lat, 180, { ordering, maxPixels: 47 })).toThrow('maxPixels')
  })

  it('selects all centers in wrapped and polar caps and bounds output', () => {
    const d = Math.PI / 180
    for (const [lon, lat, radius] of [
      [359, -5, 8],
      [0, 90, 45],
      [121, -83, 14],
      [15, 22, 175],
      [0, 0, 180],
    ] as const) {
      const expected: number[] = []
      for (let i = 0; i < healpixCount(8); i++) {
        const p = healpixCenter(8, i)
        const dot =
          Math.sin(p.lat * d) * Math.sin(lat * d) +
          Math.cos(p.lat * d) * Math.cos(lat * d) * Math.cos((p.lon - lon) * d)
        if (dot >= Math.cos(radius * d)) expected.push(i)
      }
      expect(healpixCone(8, lon, lat, radius).sort((a, b) => a - b)).toEqual(expected)
    }
    expect(() => healpixCone(2 ** 24, 0, 0, 180, { maxPixels: 1 })).toThrow('maxPixels')
    expect(() => healpixCone(1, 0, 0, 180, { signal: AbortSignal.abort() })).toThrow()
  })
  it('includes the antipodal cell only when the cone reaches it', () => {
    for (const cell of [0, 3]) {
      const { lon, lat } = healpixCenter(2, cell)
      const antipode = healpixIndex(2, lon + 180, -lat)
      const all = healpixCone(2, lon, lat, 180)
      expect(new Set(all).size).toBe(healpixCount(2))
      expect(healpixCone(2, lon, lat, 179.999999)).toEqual(all.filter((id) => id !== antipode))
    }
  })
})

const header = { PIXTYPE: 'HEALPIX', NSIDE: 1, ORDERING: 'NESTED' }
const sparse = async (
  ids: readonly number[],
  coordinates: Readonly<Record<string, string | number>> = { COORDSYS: 'C' },
) => {
  const bytes = await encodeFits({
    extensions: [
      {
        kind: 'binary',
        header: { ...header, ...coordinates, INDXSCHM: 'EXPLICIT' },
        columns: [
          { name: 'PIXEL', format: '1K' },
          { name: 'FLUX', format: '1D', unit: 'Jy' },
        ],
        rows: ids.map((id, i) => [BigInt(id), i + 0.25]),
      },
    ],
  })
  return (await openFits(bytes)).openTable(1)
}
describe('HEALPix FITS maps', () => {
  it('reads equatorial frames and equinoxes using the image WCS conventions', async () => {
    for (const [cards, expected] of [
      [{ RADESYS: 'FK4', EQUINOX: 1950 }, 'FK4'],
      [{ RADECSYS: 'FK5' }, 'FK5'],
      [{ EQUINOX: 1950 }, 'FK4'],
      [{ EQUINOX: 2000 }, 'FK5'],
      [{ RADESYS: 'ICRS', EQUINOX: 2000 }, 'ICRS'],
    ] as const) {
      const table = await sparse([4], { COORDSYS: 'C', ...cards })
      expect((await openHealpixMap(table)).frame).toBe(expected)
    }
  })
  it('rejects ambiguous or unsupported equatorial metadata instead of assuming ICRS', async () => {
    const table = await sparse([4], { COORDSYS: 'C', RADESYS: 'FK4', RADECSYS: 'FK5' })
    await expect(openHealpixMap(table)).rejects.toThrow('Conflicting FITS reference frames')
    expect((await openHealpixMap(table, { frame: 'FK5' })).frame).toBe('FK5')
    for (const cards of [
      { RADESYS: 'FK5', EQUINOX: 1950 },
      { EQUINOX: 1989 },
      { RADESYS: 'GAPPT' },
    ] as const) {
      const unsupported = await sparse([4], { COORDSYS: 'C', ...cards })
      await expect(openHealpixMap(unsupported)).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
  })
  it('requires an explicit frame when COORDSYS is missing and respects Galactic maps', async () => {
    const missing = await sparse([4], {})
    await expect(openHealpixMap(missing)).rejects.toThrow('COORDSYS')
    expect((await openHealpixMap(missing, { frame: 'FK4' })).frame).toBe('FK4')
    const galactic = await sparse([4], { COORDSYS: 'G', EQUINOX: 2000 })
    expect((await openHealpixMap(galactic)).frame).toBe('Galactic')
    await expect(openHealpixMap(galactic, { frame: 'ICRS' })).rejects.toThrow('COORDSYS')
  })
  it('reads packed implicit vectors, bad values and out-of-order duplicates', async () => {
    const file = await encodeFits({
      extensions: [
        {
          kind: 'binary',
          header: { ...header, COORDSYS: 'C', ORDERING: 'RING', INDXSCHM: 'IMPLICIT' },
          columns: [{ format: '4E' }],
          rows: [[[0, 1, 2, 3]], [[4, 5, NaN, 7]], [[8, 9, -1.6375e30, 11]]],
        },
      ],
    })
    const table = await (await openFits(file)).openTable(1)
    const map = await openHealpixMap(table)
    expect(map.ordering).toBe('RING')
    expect(map.frame).toBe('ICRS')
    const values = await map.read([11, 6, 4, 10, 4, 0])
    expect([...values.data]).toEqual([11, NaN, 4, NaN, 4, 0])
    expect([...values.mask]).toEqual([1, 0, 1, 0, 1, 1])
    await expect(map.read([12])).rejects.toThrow()
    await expect(map.read([3], AbortSignal.abort())).rejects.toThrow()
  })
  it('indexes sparse rows with explicit pixel IDs and projects into a sky grid', async () => {
    const table = await sparse([2, 4, 9])
    const map = await openHealpixMap(table, { column: 'flux' })
    expect(map.unit).toBe('Jy')
    expect([...(await map.read([9, 2, 3])).data]).toEqual([2.25, 0.25, NaN])
    const cards = Object.entries({
      CTYPE1: 'RA---CAR',
      CTYPE2: 'DEC--CAR',
      CRVAL1: 0,
      CRVAL2: 0,
      CRPIX1: 1,
      CRPIX2: 1,
      CDELT1: 90,
    }).map(([keyword, value]) => ({ keyword, value }))
    const view = await projectHealpix(map, {
      width: 4,
      height: 1,
      wcs: createCelestialWcs({ cards }),
    })
    expect([...view.data]).toEqual([1.25, NaN, NaN, NaN])
    expect([...view.mask]).toEqual([1, 0, 0, 0])
    await expect(openHealpixMap(await sparse([1, 2, 1]))).rejects.toThrow('repeated')
    await expect(openHealpixMap(table, { maxIndexRows: 1 })).rejects.toThrow('limit')
  })
})
