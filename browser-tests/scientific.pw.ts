import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { createGeneratedFourDStemFixture } from '../benchmark/four-d-stem/generated-fixture.ts'

const canvasSignature = async (page: Page): Promise<number> =>
  page.locator('#scientific-canvas').evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement))
      throw new Error('Scientific output is not a canvas')
    const context = element.getContext('2d')
    if (!context) throw new Error('Scientific canvas context is unavailable')
    const pixels = context.getImageData(0, 0, element.width, element.height).data
    let signature = 0
    for (let index = 0; index < pixels.length; index += 97) {
      signature = (Math.imul(signature, 33) + (pixels[index] ?? 0)) >>> 0
    }
    return signature
  })

const mrcVolumeFixture = (): Buffer => {
  const output = Buffer.alloc(1_024 + 2 * 2 * 3 * 2)
  const integer = (offset: number, value: number): void => {
    output.writeInt32LE(value, offset)
  }
  const real = (offset: number, value: number): void => {
    output.writeFloatLE(value, offset)
  }
  integer(0, 2)
  integer(4, 2)
  integer(8, 3)
  integer(12, 1)
  integer(28, 2)
  integer(32, 2)
  integer(36, 3)
  real(40, 2)
  real(44, 2)
  real(48, 3)
  real(52, 90)
  real(56, 90)
  real(60, 90)
  integer(64, 1)
  integer(68, 2)
  integer(72, 3)
  output.write('MAP ', 208, 'ascii')
  output.set([0x44, 0x44, 0, 0], 212)
  for (let index = 0; index < 12; index += 1) output.writeInt16LE(index, 1_024 + index * 2)
  return output
}

test('opens, maps, and locally reloads GSF, ENVI, FITS, and MRC rasters', async ({ page }) => {
  const externalRequests: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.protocol !== 'blob:' && url.hostname !== '127.0.0.1') {
      externalRequests.push(request.url())
    }
  })

  await page.goto('/scientific/')
  await expect(page.getByRole('heading', { name: 'Open a scientific raster' })).toBeVisible()
  await expect(page.locator('#scientific-status')).toHaveText(
    'Rendered locally from native numeric samples.',
    { timeout: 15_000 },
  )
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('128 × 96')
  await expect(page.locator('#scientific-metric-physical')).toContainText('12.8 µm × 9.6 µm')
  await expect(page.locator('#scientific-metric-samples')).toContainText('float32 · m')
  await expect(page.locator('#scientific-metric-time')).toContainText('ms')
  const surfaceSignature = await canvasSignature(page)
  expect(surfaceSignature).not.toBe(0)
  await page.locator('#scientific-relief').uncheck()
  await expect(async () => expect(await canvasSignature(page)).not.toBe(surfaceSignature)).toPass()

  const localGsf = await readFile('docs-astro/public/demo-data/scientific/synthetic-afm.gsf')
  await page.locator('#scientific-gsf-file').setInputFiles({
    name: 'local-surface.gsf',
    mimeType: 'application/octet-stream',
    buffer: localGsf,
  })
  await expect(page.locator('#scientific-metric-name')).toContainText('local-surface.gsf')
  await expect(page.locator('#scientific-metric-bytes-label')).toHaveText('Source size')

  await page.getByRole('tab', { name: 'ENVI raster' }).click()
  await page.getByRole('button', { name: 'Load synthetic ENVI cube' }).click()
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('96 × 64 × 16')
  await expect(page.locator('#scientific-metric-detail')).toHaveText('16 spectral bands')
  await expect(page.locator('#scientific-metric-bytes-label')).toHaveText('Source size')
  await expect(page.locator('#scientific-selection')).toHaveText('Band 9 of 16, 722 Nanometers')
  await page.locator('#scientific-wavelength').fill('10')
  await expect(page.locator('#scientific-selection')).toHaveText('Band 11 of 16, 809 Nanometers')
  await page.locator('#scientific-display-mode').selectOption('composite')
  await expect(page.locator('#scientific-selection')).toHaveText(
    'R band 11 (809 Nanometers); G band 7 (641 Nanometers); B band 3 (501 Nanometers)',
  )
  await expect(page.locator('#scientific-relief-controls')).toHaveAttribute('hidden', '')

  await page.getByRole('button', { name: 'Load synthetic classification map' }).click()
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('160 × 120')
  await expect(page.locator('#scientific-metric-detail')).toHaveText('4 declared classes')
  await expect(page.locator('#scientific-selection')).toHaveText('ENVI Classification · 4 classes')
  await expect(page.locator('#scientific-display-mode-field')).toHaveAttribute('hidden', '')

  const [header, data] = await Promise.all([
    readFile('docs-astro/public/demo-data/scientific/synthetic-hyperspectral.hdr'),
    readFile('docs-astro/public/demo-data/scientific/synthetic-hyperspectral.bin'),
  ])
  const institutionalHeader = Buffer.from(
    header.toString('utf8').replace('header offset = 0\n', ''),
    'utf8',
  )
  await page.locator('#scientific-envi-header').setInputFiles({
    name: 'M3G20081129T171431_V03_RDN.HDR.txt',
    mimeType: 'text/plain',
    buffer: institutionalHeader,
  })
  await page.locator('#scientific-envi-data').setInputFiles({
    name: 'local-cube.bin',
    mimeType: 'application/octet-stream',
    buffer: data,
  })
  await expect(page.locator('#scientific-open-envi')).toBeEnabled()
  await page.locator('#scientific-open-envi').click()
  await expect(page.locator('#scientific-metric-name')).toHaveText(
    'M3G20081129T171431_V03_RDN.HDR.txt + local-cube.bin',
  )
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('96 × 64 × 16')

  await page.getByRole('tab', { name: 'FITS image arrays' }).click()
  await page.getByRole('button', { name: 'Load synthetic FITS cube' }).click()
  await expect(page.locator('#scientific-metric-name')).toHaveText('synthetic-cube.fits')
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('128 × 96 × 3')
  await expect(page.locator('#scientific-metric-bytes-label')).toHaveText('Source size')
  await expect(page.locator('#scientific-selection')).toHaveText('HDU 0, XY slice 1')
  await expect(page.locator('#scientific-slice-axis option[value="xz"]')).toHaveAttribute(
    'disabled',
    '',
  )
  await expect(page.locator('#scientific-slice-axis option[value="yz"]')).toHaveAttribute(
    'disabled',
    '',
  )
  await page.locator('#scientific-slice-index').fill('2')
  await expect(page.locator('#scientific-selection')).toHaveText('HDU 0, XY slice 3')

  const thirdSlice = await canvasSignature(page)
  const cube = await readFile('docs-astro/public/demo-data/scientific/synthetic-cube.fits')
  const end = cube.indexOf('END'.padEnd(80))
  expect(end).toBeGreaterThan(0)
  expect(end + 3 * 80).toBeLessThanOrEqual(2880)
  cube.write(
    ["ORIGIN  = 'First system'", "ORIGIN  = 'Second system'", 'END']
      .map((line) => line.padEnd(80))
      .join(''),
    end,
    'ascii',
  )
  await page.locator('#scientific-fits-file').setInputFiles({
    name: 'two-origins.fits',
    mimeType: 'application/fits',
    buffer: cube,
  })
  await expect(page.locator('#scientific-metric-name')).toHaveText('two-origins.fits')
  await expect(page.locator('#scientific-selection')).toHaveText('HDU 0, XY slice 1')
  await page.locator('#scientific-slice-index').fill('2')
  await expect(page.locator('#scientific-selection')).toHaveText('HDU 0, XY slice 3')
  expect(await canvasSignature(page)).toBe(thirdSlice)

  await page.getByRole('tab', { name: 'MRC volumes' }).click()
  await page.locator('#scientific-mrc-file').setInputFiles({
    name: 'local-volume.mrc',
    mimeType: 'application/octet-stream',
    buffer: mrcVolumeFixture(),
  })
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('2 × 2 × 3')
  await expect(page.locator('#scientific-slice-axis option[value="xz"]')).not.toHaveAttribute(
    'disabled',
    '',
  )
  await expect(page.locator('#scientific-slice-axis option[value="yz"]')).not.toHaveAttribute(
    'disabled',
    '',
  )
  await page.locator('#scientific-slice-axis').selectOption('xz')
  await expect(page.locator('#scientific-selection')).toHaveText('XZ slice 1')
  await page.locator('#scientific-slice-axis').selectOption('yz')
  await expect(page.locator('#scientific-selection')).toHaveText('YZ slice 1')
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download PNG' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('purejsimage-scientific-display.png')
  expect(externalRequests).toEqual([])
})

test('opens a local file through the generated generic reader catalog', async ({ page }) => {
  const mutatingRequests: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.method() !== 'HEAD') {
      mutatingRequests.push(`${request.method()} ${request.url()}`)
    }
  })
  const localGsf = await readFile('docs-astro/public/demo-data/scientific/synthetic-afm.gsf')
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  await page.locator('#scientific-generic-files').setInputFiles({
    name: 'catalog-surface.gsf',
    mimeType: 'application/octet-stream',
    buffer: localGsf,
  })
  await expect(page.locator('#scientific-generic-primary')).toBeEnabled()
  await page.locator('#scientific-open-generic').click()
  await expect(page.locator('#scientific-metric-name')).toContainText('catalog-surface.gsf')
  await expect(page.locator('#scientific-status')).toHaveText(
    'Rendered locally from native numeric samples.',
  )
  await expect(page.locator('#scientific-metric-physical')).toContainText(
    'Gwyddion Simple Field · purejsimage/gsf',
  )
  await expect(page.locator('#scientific-generic-axis-controls')).toBeVisible()

  const fixture = createGeneratedFourDStemFixture()
  await page.locator('#scientific-generic-files').setInputFiles([
    {
      name: 'fixture.mib',
      mimeType: 'application/x-merlin-mib',
      buffer: Buffer.from(fixture.mib),
    },
    { name: 'fixture.hdr', mimeType: 'text/plain', buffer: Buffer.from(fixture.hdr) },
  ])
  await page.locator('#scientific-open-generic').click()
  await expect(page.locator('#scientific-metric-physical')).toContainText(
    'Quantum Detectors Merlin MIB · purejsimage/mib',
  )
  await expect(page.locator('#scientific-generic-axis-x')).toHaveValue('kx')
  await expect(page.locator('#scientific-generic-axis-y')).toHaveValue('ky')
  await expect(page.locator('#scientific-generic-fixed-axes')).toContainText('Scan X index')
  await expect(page.locator('#scientific-generic-fixed-axes')).toContainText('Scan Y index')
  expect(mutatingRequests).toEqual([])
})

for (const [name, file, reader] of [
  ['depth.png', 'depth.png', 'png'],
  ['imagej.tif', 'imagej.tif', 'tiff'],
  ['image06.ozx', 'image06.ozx', 'ome-zarr'],
  ['array.h5', 'signal.nxs', 'hdf5'],
  ['signal.nxs', 'signal.nxs', 'nexus'],
  ['climate.nc', 'climate.nc', 'netcdf4'],
  ['pyramid.ims', 'pyramid.ims', 'ims'],
  ['image.bcf', 'image.bcf', 'bcf'],
  ['spectra.zspy', 'spectra.zspy', 'zspy'],
  ['spectra.hspy', 'spectra.hspy', 'hspy'],
  ['matrix.mat', 'matrix.mat', 'mat'],
  ['volume.bdv.h5', 'volume.bdv.h5', 'bdv'],
  ['scaled.bdv.h5', 'scaled.bdv.h5', 'bdv'],
  ['compressed.npz', 'compressed.npz', 'npz'],
  ['stack.lif', 'stack.lif', 'lif'],
  ['channels.lif', 'channels.lif', 'lif'],
  ['mosaic.czi', 'mosaic.czi', 'czi'],
  ['lossless.nd2', 'lossless.nd2', 'nd2'],
  ['positions.nd2', 'positions.nd2', 'nd2'],
  ['strips.ndpi', 'strips.ndpi', 'ndpi'],
  ['indexed.ndpi', 'indexed.ndpi', 'ndpi'],
  ['frames.nd2', 'frames.nd2', 'nd2'],
  ['stack.czi', 'stack.czi', 'czi'],
  ['slide.ndpi', 'slide.ndpi', 'ndpi'],
] as const) {
  test(`opens local scientific container ${name}`, async ({ page }) => {
    await page.goto('/scientific/')
    await page.getByRole('tab', { name: 'All package readers' }).click()
    await page.locator('#scientific-generic-files').setInputFiles({
      name,
      mimeType: 'application/octet-stream',
      buffer: await readFile(`tests/fixtures/scientific-containers/${file}`),
    })
    await expect(page.locator('#scientific-generic-primary')).toBeEnabled()
    await page.locator('#scientific-open-generic').click()
    await expect(page.locator('#scientific-status')).toHaveText(
      'Rendered locally from native numeric samples.',
    )
    await expect(page.locator('#scientific-metric-physical')).toContainText(`purejsimage/${reader}`)
    if (file === 'matrix.mat') {
      await expect(page.locator('#scientific-metric-dimensions')).toHaveText('3 × 2')
    }
    if (file === 'pyramid.ims') {
      await expect(page.locator('#scientific-generic-axis-x')).toHaveValue('x')
      await expect(page.locator('#scientific-generic-axis-y')).toHaveValue('y')
      await expect(page.locator('#scientific-metric-dimensions')).toHaveText('3 × 3')
    }
  })
}

test('opens local scientific container planes in the referenced OME-TIFF file', async ({
  page,
}) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  const files = page.locator('#scientific-generic-files')
  const open = page.locator('#scientific-open-generic')
  const folder = 'tests/fixtures/scientific-containers'
  await files.setInputFiles(`${folder}/a.ome.tif`)
  await open.click()
  await expect(page.locator('#scientific-status')).toHaveAttribute('data-error', 'true')
  await files.setInputFiles([`${folder}/a.ome.tif`, `${folder}/b.ome.tif`])
  await open.click()
  await expect(page.locator('#scientific-metric-physical')).toContainText('purejsimage/ome-tiff')
  await page.locator('#scientific-range-mode').selectOption('dataset')
  const range = page.locator('#scientific-metric-range')
  await expect(range).toHaveText('1.00000–4.00000')
  await page.locator('#scientific-generic-fixed-axes input[max="1"]').fill('1')
  await expect(range).toHaveText('101.000–104.000')
})

test('detects local scientific containers by ENVI companion name and NPY signature', async ({
  page,
}) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  const files = page.locator('#scientific-generic-files')
  const open = page.locator('#scientific-open-generic')
  const mimeType = 'application/octet-stream'
  const header =
    'ENVI\nsamples = 2\nlines = 1\nbands = 1\nfile type = ENVI Standard\ndata type = 1\ninterleave = bsq\nbyte order = 0\n'
  await files.setInputFiles([
    { name: 'pair.hdr', mimeType, buffer: Buffer.from(header) },
    { name: 'pair.raw', mimeType, buffer: Buffer.from([1, 101]) },
  ])
  await open.click()
  const reader = page.locator('#scientific-metric-physical')
  await expect(reader).toContainText('purejsimage/envi')
  await expect(page.locator('#scientific-status')).toHaveText(
    'Rendered locally from native numeric samples.',
  )
  const array = Buffer.alloc(128 + 256 * 256 * 2)
  array.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, 118, 0])
  const dictionary = "{'descr': '<u2', 'fortran_order': False, 'shape': (256, 256), }"
  array.write(`${dictionary.padEnd(117)}\n`, 10)
  array.writeUInt16LE(42, 128)
  await files.setInputFiles({ name: 'matrix.bin', mimeType, buffer: array })
  await open.click()
  await expect(reader).toContainText('purejsimage/npy')
  await expect(page.locator('#scientific-status')).toHaveText(
    'Rendered locally from native numeric samples.',
  )
})

for (const [file, prefix] of [
  ['coordinates.h5', '/'],
  ['coordinates.nc', '/'],
  ['coordinates.npz', ''],
] as const) {
  test(`skips the coordinate vector and displays the image plane in ${file}`, async ({ page }) => {
    await page.goto('/scientific/')
    await page.getByRole('tab', { name: 'All package readers' }).click()
    await page
      .locator('#scientific-generic-files')
      .setInputFiles(`tests/fixtures/scientific-containers/${file}`)
    await page.locator('#scientific-open-generic').click()
    const dataset = page.locator('#scientific-dataset')
    await expect(dataset).toHaveValue(`${prefix}image`)
    const coordinate = dataset.locator('option').first()
    await expect(coordinate).toHaveAttribute('value', `${prefix}coord`)
    await expect(coordinate).toHaveJSProperty('disabled', true)
    await expect(page.locator('#scientific-status')).toHaveText(
      'Rendered locally from native numeric samples.',
    )
    const horizontal = page.locator('#scientific-generic-axis-x')
    const vertical = page.locator('#scientific-generic-axis-y')
    const dimensions = page.locator('#scientific-metric-dimensions')
    const canvas = page.locator('#scientific-canvas')
    await expect(horizontal).toHaveValue('axis2')
    await expect(vertical).toHaveValue('axis1')
    await expect(dimensions).toHaveText('24 × 16')
    await expect(canvas).toHaveAttribute('width', '24')
    await expect(canvas).toHaveAttribute('height', '16')
    await page.locator('#scientific-range-mode').selectOption('dataset')
    const range = page.locator('#scientific-metric-range')
    await expect(range).toHaveText('0.00000–383.000')
    await page.locator('#scientific-generic-fixed-axes input').fill('2')
    await expect(range).toHaveText('768.000–1151.00')
    await expect(page.locator('#scientific-selection')).toContainText('index 2')

    if (file !== 'coordinates.npz') {
      await horizontal.selectOption('axis0')
      await expect(canvas).toHaveAttribute('width', '3')
      await expect(dimensions).toHaveText('3 × 16')
    }
    if (file !== 'coordinates.nc') {
      await dataset.selectOption(`${prefix}mask`)
      // The Fortran-order NPZ mask supports only axis0 horizontally.
      await expect(dimensions).toHaveText(file === 'coordinates.npz' ? '5 × 7' : '7 × 5')
      await expect(canvas).toHaveAttribute('width', file === 'coordinates.npz' ? '5' : '7')
      await dataset.selectOption(`${prefix}image`)
      await expect(horizontal).toHaveValue('axis2')
      await expect(vertical).toHaveValue('axis1')
      await expect(canvas).toHaveAttribute('width', '24')
      await expect(page.locator('#scientific-generic-fixed-axes input')).toHaveValue('0')
    }
  })
}

test('explains a series-only file and can still open a subsequent image', async ({ page }) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  const files = page.locator('#scientific-generic-files')
  const open = page.locator('#scientific-open-generic')
  const status = page.locator('#scientific-status')
  await files.setInputFiles('tests/fixtures/scientific-containers/coordinates.npy')
  await open.click()
  await expect(status).toHaveAttribute('data-error', 'true')
  await expect(status).toContainText('No readable image plane')
  await files.setInputFiles('tests/fixtures/scientific-containers/coordinates.h5')
  await open.click()
  await expect(status).toHaveText('Rendered locally from native numeric samples.')
  await expect(status).toHaveAttribute('data-error', 'false')
})

for (const [file, unit, from, to, sum, mean] of [
  ['raman.wdf', 'cm⁻¹', '520', '580', '32.0000–42.0000', '16.0000–21.0000'],
  ['bcf-map.bcf', 'keV', '0.375', '0.5', '11.0000–66.0000', '5.50000–33.0000'],
] as const) {
  test(`maps a calibrated spectral window in ${file}`, async ({ page }) => {
    await page.goto('/scientific/')
    await page.getByRole('tab', { name: 'All package readers' }).click()
    await page
      .locator('#scientific-generic-files')
      .setInputFiles(`tests/fixtures/scientific-containers/${file}`)
    await page.locator('#scientific-open-generic').click()
    if (file === 'bcf-map.bcf') await page.locator('#scientific-dataset').selectOption('map/0')
    await expect(page.locator('#scientific-spectral-label')).toContainText(unit)
    await expect(page.locator('#scientific-metric-dimensions')).toHaveText('3 × 2')
    await page.locator('#scientific-range-mode').selectOption('dataset')
    const reduction = page.locator('#scientific-spectral-reduction')
    const range = page.locator('#scientific-metric-range')
    await reduction.selectOption('sum')
    const upper = page.locator('#scientific-spectral-to')
    await upper.fill(to)
    await page.locator('#scientific-spectral-from').fill(from)
    await upper.focus()
    await expect(range).toHaveText(sum)
    await expect(page.locator('#scientific-selection')).toHaveText(
      `Sum of 2 channels · ${from}–${to} ${unit}`,
    )
    await reduction.selectOption('mean')
    await expect(range).toHaveText(mean)
    await reduction.selectOption('single')
    await expect(page.locator('#scientific-spectral-window')).toBeHidden()
    await expect(page.locator('#scientific-generic-fixed-axes input')).toBeVisible()
    await expect(page.locator('#scientific-selection')).toContainText('index 0')
  })
}

test('opens a signed Gaussian Cube field and navigates the final Z slice', async ({ page }) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  await page
    .locator('#scientific-generic-files')
    .setInputFiles('tests/fixtures/scientific-containers/field.cube')
  await page.locator('#scientific-open-generic').click()
  await expect(page.locator('#scientific-metric-physical')).toContainText(
    'purejsimage/gaussian-cube',
  )
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('3 × 2')
  await page.locator('#scientific-range-mode').selectOption('dataset')
  await expect(page.locator('#scientific-metric-range')).toHaveText('-12.0000–8.00000')
  await page.locator('#scientific-generic-fixed-axes input').fill('3')
  await expect(page.locator('#scientific-metric-range')).toHaveText('-9.00000–11.0000')
})

test('opens paired EMPAD files and omits the footer rows on the last pattern', async ({ page }) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  const folder = 'tests/fixtures/scientific-containers'
  const files = page.locator('#scientific-generic-files')
  const open = page.locator('#scientific-open-generic')
  await files.setInputFiles(`${folder}/scan.empad.xml`)
  await open.click()
  await expect(page.locator('#scientific-status')).toContainText('Missing EMPAD RAW companion')
  await files.setInputFiles([`${folder}/scan.empad.xml`, `${folder}/scan_x3_y2.raw`])
  await open.click()
  await expect(page.locator('#scientific-metric-physical')).toContainText('purejsimage/empad')
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('128 × 128')
  await page.locator('#scientific-range-mode').selectOption('dataset')
  const indices = page.locator('#scientific-generic-fixed-axes')
  await indices.locator('input[max="2"]').fill('2')
  await indices.locator('input[max="1"]').fill('1')
  await expect(page.locator('#scientific-metric-range')).toHaveText('500000–516383')
})

test('uses the same calibrated sum on an existing ENVI cube and recovers from an empty interval', async ({
  page,
}) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  const prefix = 'docs-astro/public/demo-data/scientific/synthetic-hyperspectral'
  await page.locator('#scientific-generic-files').setInputFiles([`${prefix}.hdr`, `${prefix}.bin`])
  await page.locator('#scientific-open-generic').click()
  await expect(page.locator('#scientific-spectral-label')).toContainText('Nanometers')
  await page.locator('#scientific-range-mode').selectOption('dataset')
  await page.locator('#scientific-spectral-reduction').selectOption('sum')
  const range = page.locator('#scientific-metric-range')
  // Independently summed the first two BIL rows for each line (450 and 472 nm).
  await expect(range).toHaveText('52075.0–100796')
  const lower = page.locator('#scientific-spectral-from')
  const upper = page.locator('#scientific-spectral-to')
  await lower.fill('455')
  await upper.fill('465')
  await upper.blur()
  await expect(page.locator('#scientific-status')).toContainText('no channel centers')
  await lower.fill('450')
  await upper.fill('472')
  await upper.blur()
  await expect(page.locator('#scientific-status')).toHaveAttribute('data-error', 'false')
  await expect(range).toHaveText('52075.0–100796')
})
