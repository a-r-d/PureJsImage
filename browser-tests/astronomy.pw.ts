import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { createCelestialWcs } from '../src/scientific/astronomy/wcs.ts'
import { openFits } from '../src/scientific/readers/fits.ts'
import { encodeFitsCompressed } from '../src/scientific/writers/fits.ts'

async function download(page: Page, format: 'PNG' | 'FITS') {
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: `Save ${format}` }).click()
  return readFile(await (await pending).path())
}

test('maps Hubble filters to RGB and changes contrast without changing measurements', async ({
  page,
}) => {
  await page.goto('/astronomy/')
  const canvas = page.locator('#sky-image')
  const values = page.locator('#sky-values span')
  await expect(values).toHaveText(['R 287', 'G 115', 'B 68'])
  await expect(page.locator('#sky-info')).toContainText('696 × 472')
  const first = await canvas.screenshot()
  await page.getByRole('button', { name: 'Linear' }).click()
  await expect(page.locator('#sky-png')).toBeEnabled()
  expect(await canvas.screenshot()).not.toEqual(first)
  await expect(values).toHaveText(['R 287', 'G 115', 'B 68'])
  await page.locator('#sky-layer').selectOption('2')
  await expect(values).toHaveText(['68'])
  await canvas.press('ArrowUp')
  await expect(page.locator('#sky-xy')).toHaveText('X 349 Y 237')
  await canvas.press('Home')
  await expect(page.locator('#sky-xy')).toHaveText('X 1 Y 1')
  // Astropy WCS at the first FITS pixel, rounded to five decimal places.
  await expect(page.locator('#sky-coordinates')).toHaveText('RA 202.39132° Dec 47.13460°')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(page.locator('#sky-fit')).toHaveText('2×')
  await page.setViewportSize({ width: 360, height: 750 })
  await page.locator('#sky-nebula').click()
  await expect(page.locator('#sky-info')).toContainText('720 × 480')
  await expect(page.locator('#sky-tour')).toBeHidden()
  await expect(values).toHaveText('1802')
  await page.getByRole('button', { name: 'Gray', exact: true }).click()
  await expect(page.locator('#sky-png')).toBeEnabled()
  await expect(values).toHaveText('1802')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('guides a spiral arm cutout from RGB to blue and exports the same FITS samples', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 750 })
  await page.goto('/astronomy/')
  await page.getByRole('button', { name: 'Explore a spiral arm' }).click()
  await expect(page).toHaveURL(/#spiral-arm$/)
  const values = page.locator('#sky-values span')
  await expect(values).toHaveText(['R 1608', 'G 1014', 'B 938'])
  await page.reload()
  await expect(page.locator('#sky-xy')).toHaveText('X 145 Y 98')
  await expect(page.locator('#sky-coordinates')).toHaveText('RA 202.50243° Dec 47.22418°')
  await page.getByRole('button', { name: 'Isolate blue' }).click()
  await expect(values).toHaveText(['938'])
  await expect(page.getByRole('button', { name: 'Linear' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Lift the shadows' }).click()
  const png = await sharp(await download(page, 'PNG')).metadata()
  expect(png).toMatchObject({ width: 288, height: 196 })
  await expect(values).toHaveText(['938'])
  await expect(page.getByRole('button', { name: 'Magma' })).toHaveAttribute('aria-pressed', 'true')
  const bytes = await download(page, 'FITS')
  const { hdus } = await openFits(bytes)
  expect(hdus[0]).toMatchObject({ dimensions: [288, 196], bitpix: -64 })
  const sky = createCelestialWcs((await (await openFits(bytes)).openImage(0)).hdu).pixelToSky(
    144,
    97,
  )
  expect(sky.lon).toBeCloseTo(202.50243, 5)
  expect(sky.lat).toBeCloseTo(47.22418, 5)
  expect(bytes.readDoubleBE((hdus[0]?.dataByteOffset ?? 0) + (97 * 288 + 144) * 8)).toBe(938)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.getByRole('button', { name: 'Full galaxy' }).click()
  await expect(values).toHaveText(['R 287', 'G 115', 'B 68'])
  await page.getByRole('button', { name: 'Explore a spiral arm' }).click()
  await expect(values).toHaveText(['R 1608', 'G 1014', 'B 938'])
})

test('opens gzip-wrapped Rice tiles, exports a selected plane and distinguishes display PNG from FITS', async ({
  page,
}) => {
  await page.goto('/astronomy/')
  await expect(page.locator('#sky-fits')).toBeEnabled()
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' || request.url().includes('astropy'))
      requests.push(request.url())
  })
  await page.locator('#sky-file').setInputFiles('tests/fixtures/astro-tiles/astropy.fits.fz.gz')
  await expect(page.locator('#sky-info')).toContainText('7 × 5')
  await expect(page.locator('#sky-values span')).toHaveText('-265')
  await expect(page.locator('#sky-coordinates')).toBeEmpty()
  await page.locator('#sky-layer').selectOption('1')
  await expect(page.locator('#sky-values span')).toHaveText('120')
  await page.getByRole('button', { name: 'Linear' }).click()
  await page.locator('#sky-black').fill('0')
  await page.locator('#sky-white').fill('100')
  const png = await sharp(await download(page, 'PNG'))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(png.info).toMatchObject({ width: 7, height: 5 })
  // The largest value is at the end of the last FITS row, shown at top right.
  expect([...png.data.subarray(24, 28)]).toEqual([255, 255, 255, 255])
  expect([...png.data.subarray(112, 116)]).toEqual([0, 0, 0, 255])
  const bytes = await download(page, 'FITS')
  const doc = await openFits(bytes)
  expect(doc.hdus).toHaveLength(1)
  expect(doc.hdus[0]).toMatchObject({ dimensions: [7, 5], bitpix: -64 })
  const offset = doc.hdus[0]?.dataByteOffset ?? 0
  expect(Array.from({ length: 35 }, (_, i) => bytes.readDoubleBE(offset + i * 8))).toEqual(
    Array.from({ length: 35 }, (_, i) => (i + 35) * 11 - 452),
  )
  expect(requests).toEqual([])
})

test('opens lossless HCOMPRESS images and PLIO masks and exports their values', async ({
  page,
}) => {
  await page.goto('/astronomy/')
  await expect(page.locator('#sky-fits')).toBeEnabled()
  for (const compression of ['HCOMPRESS_1', 'PLIO_1'] as const) {
    const width = compression === 'HCOMPRESS_1' ? 9 : 11
    const values = Int32Array.from({ length: width * 7 }, (_, i) =>
      compression === 'HCOMPRESS_1' ? i - 40 : i % 3,
    )
    const bytes = await encodeFitsCompressed({ dimensions: [width, 7], values, compression })
    await page.locator('#sky-file').setInputFiles({
      name: 'field.fits.fz',
      mimeType: 'application/fits',
      buffer: Buffer.from(bytes),
    })
    await expect(page.locator('#sky-info')).toContainText(`${width} × 7`)
    const saved = await download(page, 'FITS')
    const hdu = (await openFits(saved)).hdus[0]
    if (!hdu) throw new Error('Missing FITS export')
    expect(hdu.dimensions).toEqual([width, 7])
    expect(Array.from(values, (_, i) => saved.readDoubleBE(hdu.dataByteOffset + i * 8))).toEqual([
      ...values,
    ])
  }
})

test('rejects invalid data and reads an ASDF cube and XISF components locally', async ({
  page,
}) => {
  await page.goto('/astronomy/')
  const file = page.locator('#sky-file')
  await expect(page.locator('#sky-fits')).toBeEnabled()
  await file.setInputFiles({
    name: 'bad.fits',
    mimeType: 'application/fits',
    buffer: Buffer.alloc(100),
  })
  await expect(page.locator('#sky-status')).toContainText(/reader|supported|recognize/i)
  await expect(page.locator('#sky-fits')).toBeDisabled()
  await file.setInputFiles('tests/fixtures/asdf/observations.asdf')
  await expect(page.locator('#sky-info')).toContainText('ASDF')
  await page.locator('#sky-dataset').selectOption('science/cube')
  await page.locator('#sky-layer').selectOption('1')
  await expect(page.locator('#sky-values span')).toHaveText('1.5')
  await file.setInputFiles('tests/fixtures/xisf/uint16-rgb-zlib.xisf')
  await expect(page.locator('#sky-info')).toContainText('XISF')
  await expect(page.locator('#sky-values span')).toHaveText(['R 144', 'G 1144', 'B 2144'])
})

test('opens the chosen Hubble observation from the homepage and downloads no FITS files until then', async ({
  page,
}) => {
  const files: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('.fits')) files.push(request.url())
  })
  await page.goto('/homepage.html')
  const gallery = page.getByRole('region', { name: 'Explore space and satellite images' })
  await gallery.scrollIntoViewIfNeeded()
  await expect
    .poll(() =>
      gallery
        .locator('img')
        .evaluateAll((images) =>
          images.map((image) => image instanceof HTMLImageElement && image.naturalWidth),
        ),
    )
    // The Sentinel-2 card comes first, then the two Hubble images.
    .toEqual([720, 696, 720])
  expect(files).toEqual([])
  await gallery.getByRole('link', { name: 'Explore the Pillars of Creation' }).click()
  await expect(page.locator('#sky-values span')).toHaveText('1802')
  expect(files.map((url) => new URL(url).pathname)).toEqual(['/fixtures/astronomy/nebula.fits'])
  await page.locator('#sky-galaxy').click()
  await expect(page).toHaveURL(/\/astronomy\/#galaxy$/)
  await expect(page.locator('#sky-info')).toContainText('696 × 472')
})

test('the FITS guide reads a numeric pixel from a cube and a 2D file', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['examples/recipes/fits-pixel.ts'],
    bundle: true,
    write: false,
  })
  const code = bundle.outputFiles[0]?.text
  if (!code) throw new Error('Missing FITS example bundle')
  await page.addScriptTag({ content: code })
  const picker = page.locator('input[type=file]')
  await picker.setInputFiles('docs-astro/public/demo-data/scientific/synthetic-cube.fits')
  await expect(page.locator('output')).toHaveText('Pixel (64, 48) = 148')
  await picker.setInputFiles('docs-astro/public/fixtures/astronomy/m51-f555w.fits')
  await expect(page.locator('output')).toHaveText('Pixel (192, 160) = 33.42880630493164')
})

test('keeps astronomy and FITS instructions in the reading column and code inside mobile screens', async ({
  page,
}) => {
  for (const guide of ['astronomy', 'fits']) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/scientific/${guide}/`)
    const article = page.locator('article.content')
    expect(await article.evaluate((node) => node.clientWidth)).toBeGreaterThan(600)
    await expect(
      page.getByRole('navigation', { name: 'Astronomy' }).locator('a[aria-current="page"]'),
    ).toHaveCount(1)
    await page.setViewportSize({ width: 375, height: 800 })
    if (guide === 'astronomy') {
      await expect(article.locator('#spectrum')).toBeVisible()
      await article.getByText('View the full example').click()
      await expect(article.locator('details pre code')).toContainText('encodeFitsCutout')
    }
    const examples = article.locator('pre')
    const exampleCount = guide === 'astronomy' ? 7 : 6
    await expect(examples).toHaveCount(exampleCount)
    await expect(article.getByRole('button', { name: /^Copy / })).toHaveCount(exampleCount)
    for (const example of await examples.all()) {
      const colors = await example
        .locator('code span')
        .evaluateAll((tokens) => new Set(tokens.map((token) => getComputedStyle(token).color)).size)
      expect(colors).toBeGreaterThan(1)
      expect(await example.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375)
  }
})
