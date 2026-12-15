import { expect, it } from 'vitest'
import {
  extractSpectrum,
  fitsSpectralCube,
  type SpectralCube,
  spectralMoments,
} from '../src/scientific/astronomy/cube.ts'
import { aperturePhotometry } from '../src/scientific/astronomy/photometry.ts'
import { createSpectralAxis } from '../src/scientific/astronomy/wcs-spectral.ts'
import { openFits } from '../src/scientific/formats/fits.ts'
import { encodeFitsCutout } from '../src/scientific/formats/fits-cutout.ts'
import { encodeFitsCompressed } from '../src/scientific/formats/fits-tile-writer.ts'
import { encodeFits } from '../src/scientific/formats/fits-writer.ts'

it('matches Photutils 3.1.1 exact circular and annular photometry including masks and variance', () => {
  const data = Float64Array.from({ length: 132 }, (_, i) => i ** 1.3 + 0.5)
  const error = Float64Array.from(data, (_, i) => 1 + (2 * i) / 131)
  const options = { x: 5.1, y: 4.7, radius: 2.31, error, annulus: [3.55, 4.86] as const }
  const frame = { width: 12, height: 11, data }
  // CircularAperture and CircularAnnulus, area_overlap and do_photometry(method='exact')
  for (const [masked, area, sum, sigma, skyArea, skySum, skySigma] of [
    [
      false,
      16.763852558820496,
      3600.4981543287267,
      7.349032642802528,
      34.61124042386412,
      7863.35399611866,
      10.350624108221774,
    ],
    [
      true,
      10.130868452603483,
      1747.9797761266436,
      5.401130069431231,
      18.09811257212532,
      1636.4494268084522,
      5.509797077470222,
    ],
  ] as const) {
    const result = aperturePhotometry(
      { ...frame, mask: Uint8Array.from(data, (v) => (masked && v > 230 ? 0 : 1)) },
      options,
    )
    expect(result.area).toBeCloseTo(area, 10)
    expect(result.sum).toBeCloseTo(sum, 9)
    expect(result.backgroundArea).toBeCloseTo(skyArea, 10)
    expect(result.flux).toBeCloseTo(sum - (area * skySum) / skyArea, 9)
    // sum(w_ap * w_sky * error**2) from the Photutils exact masks.
    const covariance = masked ? 3.2527673273729378e-6 : 0.0001036956427883791
    const ratio = area / skyArea
    expect(result.uncertainty).toBeCloseTo(
      Math.sqrt(sigma ** 2 + (ratio * skySigma) ** 2 - 2 * ratio * covariance),
      10,
    )
    expect(result.flags).toEqual(masked ? ['masked'] : [])
  }
})

it('flags lost sky and respects subpixel boundaries', () => {
  const image = { width: 1, height: 1, data: Float64Array.of(-2) }
  const result = aperturePhotometry(image, { x: 0, y: 0, radius: 0.1, error: 0.5 })
  expect(result.flux).toBeCloseTo(-2 * Math.PI * 0.01, 13)
  expect(result.snr).toBeCloseTo(-4, 12)
  const edge = aperturePhotometry(image, { x: 0, y: 0, radius: 1, annulus: [2, 3] })
  expect(edge.flags).toEqual(['edge', 'no-background'])
  expect(edge.flux).toBeNaN()
  expect(() => aperturePhotometry(image, { x: 0, y: 0, radius: 1, annulus: [0.9, 1] })).toThrow()
})

it('retains negative values and accounts for descending channels, widths, masks and missing bins', async () => {
  const cube: SpectralCube = {
    width: 3,
    height: 1,
    channels: 3,
    unit: 'Hz',
    intensityUnit: 'K',
    channel(i) {
      return {
        center: 1e12 - 2 * i,
        width: i + 1,
        source: {
          width: 3,
          height: 1,
          data: Float64Array.of(i + 1, NaN, i === 0 ? -2 : 1),
          mask: Uint8Array.of(i === 1 ? 0 : 1, 1, i === 2 ? 0 : 1),
        },
      }
    },
  }
  const m = await spectralMoments(cube)
  expect(m.moment0.data).toEqual(Float64Array.of(10, NaN, 0))
  expect(m.mean.data).toEqual(Float64Array.of(2, NaN, -0.5))
  expect(m.moment1.data[0]).toBe(1e12 - 3.6)
  expect(m.moment2.data[0]).toBeCloseTo(1.44, 12)
  expect(m.coverage).toEqual(Uint32Array.of(2, 0, 2))
  expect(m.moment1.mask).toEqual(Uint8Array.of(1, 0, 0))
  expect(m.moment0.mask).toEqual(Uint8Array.of(1, 0, 1))
  const s = await extractSpectrum(cube, { x: 0, y: 0 })
  expect(s.values).toEqual(Float64Array.of(1, NaN, 3))
  await expect(spectralMoments(cube, { maxWorkingBytes: 119 })).rejects.toThrow(/maxWorkingBytes/)
  await expect(
    extractSpectrum(cube, { x: 0, y: 0 }, { signal: AbortSignal.abort() }),
  ).rejects.toThrow()
})

it('preserves narrow variances after a large gap with missing or zero intensities', async () => {
  const cube: SpectralCube = {
    width: 3,
    height: 1,
    channels: 3,
    unit: 'Hz',
    channel(i) {
      return {
        center: i === 0 ? 1e9 : 1.1e9 + (i - 1),
        width: 1,
        source: {
          width: 3,
          height: 1,
          data: i === 0 ? Float64Array.of(NaN, 0, 5) : new Float64Array(3).fill(i === 1 ? 1 : 8),
          mask: Uint8Array.of(1, 1, i === 0 ? 0 : 1),
        },
      }
    },
  }
  const result = await spectralMoments(cube, { maxWorkingBytes: 120 })
  expect(result.coverage).toEqual(Uint32Array.of(2, 3, 2))
  expect(result.moment2.data).toEqual((await spectralMoments(cube, { start: 1 })).moment2.data)
  for (const value of result.moment2.data) expect(value).toBeCloseTo(8 / 81, 14)
})

it('preserves signed line moments after a gap and through empty channels', async () => {
  const values = [0, -1 + 1e-8, 1, NaN, 0, 1]
  const cube: SpectralCube = {
    width: 1,
    height: 1,
    channels: values.length,
    unit: 'Hz',
    channel(i) {
      return {
        center: i === 0 ? 0 : 1e12 + i - 1,
        width: 1,
        source: { width: 1, height: 1, data: Float64Array.of(values[i] ?? NaN) },
      }
    },
  }
  const result = await spectralMoments(cube, { maxWorkingBytes: 40 })
  const sum = 1 + 1e-8
  // About 1 THz, the nonzero channels have offsets 0, 1 and 4 Hz.
  expect(result.coverage[0]).toBe(5)
  expect(result.moment1.data[0]).toBe(1e12 + 5 / sum)
  expect(result.moment2.data[0]).toBeCloseTo(17 / sum - (5 / sum) ** 2, 12)
})

it('does not translate a signed line into a distant empty channel', async () => {
  const cube: SpectralCube = {
    width: 1,
    height: 1,
    channels: 3,
    unit: 'Hz',
    channel(i) {
      const value = i === 0 ? -1 + 1e-8 : i === 1 ? 1 : NaN
      return {
        center: i === 2 ? 1e16 : i,
        width: 1,
        source: { width: 1, height: 1, data: Float64Array.of(value) },
      }
    },
  }
  const pair = await spectralMoments(cube, { end: 2 })
  const all = await spectralMoments(cube)
  expect(all.moment1.data).toEqual(pair.moment1.data)
  expect((all.moment2.data[0] ?? NaN) / (pair.moment2.data[0] ?? NaN)).toBeCloseTo(1, 14)
})

it.each([0, Number.EPSILON])(
  'handles signed moments at and after a residual of %s',
  async (residual) => {
    const cube: SpectralCube = {
      width: 1,
      height: 1,
      channels: 3,
      unit: 'Hz',
      channel(i) {
        return {
          center: 1e12 + i,
          width: 1,
          source: { width: 1, height: 1, data: Float64Array.of(i === 0 ? -1 + residual : 1) },
        }
      },
    }
    const pair = await spectralMoments(cube, { end: 2 })
    expect(pair.moment0.data[0]).toBe(residual)
    expect(pair.moment0.mask[0]).toBe(1)
    const shift = residual ? 1 / residual : NaN
    expect(pair.moment1.data[0]).toBe(1e12 + shift)
    expect(pair.moment2.data[0]).toBe(shift - shift * shift)
    expect(pair.moment1.mask[0]).toBe(residual ? 1 : 0)
    expect(pair.moment2.mask[0]).toBe(residual ? 1 : 0)

    const result = await spectralMoments(cube)
    expect(result.moment0.data[0]).toBe(1 + residual)
    expect(result.moment1.data[0]).toBe(1e12 + 3)
    expect(result.moment2.data[0]).toBeCloseTo(-4, 13)
    expect(result.moment2.mask[0]).toBe(1)
  },
)

it.each(['raw', 'GZIP_2'] as const)(
  'applies Float64 scaling once in %s FITS spectra and exported cutouts',
  async (compression) => {
    const source = {
      dimensions: [2, 1, 2],
      values: Float64Array.of(1, 2, 3, 4 + 2 ** -40),
      bscale: 2,
      bzero: 10,
      header: { CTYPE3: 'FREQ', CUNIT3: 'Hz', CRVAL3: 4, CRPIX3: 1, CDELT3: 2 },
    }
    const input =
      compression === 'raw'
        ? await encodeFits(source)
        : await encodeFitsCompressed({ ...source, compression })
    const hdu = compression === 'raw' ? 0 : 1
    const image = await (await openFits(input)).openImage(hdu)
    const spectrum = await extractSpectrum(fitsSpectralCube(image), { x: 0, y: 0 })
    expect(spectrum.values).toEqual(Float64Array.of(12, 16))

    const region = { x: 0, y: 0, width: 2, height: 1 }
    const cutout = await encodeFitsCutout(input, { ...region, hdu, higherAxisIndices: [1] })
    const exported = await (await openFits(cutout)).openImage(0)
    expect(exported.bscale).toBe(1)
    expect(exported.bzero).toBe(0)
    const reopened = await extractSpectrum(fitsSpectralCube(exported), { x: 1, y: 0 })
    expect(reopened.values[0]).toBe(18 + 2 ** -39)
    // Inspect the output bytes independently of the reader's sample conversion.
    const data = new DataView(cutout.buffer, cutout.byteOffset + exported.hdu.dataByteOffset)
    expect(data.getFloat64(0)).toBe(16)
    expect(data.getFloat64(8)).toBe(18 + 2 ** -39)
  },
)

it('keeps the selected channel, rest frequency and units in a single-channel FITS cutout', async () => {
  const input = await encodeFits({
    dimensions: [2, 2, 3],
    values: Float32Array.from({ length: 12 }, (_, i) => i),
    header: {
      CTYPE3: 'FREQ',
      CUNIT3: 'Hz',
      CRVAL3: 1_400_000_000,
      CDELT3: -120,
      CRPIX3: 1,
      RESTFREQ: 1_420_405_751,
      BUNIT: 'Jy/beam',
    },
  })
  const cutout = await encodeFitsCutout(input, {
    x: 1,
    y: 0,
    width: 1,
    height: 2,
    higherAxisIndices: [2],
  })
  const image = await (await openFits(cutout)).openImage(0)
  expect(image.hdu.dimensions).toEqual([1, 2, 1])
  expect(createSpectralAxis(image.hdu).restFrequencyHz).toBe(1_420_405_751)
  const cube = fitsSpectralCube(image)
  const spectrum = await extractSpectrum(cube, { x: 0, y: 1 })
  expect(spectrum.coordinates).toEqual(Float64Array.of(1_399_999_760))
  expect(spectrum.values).toEqual(Float64Array.of(11))
  expect(spectrum.intensityUnit).toBe('Jy/beam')
  expect((await spectralMoments(cube)).moment0.data).toEqual(Float64Array.of(1080, 1320))

  // A 2D slice still has the original header, but no longer knows its channel index.
  const slice = await (await openFits(input)).openImageSlice(0, [2])
  expect(() => fitsSpectralCube(slice)).toThrow(/openImage/)
})

it('reads only the selected FITS region and spectral slab', async () => {
  const doc = await openFits(
    await encodeFits({
      dimensions: [9, 10, 5],
      values: Float32Array.from({ length: 450 }, (_, i) => Math.floor(i / 90) + 1),
      header: { CTYPE3: 'VRAD', CUNIT3: 'km/s', CRVAL3: -1, CDELT3: 2, CRPIX3: 1, BUNIT: 'K' },
    }),
  )
  const cube = fitsSpectralCube(await doc.openImage(0))
  const before = doc.sourceBytesRead
  const maps = await spectralMoments(cube, {
    start: 1,
    end: 4,
    region: { x: 2, y: 3, width: 2, height: 2 },
  })
  expect(doc.sourceBytesRead - before).toBe(48)
  expect(maps.moment0.data[0]).toBe(18)
  expect(maps.moment1.data[0]).toBeCloseTo(31 / 9, 10)
  const spectrum = await extractSpectrum(cube, { x: 3.2, y: 4.1, radius: 1.2 })
  expect(spectrum.values[4]).toBeCloseTo(5 * Math.PI * 1.44, 10)
  expect(spectrum.coordinates).toEqual(Float64Array.of(-1, 1, 3, 5, 7))
  expect(spectrum.intensityUnit).toBe('K')
})
