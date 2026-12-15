import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { astroPlane, createCelestialWcs } from '../src/scientific/astronomy/index.ts'
import { openFits } from '../src/scientific/formats/fits.ts'
import { encodeFits, verifyFitsChecksums } from '../src/scientific/writers/fits.ts'

type Astronomy = typeof import('purejsimage/scientific/astronomy') &
  Pick<typeof import('purejsimage/streams'), 'webSink'> &
  typeof import('purejsimage/scientific/writers/fits') &
  typeof import('purejsimage/scientific/readers/fits') &
  typeof import('purejsimage/scientific/writers/asdf') &
  typeof import('purejsimage/scientific/writers/xisf') &
  Pick<typeof import('purejsimage/scientific/browser'), 'createScientificFileContext'> &
  Pick<typeof import('purejsimage/scientific/readers/asdf'), 'asdfReader'> &
  Pick<typeof import('purejsimage/scientific/readers/xisf'), 'xisfReader'>

test('public browser modules preserve samples through tiled FITS and calibrated sky processing', async ({
  page,
}) => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
 export * from 'purejsimage/scientific/astronomy'
 export { webSink } from 'purejsimage/streams'
 export * from 'purejsimage/scientific/writers/xisf'
 export * from 'purejsimage/scientific/writers/asdf'
 export { createScientificFileContext } from 'purejsimage/scientific/browser'
 export { xisfReader } from 'purejsimage/scientific/readers/xisf'
 export { asdfReader } from 'purejsimage/scientific/readers/asdf'
 export * from 'purejsimage/scientific/writers/fits'
 export * from 'purejsimage/scientific/readers/fits'
 `,
    },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = result.outputFiles[0]?.text
  if (!body) throw new Error('No browser build')
  await page.route('/astro-module.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body }),
  )
  await page.route('/astro-test.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Astro</title>' }),
  )
  await page.goto('/astro-test.html')
  const outcome = await page.evaluate(async (path) => {
    const app: Astronomy = await import(path)
    const width = 9,
      height = 11,
      region = { x: 0, y: 0, width, height }
    const values = Int16Array.from({ length: 99 }, (_, i) => i + 1)
    const header = {
      CTYPE1: 'RA---TAN',
      CTYPE2: 'DEC--TAN',
      CRVAL1: 22,
      CRVAL2: -5,
      CRPIX1: 5,
      CRPIX2: 6,
      CDELT1: -0.001,
      CDELT2: 0.001,
    }
    const formats = []
    for (const compression of ['RICE_1', 'GZIP_1', 'GZIP_2', 'PLIO_1', 'HCOMPRESS_1'] as const) {
      const bytes = await app.encodeFitsCompressed({
        dimensions: [width, height],
        values,
        compression,
        tile: [width, height],
        checksum: true,
        header,
      })
      const image = await (
        await app.openFits(bytes, { tileDecoders: app.fitsTileDecoders })
      ).openImage(1)
      const frame = await app.astroPlane(image).read(region)
      const valid = (await app.verifyFitsChecksums(bytes)).every(
        (h) => h.checksum === 'valid' && h.datasum === 'valid',
      )
      if (valid && values.every((v, i) => v === frame.data[i])) formats.push(compression)
    }
    const xisf = await app.encodeXisf({
      images: [
        {
          width,
          height,
          values: Uint16Array.from(values),
          compression: 'zlib',
          checksum: 'sha256',
          shuffle: true,
        },
      ],
    })
    const asdf = await app.encodeAsdf({
      arrays: [{ name: 'image', shape: [height, width], values: Float32Array.from(values) }],
      compression: 'zlib',
    })
    for (const [reader, file, id] of [
      [app.xisfReader, new File([xisf], 'obs.xisf'), 'image-0'],
      [app.asdfReader, new File([asdf], 'obs.asdf'), 'image'],
    ] as const) {
      const doc = await reader.open(app.createScientificFileContext(file))
      const plane = app.astroPlane(await doc.openDataset(id))
      const frame = await plane.read(region)
      if (values.every((v, i) => frame.data[i] === v)) formats.push(file.name)
      await doc.close?.()
    }
    const recording = {
      width,
      height,
      layout: 'MONO',
      pixelDepth: 16,
      frameCount: 1,
      frames: [Uint16Array.from(values)],
    } as const
    const ser = await app.openSer(await app.encodeSer(recording))
    const mono = await ser.readFrame(0)
    if (values.every((v, i) => mono.data[i] === v)) formats.push('ser')
    const controller = new AbortController()
    const stream = new WritableStream<Uint8Array>({
      write() {
        controller.abort()
        return new Promise<void>(() => {})
      },
    })
    const error = await app
      .writeSer({ ...recording, signal: controller.signal }, app.webSink(stream))
      .catch((reason: unknown) => reason)
    const source = { width, height, data: values }
    const corrected = app.calibrateFrame(source, {
      bias: { ...source, data: new Int16Array(99).fill(10) },
    })
    const stacked = await app.stackFrames([corrected, corrected, source], { method: 'median' })
    const wcs = app.createCelestialWcs({
      cards: Object.entries(header).map(([keyword, value]) => ({ keyword, value })),
    })
    const sky = await app.reprojectSky(
      { source: stacked, wcs },
      { width, height, wcs },
      { method: 'nearest' },
    )
    const point = app.aperturePhotometry(sky, { x: 4, y: 5, radius: 1, wcs })
    const sip = (terms: Record<string, number>) =>
      app.createCelestialWcs({
        cards: Object.entries({
          ...header,
          CTYPE1: 'RA---TAN-SIP',
          CTYPE2: 'DEC--TAN-SIP',
          A_ORDER: 2,
          B_ORDER: 2,
          ...terms,
        }).map(([keyword, value]) => ({ keyword, value })),
      })
    const masked = await app.reprojectSky(
      {
        source: { width: 3, height: 1, data: Float64Array.of(1, NaN, 3) },
        wcs: sip({ A_1_1: 0.01, A_2_0: 0.002 }),
      },
      { width: 3, height: 1, wcs: sip({ A_2_0: 0.002, A_1_1: 0.01 }) },
    )
    const cube = await app.encodeFits({
      dimensions: [1, 1, 4],
      values: Float64Array.of(0, -1 + 1e-8, 1, 1),
      header: { CTYPE3: 'VRAD', CUNIT3: 'm/s', CRPIX3: 1, CRVAL3: 0 },
    })
    const doc = await app.fitsReader.open(
      app.createScientificFileContext(new File([cube], 'velocity.fits')),
    )
    const axis = (await doc.openDataset('hdu-0')).descriptor.axes[2]
    const spectrum = app.fitsSpectralCube(await (await app.openFits(cube)).openImage(0))
    const moments = await app.spectralMoments({
      ...spectrum,
      channel(i) {
        return { ...spectrum.channel(i), center: i === 0 ? 0 : 1e12 + i - 1 }
      },
    })
    const healpix = await app.encodeFits({
      extensions: [
        {
          kind: 'binary',
          header: {
            PIXTYPE: 'HEALPIX',
            ORDERING: 'NESTED',
            NSIDE: 1,
            COORDSYS: 'C',
            RADESYS: 'FK4',
            EQUINOX: 1950,
          },
          columns: [{ format: 'E' }],
          rows: Array.from({ length: 12 }, (_, i) => [i]),
        },
      ],
    })
    const map = await app.openHealpixMap(await (await app.openFits(healpix)).openTable(1))
    const center = app.healpixCenter(2, 0, 'RING')
    const ramp = { width: 16, height: 1000, data: new Uint16Array(16_000) }
    for (let i = 0; i < ramp.data.length; i++) ramp.data[i] = i % ramp.width
    const horizontal = app.zScale(ramp)
    for (let i = 0; i < ramp.data.length; i++) ramp.data[i] = Math.floor(i / ramp.width)
    return {
      formats,
      frame: map.frame,
      mask: [...masked.mask],
      axis,
      variance: moments.moment2.data[0],
      skyCells: app.healpixCone(2, center.lon, center.lat, 180, { ordering: 'RING' }).length,
      nearFullSky: app.healpixCone(2, center.lon, center.lat, 179.999999).length,
      cancelled: controller.signal.aborted && error === controller.signal.reason && !stream.locked,
      horizontal,
      vertical: app.zScale(ramp),
      flux: point.flux,
      sky: point.sky,
      coverage: stacked.coverage[0],
      first: sky.data[0],
    }
  }, '/astro-module.js')
  expect(outcome.formats).toEqual([
    'RICE_1',
    'GZIP_1',
    'GZIP_2',
    'PLIO_1',
    'HCOMPRESS_1',
    'obs.xisf',
    'obs.asdf',
    'ser',
  ])
  expect(outcome.frame).toBe('FK4')
  expect(outcome.mask).toEqual([1, 0, 1])
  expect(outcome.axis).toMatchObject({ kind: 'spectral', coordinates: { type: 'linear', step: 1 } })
  expect(outcome.variance).toBeCloseTo(-4, 5)
  expect(outcome.skyCells).toBe(48)
  expect(outcome.nearFullSky).toBe(47)
  expect(outcome.cancelled).toBe(true)
  expect(outcome.horizontal).toEqual([0, 15])
  expect(outcome.vertical).toEqual([0, 999])
  expect(outcome.first).toBe(-9)
  expect(outcome.coverage).toBe(3)
  expect(outcome.flux).toBeCloseTo(40 * Math.PI, 9)
  expect(outcome.sky?.lon).toBeCloseTo(22, 10)
})

test('cube demo rejects a different file before parsing it', async ({ page }) => {
  await page.route('https://raw.githubusercontent.com/**', (route) =>
    route.fulfill({ body: 'wrong data', headers: { 'Access-Control-Allow-Origin': '*' } }),
  )
  await page.goto('/astronomy/cube/')
  await expect(page.locator('#status')).toContainText('does not match')
  await expect(page.locator('#save')).toBeDisabled()
})

test('explore an independently verified L1448 spectrum and save an integrated FITS map', async ({
  page,
}) => {
  const path = process.env.PJI_L1448
  test.skip(!path, 'Optional real observation. See benchmark/astronomy/README.md.')
  if (!path) return
  const bytes = await readFile(path)
  await page.route('https://raw.githubusercontent.com/**', (route) =>
    route.fulfill({ body: bytes, headers: { 'Access-Control-Allow-Origin': '*' } }),
  )
  await page.goto('/astronomy/cube/')
  await expect(page.locator('#status')).toContainText('Verified FITS', { timeout: 30000 })
  await page.locator('#mode').selectOption('moment0')
  await expect(page.locator('#pixel')).toContainText('2330.11')
  await page.locator('#map').press('ArrowLeft')
  await expect(page.locator('#pixel')).toContainText('X 51')
  await page.locator('#radius').fill('3')
  await expect(page.locator('#sum')).toContainText('28.27')
  const pending = page.waitForEvent('download')
  await page.locator('#save').click()
  const doc = await openFits(await readFile(await (await pending).path()))
  const plane = await doc.openImage(0)
  expect(plane.sizeX).toBe(105)
  for await (const block of plane.readPlane({ x: 52, y: 52, z: 0, t: 0, width: 1, height: 1 })) {
    expect(new DataView(block.data.buffer, block.data.byteOffset).getFloat64(0)).toBeCloseTo(
      2330.109787825111,
      7,
    )
  }
})

test('opens local HDUs, selects polarization and rescales a descending frequency axis before export', async ({
  page,
}) => {
  const sky = {
    CTYPE1: 'RA---TAN',
    CTYPE2: 'DEC--TAN',
    CRVAL1: 40,
    CRVAL2: 30,
    CRPIX1: 2,
    CRPIX2: 2,
    CDELT1: -0.001,
    CDELT2: 0.001,
  }
  const bytes = await encodeFits({
    dimensions: [2, 2, 1],
    values: Float32Array.of(1, 2, 3, 4),
    header: { CTYPE3: 'WAVE', CUNIT3: 'nm', CRPIX3: 1, CRVAL3: 470, CDELT3: 1 },
    extensions: [
      {
        dimensions: [3, 2, 2, 3],
        values: Float64Array.from({ length: 36 }, (_, i) => 2 * (i - 10)),
        bscale: 0.5,
        bzero: 10,
        header: {
          ...sky,
          EXTNAME: 'SCI',
          CTYPE3: 'STOKES',
          CTYPE4: 'FREQ',
          CUNIT4: 'MHz',
          CRVAL4: 1400,
          CRPIX4: 1,
          CDELT4: -2,
          BUNIT: 'K',
        },
      },
    ],
  })
  await page.route('https://raw.githubusercontent.com/**', (route) => route.abort())
  await page.goto('/astronomy/cube/')
  await page
    .locator('#local')
    .setInputFiles({ name: 'radio.fits', mimeType: 'application/fits', buffer: Buffer.from(bytes) })
  await expect(page.locator('#velocity')).toContainText('470 nm')
  await expect(page.locator('#fixed')).toBeHidden()
  await expect(page.locator('#status')).toContainText('Export without sky')
  await page.locator('#hdu').selectOption('1')
  await expect(page.locator('#velocity')).toContainText('1398 MHz')
  await expect(page.locator('#fixed')).toBeVisible()
  await page.locator('#fixed').fill('1')
  await page.locator('#fixed').press('Tab')
  await expect(page.locator('#pixel')).toContainText('22.0000 K')
  await page.locator('#unit').selectOption('GHz')
  await expect(page.locator('#velocity')).toContainText('1.398 GHz')
  await page.locator('#mode').selectOption('moment0')
  await expect(page.locator('#pixel')).toContainText('0.132000 K GHz')
  const pending = page.waitForEvent('download')
  await page.locator('#save').click()
  const saved = await readFile(await (await pending).path())
  expect(await verifyFitsChecksums(saved)).toEqual([
    { hdu: 0, checksum: 'valid', datasum: 'valid' },
  ])
  const image = await (await openFits(saved)).openImage(0)
  expect(image.hdu.dimensions).toEqual([3, 2])
  expect(image.channels[0]?.unit).toBe('K GHz')
  expect(createCelestialWcs(image.hdu).pixelToSky(1, 1).lon).toBeCloseTo(40, 9)
  expect((await astroPlane(image).read({ x: 1, y: 1, width: 1, height: 1 })).data[0]).toBeCloseTo(
    0.132,
    10,
  )
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.locator('#local').setInputFiles({
    name: 'other.fits',
    mimeType: 'application/fits',
    buffer: Buffer.from(await encodeFits({ dimensions: [2, 2], values: new Uint8Array(4) })),
  })
  await expect(page.locator('#status')).toContainText('three or four axes')
  await expect(page.locator('#save')).toBeDisabled()
  await expect(page.locator('#pixel')).toBeEmpty()
})

test('handles a spectral axis stored along rows and a missing channel', async ({ page }) => {
  const bytes = await encodeFits({
    dimensions: [3, 2, 2],
    values: Float32Array.from({ length: 12 }, (_, i) => (i === 10 ? NaN : i)),
    header: { CTYPE1: 'VRAD', CRPIX1: 1, CRVAL1: 0, CDELT1: 1000, CUNIT1: 'm/s', BUNIT: 'K' },
  })
  await page.route('https://raw.githubusercontent.com/**', (route) => route.abort())
  await page.goto('/astronomy/cube/')
  await page
    .locator('#local')
    .setInputFiles({ name: 'line.fits', mimeType: 'application/fits', buffer: Buffer.from(bytes) })
  await expect(page.locator('#pixel')).toContainText('No data')
  await page.locator('#unit').selectOption('km/s')
  await page.locator('#channel').fill('2')
  await expect(page.locator('#velocity')).toContainText('2 km/s')
  await expect(page.locator('#pixel')).toContainText('11.0000 K')
  await page.locator('#mode').selectOption('moment0')
  await expect(page.locator('#pixel')).toContainText('20.0000 K km/s')
})
