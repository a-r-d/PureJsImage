import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { tessCutouts, tessName } from '../examples/recipes/tess-cutouts.ts'
import {
  type AstroRegion,
  type AstroSource,
  astroPlane,
} from '../src/scientific/astronomy/frame.ts'
import {
  alignedSource,
  autoAlignExposure,
  calibratedSource,
  calibrateFrame,
  correctBadPixels,
  detectStars,
  estimateSkyBackground,
  masterBias,
  masterDark,
  masterFlat,
  registerStars,
  stackFrames,
  stackTiles,
} from '../src/scientific/astronomy/stack.ts'
import { celestialFitsHeader, createCelestialWcs } from '../src/scientific/astronomy/wcs.ts'
import { openFits } from '../src/scientific/formats/fits.ts'

const frame = (values: number[], width = values.length) => ({
  width,
  height: values.length / width,
  data: Float64Array.from(values),
})
const row = (...values: number[]) => frame(values)
const region = (width: number, height = 1) => ({ x: 0, y: 0, width, height })

describe('calibration with validity and exposure units', () => {
  it('matches CCDProc 2.5.1 on bias subtraction, scaled dark and response division', async () => {
    const raw = frame([17, 11, 19, 22, 21, 23, 29, 43, 17, 30, 15, 12, 15, 24, 19, 32], 4)
    const bias = frame([3, 2, 3, 4, 7, 14, 1, 1, 1, 0, 0, 0, 0, 1, 2, 3], 4)
    const dark = frame([11, 2, 4, 1, 3, 0, 0, 0, 1, 2, 3, 4, 20, 0, 0, 0], 4)
    const flat = frame(
      [1, 2, 3, 4, 5, 6, 7, 8, 8, 7, 6, 5, 4, 3, 2, 1].map((x) => x / 4.5),
      4,
    )
    // flat_correct(subtract_dark(subtract_bias(A,B), D, dark_exposure=12*u.s,
    // data_exposure=30*u.s,scale=True), F, norm_value=1) with CCDData in ADU.
    const expected = [
      -60.75, 9, 9, 17.4375, 5.85, 6.75, 18, 23.625, 7.59375, 16.07142857142857, 5.625,
      1.7999999999999998, -39.375, 34.5, 38.25, 130.5,
    ]
    const options = { bias, dark, flat, exposure: 30, darkExposure: 12 }
    const result = calibrateFrame(raw, options)
    expect([...result.data]).toEqual(expected)
    expect(raw.data[0]).toBe(17)
    expect([
      ...(await calibratedSource(raw, options).read({ x: 1, y: 1, width: 2, height: 2 })).data,
    ]).toEqual([6.75, 18, 16.07142857142857, 5.625])
  })
  it('preserves negative measurements and masks invalid flats, saturated pixels and flags', async () => {
    const raw = row(4, 5, 6, 7, 8, 9, 10, 11)
    const options = {
      bias: row(8, 8, 8, 8, 8, 8, 8, 8),
      flat: { ...row(2, 0, -1, Infinity, 1, 1, 1, 1), mask: Uint8Array.of(1, 1, 1, 1, 1, 0, 1, 1) },
      badPixels: Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0),
      saturation: 10,
      exposure: 2,
      normalizeExposure: true,
    }
    const output = calibrateFrame(raw, options)
    expect([...output.mask]).toEqual([1, 0, 0, 0, 0, 0, 0, 0])
    expect([...output.data]).toEqual([-1, NaN, NaN, NaN, NaN, NaN, NaN, NaN])
    expect([
      ...(await calibratedSource(raw, options).read({ x: 4, y: 0, width: 2, height: 1 })).data,
    ]).toEqual([NaN, NaN])
  })
  it('repairs only selected defects from original neighbors and records repairs', () => {
    const result = correctBadPixels(
      frame([2, 4, 6, 4, 999, -100, 8, 10, 12], 3),
      Uint8Array.of(0, 0, 0, 0, 1, 1, 0, 0, 0),
    )
    expect([...result.data]).toEqual([2, 4, 6, 4, 6, 8, 8, 10, 12])
    expect([...result.repaired]).toEqual([0, 0, 0, 0, 1, 1, 0, 0, 0])
    expect(correctBadPixels(row(1), Uint8Array.of(1)).mask[0]).toBe(0)
  })
  it('combines dark rates and unequal flat illumination over multiple tiles', async () => {
    const bias = await masterBias([row(10, 10, 10), row(11, 11, 11), row(9, 9, 9)])
    const darkRate = await masterDark(
      [
        { frame: row(14, 16, 18), exposure: 2 },
        { frame: row(20, 25, 30), exposure: 5 },
      ],
      { bias },
    )
    expect([...darkRate.data]).toEqual([2, 3, 4])
    const flat = await masterFlat(
      [
        { frame: row(24, 46, 18), exposure: 2 },
        { frame: row(70, 175, 30), exposure: 5 },
      ],
      { bias, darkRate, tileSize: 1 },
    )
    expect([...flat.data]).toEqual([0.5, 1.5, NaN])
    expect([...flat.mask]).toEqual([1, 1, 0])
    const science = calibrateFrame(row(60, 130, 101), {
      bias,
      dark: darkRate,
      darkExposure: 1,
      exposure: 10,
      flat,
      normalizeExposure: true,
    })
    expect([...science.data]).toEqual([6, 6, NaN])
  })
  it('refuses invalid units, shape mismatches and missing exposure times', async () => {
    expect(() => calibrateFrame(row(1), { bias: row(1, 2) })).toThrow(/dimensions/)
    expect(() => calibrateFrame(row(1), { dark: row(2), exposure: 3 })).toThrow(/both/)
    expect(() => calibrateFrame(row(1), { normalizeExposure: true })).toThrow(/exposure/)
    expect(() => calibrateFrame(row(1), { exposure: 0 })).toThrow(/positive/)
    expect(() => calibrateFrame(row(1), { badPixels: new Uint8Array(2) })).toThrow(/bad-pixel/)
    await expect(masterFlat([{ frame: row(0, 0), exposure: 1 }])).rejects.toThrow(/illumination/)
  })
})

describe('bounded stacking', () => {
  const samples = [
    row(1, 12, NaN),
    { ...row(7, 9, 2), mask: Uint8Array.of(1, 0, 0) },
    row(0, 8, Infinity),
    row(100, 22, -Infinity),
  ]
  it.each([
    ['mean', 27, 14],
    ['sum', 108, 42],
    ['median', 4, 12],
    ['winsorized', 4, 14],
    ['weighted-mean', 41.5, 124 / 8],
  ] as const)('combines valid samples with %s', async (method, a, b) => {
    const result = await stackFrames(samples, {
      method,
      tileSize: 2,
      ...(method === 'weighted-mean' ? { weights: [1, 2, 3, 4] } : {}),
      ...(method === 'winsorized' ? { fraction: 0.25 } : {}),
    })
    expect([...result.data]).toEqual([a, b, NaN])
    expect([...result.coverage]).toEqual([4, 3, 0])
    expect([...result.invalid]).toEqual([0, 1, 4])
    expect([...result.mask]).toEqual([1, 1, 0])
  })
  it('matches Astropy 8.0.3 sigma_clip(sigma=2, maxiters=5) including rejections', async () => {
    const inputs = [17, 12, 18, 16, 16, 120, 13, 14, 15, 16, 45].map((x) => row(x, 8))
    const result = await stackFrames(inputs, { method: 'sigma-clipped', sigma: 2 })
    expect([...result.data]).toEqual([16, 8])
    expect([...result.rejected]).toEqual([4, 0])
    expect([...result.coverage]).toEqual([7, 11])
    const empty = await stackFrames([row(1), row(2)], { method: 'sigma-clipped', sigma: 0.1 })
    expect(empty.mask[0]).toBe(0)
    expect(empty.rejected[0]).toBe(2)
  })
  it('retains faint signals when bright terms cancel and detects overflow', async () => {
    expect((await stackFrames([row(1e18), row(0.5), row(-1e18)], { method: 'sum' })).data[0]).toBe(
      0.5,
    )
    await expect(stackFrames([row(1e308), row(1e308)], { method: 'sum' })).rejects.toThrow(/range/)
  })
  it('shrinks exact-median tiles under pressure and stops reading on cancellation', async () => {
    const requests: AstroRegion[] = []
    const source: AstroSource = {
      width: 64000,
      height: 64000,
      async read(block) {
        requests.push(block)
        return {
          width: block.width,
          height: block.height,
          data: new Float32Array(block.width * block.height).fill(7),
        }
      },
    }
    const controller = new AbortController()
    const tiles = stackTiles(
      Array.from({ length: 64 }, () => source),
      { maxWorkingBytes: 3000, method: 'median', signal: controller.signal },
    )
    expect((await tiles.next()).value).toMatchObject({
      width: 2,
      height: 2,
      x: 0,
      y: 0,
      data: new Float64Array(4).fill(7),
    })
    expect(requests).toEqual(Array.from({ length: 64 }, () => region(2, 2)))
    controller.abort()
    await expect(tiles.next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(requests).toHaveLength(64)
  })
  it('applies configured limits and checks source responses before use', async () => {
    await expect(stackFrames([row(1)], { maxOutputBytes: 20 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(stackFrames([row(1)], { maxWorkingBytes: 1 })).rejects.toThrow(/budget/)
    await expect(stackFrames([row(1), row(2, 3)])).rejects.toThrow(/dimensions/)
    await expect(
      stackFrames([
        {
          width: 1,
          height: 1,
          async read() {
            return row(1, 2)
          },
        },
      ]),
    ).rejects.toThrow(/dimensions/)
    await expect(
      stackFrames(samples, { method: 'weighted-mean', weights: [1, 0, 2, 3] }),
    ).rejects.toThrow(/positive/)
    await expect(stackFrames(samples, { method: 'median', weights: [1] })).rejects.toThrow(/weight/)
  })
})

describe('threshold sources and alignment', () => {
  it('matches Photutils 3.1.1 SourceCatalog on Hubble M51 F555W', async () => {
    const fits = await openFits(readFileSync('docs-astro/public/fixtures/astronomy/galaxy.fits'))
    const image = astroPlane(await fits.openImageSlice(0, [1]))
    const sky = await image.read(region(image.width, image.height))
    // M = fits.getdata("galaxy.fits")[1].astype(float)
    // C = SourceCatalog(M - median(M), detect_sources(M, median(M) + 5*mad_std(M), 5))
    const { background, noise, stars } = detectStars(sky)
    expect(background).toBe(52)
    expect(noise).toBeCloseTo(35.58245324413445, 12)
    expect(stars).toHaveLength(58)
    expect(stars[0]?.x).toBeCloseTo(274.8541062306335, 9)
    expect(stars[0]?.y).toBeCloseTo(239.38952242613027, 9)
    expect(stars[0]?.fwhm).toBeCloseTo(34.5769691934679, 9)
    expect(stars[0]?.flux).toBe(2144485)
  })
  it('measures 8-connected groups, ignores defects and caps the output by flux', () => {
    const input = frame(
      [1, 1, 2, 2, 2, 1, 8, 11, 10, 1, 0, 7, 30, 22, 2, 2, 9, 16, 4, 2, 2, 2, 2, 1, 0],
      5,
    )
    expect(estimateSkyBackground(input)).toEqual({ background: 2, noise: 1.482602218505602 })
    const star = detectStars(input, { noise: 1, thresholdSigma: 4 }).stars[0]
    expect(star).toMatchObject({ flux: 97, pixels: 8, peak: 30, touchesEdge: false })
    expect(star?.major).toBeCloseTo(0.7410791, 6)
    expect(star?.minor).toBeCloseTo(0.6062867, 6)
    expect(star?.fwhm).toBeCloseTo(1.59432082, 6)
    const data = {
      ...frame([1, 0, 99, 0, 2, 0, 0, 0, 0], 3),
      mask: Uint8Array.of(1, 1, 0, 1, 1, 1, 1, 1, 1),
    }
    expect(detectStars(data, { minPixels: 2 }).stars[0]).toMatchObject({
      pixels: 2,
      touchesEdge: true,
    })
    expect(
      detectStars(row(3, 0, 4, 0, 5), { background: 0, noise: 0, minPixels: 1, maxStars: 1 })
        .stars[0]?.peak,
    ).toBe(5)
    expect(() => detectStars(row(NaN, NaN))).toThrow(/valid/)
    expect(() => detectStars(input, { maxWorkingBytes: 4 })).toThrow(/maxDecodedBytes/)
  })
  const moving = [
    [4, 7],
    [68, 41],
    [2, 69],
    [45, 14],
    [11, 36],
    [13, 99],
    [68, 86],
    [77, 94],
    [84, 9],
    [11, 60],
    [98, 52],
    [47, 35],
  ].map(([x = 0, y = 0]) => ({ x, y }))
  it.each([
    // skimage.transform.estimate_transform('similarity', P, Q).params (0.26.0)
    [
      'similarity',
      [1.1, -0.2, 0.2, 1.1],
      [
        1.1001351524260006, -0.2000785062228692, 0.2000785062228692, 1.1001351524260006,
        7.999019684181583, -12.01126697563177,
      ],
      0.029113605374080143,
    ],
    // np.linalg.lstsq(np.column_stack([P,np.ones(len(P))]),Q,rcond=None)[0]
    [
      'affine',
      [1.3, 0.2, -0.35, 0.8],
      [
        1.3001028353422055, 0.1999065389814209, -0.3499344859709703, 0.8001727399513732,
        8.00119186812005, -12.012580959959006,
      ],
      0.02906376273874731,
    ],
  ] as const)(
    'recovers a noisy %s with reordered stars and unrelated detections',
    (model, [a, b, c, d], expected, rms) => {
      const reference = moving
        .map(({ x, y }, i) => ({
          x: a * x + b * y + 8 + Math.sin(i) * 0.03,
          y: c * x + d * y - 12 + Math.cos(i) * 0.03,
        }))
        .reverse()
      const result = registerStars(
        [{ x: -45, y: 12 }, ...moving],
        [...reference, { x: 95, y: -53 }],
        { model, tolerance: 0.2 },
      )
      expect(result.inliers).toBe(12)
      expect(result.rms).toBeCloseTo(rms, 11)
      expect(result.matches.every(({ moving, reference }) => moving + reference === 12)).toBe(true)
      const t = result.transform
      for (const [i, v] of [t.a, t.b, t.c, t.d, t.tx, t.ty].entries())
        expect(v).toBeCloseTo(expected[i] ?? NaN, 10)
    },
  )
  it('reports a shift without WCS and rejects inconsistent, singular or underdetermined fits', () => {
    const reference = moving.map(({ x, y }) => ({ x: x + 4.5, y: y - 2 }))
    expect(registerStars(moving, reference, { model: 'translation' }).transform).toMatchObject({
      tx: 4.5,
      ty: -2,
    })
    expect(() => registerStars(moving, moving.slice(0, 2))).toThrow(/Insufficient/)
    expect(() =>
      registerStars(
        moving,
        moving.map(({ x }) => ({ x, y: 2 * x })),
        { model: 'affine' },
      ),
    ).toThrow(/consistent/)
    expect(() =>
      registerStars(
        moving,
        reference.map(({ x, y }) => ({ x: x * 5, y })),
        { model: 'translation', tolerance: 0.1 },
      ),
    ).toThrow(/consistent/)
  })
  it('reads only the transformed source region with strict mask support and empty exterior', async () => {
    const reads: AstroRegion[] = []
    const input: AstroSource = {
      width: 8,
      height: 5,
      async read(r) {
        reads.push(r)
        return { ...row(1, 3, 7), mask: Uint8Array.of(1, 1, 0) }
      },
    }
    const t = { a: 1, b: 0, c: 0, d: 1, tx: -1.5, ty: -2 }
    const source = alignedSource(input, t, input)
    const tile = await source.read(region(2))
    expect([...tile.data]).toEqual([2, NaN])
    expect(reads).toEqual([{ x: 1, y: 2, width: 3, height: 1 }])
    const empty = await source.read({ x: 0, y: 4, width: 3, height: 1 })
    expect(empty.mask).toEqual(new Uint8Array(3))
    expect(reads).toHaveLength(1)
    expect(() => alignedSource(input, { ...t, a: 0 }, input)).toThrow(/singular/)
    await expect(
      alignedSource(input, t, input, { limits: { maxWorkingBytes: 20 } }).read(region(2)),
    ).rejects.toThrow(/maxWorkingBytes/)
  })
})

describe('automatic alignment', () => {
  const source = { width: 128, height: 128, data: new Float32Array(128 * 128) }
  const points = [
    [13, 22],
    [55, 41],
    [73, 19],
    [29, 69],
    [88, 82],
    [57, 90],
    [82, 57],
    [15, 48],
    [45, 18],
    [65, 65],
    [31, 85],
    [93, 33],
  ] as const
  const stars = points.map(([x, y]) => ({ x, y }))
  const moving = { source, stars }
  const shifted = stars.map(({ x, y }) => ({ x: x + 5, y: y - 2 }))

  it('selects the simplest transform supported by the fainter stars', async () => {
    expect(autoAlignExposure(moving, moving)).toMatchObject({
      method: 'unchanged',
      checked: 4,
      matches: 4,
      rms: 0,
    })
    const shift = autoAlignExposure(moving, { source, stars: shifted })
    expect(shift).toMatchObject({
      method: 'translation',
      checked: 4,
      matches: 4,
      rms: 0,
      registration: { inliers: 8 },
    })
    const rotation = autoAlignExposure(moving, {
      source,
      stars: stars.map(({ x, y }) => ({ x: 110 - y, y: x + 2 })),
    })
    expect(rotation.method).toBe('similarity')
    expect(rotation.rms).toBeLessThan(1e-8)
    const invalid = shifted.slice(0, 8).concat([
      { x: 0, y: 1 },
      { x: 0, y: 2 },
      { x: 0, y: 3 },
      { x: 0, y: 4 },
    ])
    expect(() => autoAlignExposure(moving, { source, stars: invalid })).toThrow(/independent/)
    expect(() => autoAlignExposure({ source, stars: stars.slice(0, 5) }, moving)).toThrow(/Too few/)
    expect(() => autoAlignExposure(moving, moving, { signal: AbortSignal.abort() })).toThrow()
  })

  it('cannot confirm the unchanged grid by reusing the same reference stars', () => {
    const targets = stars.slice(0, 4)
    // Each close pair straddles one reference star. There are no independent matches.
    const pairs = [
      ...targets.map(({ x, y }) => ({ x: x - 0.75, y })),
      ...targets.slice(0, 3).map(({ x, y }) => ({ x: x + 0.75, y })),
    ]
    expect(() => autoAlignExposure({ source, stars: pairs }, { source, stars: targets })).toThrow(
      /independent/,
    )
  })

  const wcs = (x: number, y: number) =>
    createCelestialWcs({
      cards: Object.entries({
        CTYPE1: 'RA---TAN',
        CTYPE2: 'DEC--TAN',
        CRVAL1: 170,
        CRVAL2: 50,
        CRPIX1: x,
        CRPIX2: y,
        CDELT1: -0.01,
        CDELT2: 0.01,
      }).map(([keyword, value]) => ({ keyword, value })),
    })

  it('checks the WCS against measured stars and rejects inconsistent solutions', async () => {
    const target = { source, stars: shifted, wcs: wcs(65, 58) }
    const data = source.data.slice()
    data[22 * 128 + 13] = 15
    const match = autoAlignExposure(
      { ...moving, source: { ...source, data }, wcs: wcs(60, 60) },
      target,
    )
    expect(match).toMatchObject({ method: 'wcs', checked: 12, matches: 12 })
    expect(match.rms).toBeLessThan(1e-8)
    const sample = await match.source.read({ x: 18, y: 20, width: 1, height: 1 })
    expect(sample.data[0]).toBeCloseTo(15, 8)
    expect(() => autoAlignExposure({ ...moving, wcs: wcs(65, 58) }, target)).toThrow(
      /sky coordinates/,
    )
  })

  it('checks projected stars against the same half-pixel field as the resampler', () => {
    const catalog = [
      { x: 0, y: 2 },
      { x: 2, y: 3 },
      { x: 6, y: 4 },
      { x: 127, y: 8 },
    ]
    const input = { source, stars: catalog, wcs: wcs(60, 60) }
    const left = autoAlignExposure(input, { ...input, wcs: wcs(59.75, 60) })
    expect(left).toMatchObject({ method: 'wcs', checked: 4, matches: 4 })
    expect(left.rms).toBeCloseTo(0.25, 8)
    const right = autoAlignExposure(input, { ...input, wcs: wcs(60.75, 60) })
    expect(right).toMatchObject({ method: 'wcs', checked: 3, matches: 3 })
  })

  it('keeps a cropped primary grid separate from instrument calibration and other axes', () => {
    const cards = Object.entries({
      CTYPE1: 'RA---TAN',
      CTYPE2: 'DEC--TAN',
      CTYPE3: 'FREQ',
      CRVAL1: 2,
      CRVAL2: 14,
      CRPIX1: 30,
      CRPIX2: 2,
      CRPIX3: 5,
      CD1_1: -0.01,
      CD2_2: 0.01,
      CD3_3: 3,
      EXPTIME: 100,
      BUNIT: 'K',
      BSCALE: 2,
    }).map(([keyword, value]) => ({ keyword, value }))
    const map = celestialFitsHeader({ cards }, { x: 20, y: 17 })
    expect(map).toEqual({
      WCSAXES: 2,
      CTYPE1: 'RA---TAN',
      CTYPE2: 'DEC--TAN',
      CRVAL1: 2,
      CRVAL2: 14,
      CRPIX1: 10,
      CRPIX2: -15,
      CD1_1: -0.01,
      CD2_2: 0.01,
    })
    expect(() =>
      celestialFitsHeader({ cards: [...cards, { keyword: 'CD1_3', value: 1 }] }),
    ).toThrow(/separable/)
    expect(() => celestialFitsHeader({ cards }, { x: 1.5, y: 0 })).toThrow(/integer/)
  })
})

it('recovers all six TESS translations without using the archive WCS to fit', async () => {
  const observations = await Promise.all(
    tessCutouts.map(async ([time, hash]) => {
      const bytes = readFileSync(`docs-astro/public/fixtures/tess/${tessName(time)}`)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash)
      const image = await (await openFits(bytes)).openImage(0)
      const source = await astroPlane(image).read({ x: 0, y: 0, width: 256, height: 256 })
      const stars = detectStars(source, { maxStars: 128 }).stars.filter(
        (star) => !star.touchesEdge && star.fwhm >= 1 && star.fwhm < 20,
      )
      return { source, stars, grid: createCelestialWcs(image.hdu) }
    }),
  )
  const first = observations[0]
  if (!first) throw new Error('Missing TESS reference')
  for (const moving of observations.slice(1)) {
    const fit = autoAlignExposure(
      { source: moving.source, stars: moving.stars },
      { source: first.source, stars: first.stars },
    )
    expect(fit.method).toBe('translation')
    expect(fit.matches).toBeGreaterThanOrEqual(35)
    expect(fit.rms).toBeLessThan(0.02)
    if (!fit.registration) throw new Error('Expected a translation')
    const { tx, ty } = fit.registration.transform
    let squared = 0
    for (let i = 0; i < 5; i++)
      for (let j = 0; j < 5; j++) {
        const x = (i * 255) / 4,
          y = (j * 255) / 4
        const sky = moving.grid.pixelToSky(x, y)
        const target = first.grid.skyToPixel(sky.lon, sky.lat)
        squared += (target.x - x - tx) ** 2 + (target.y - y - ty) ** 2
      }
    expect(Math.sqrt(squared / 25)).toBeLessThan(0.01)
  }
})
