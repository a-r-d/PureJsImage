import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { openFits } from '../src/scientific/formats/fits.ts'

type Astronomy = typeof import('purejsimage/scientific/astronomy') &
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
    const ser = await app.openSer(
      await app.encodeSer({
        width,
        height,
        layout: 'MONO',
        pixelDepth: 16,
        frameCount: 1,
        frames: [Uint16Array.from(values)],
      }),
    )
    const mono = await ser.readFrame(0)
    if (values.every((v, i) => mono.data[i] === v)) formats.push('ser')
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
    return {
      formats,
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
