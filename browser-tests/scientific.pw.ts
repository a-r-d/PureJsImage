import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { createGeneratedFourDStemFixture } from '../benchmark/four-d-stem/generated-fixture.ts'
import { selectDirectory } from './directory-input.ts'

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
  await expect(page.locator('#scientific-metric-detail')).toHaveText(
    'BITPIX 16 · BSCALE 0.25 · BZERO 100',
  )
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
  expect(end + 4 * 80).toBeLessThanOrEqual(2880)
  // Naming the third axis as spectral must preserve navigation through all slices.
  cube.write(
    ["ORIGIN  = 'First system'", "ORIGIN  = 'Second system'", "CTYPE3  = 'WAVE'", 'END']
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
  await expect(page.locator('#scientific-status')).toHaveText(
    'Rendered locally from native numeric samples.',
  )
  await expect(page.locator('#scientific-download-png')).toBeEnabled()
  expect(mutatingRequests).toEqual([])
})

// Reuse the explorer for a handful of files. Each open still starts a fresh
// worker, and named steps identify the exact input in the Playwright report.
const openReaderTab = async (page: Page) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  await expect(page.locator('#scientific-generic-files')).toBeVisible()
}

const containers = [
  ['depth.png', 'depth.png', 'png'],
  ['imagej.tif', 'imagej.tif', 'tiff'],
  ['image06.ozx', 'image06.ozx', 'ome-zarr'],
  ['array.h5', 'signal.nxs', 'hdf5'],
  ['odemis.h5', 'odemis.h5', 'delmic'],
  ['signal.nxs', 'signal.nxs', 'nexus'],
  ['climate.nc', 'climate.nc', 'netcdf4'],
  ['pyramid.ims', 'pyramid.ims', 'ims'],
  ['image.bcf', 'image.bcf', 'bcf'],
  ['spectra.zspy', 'spectra.zspy', 'zspy'],
  ['spectra.hspy', 'spectra.hspy', 'hspy'],
  ['experiment.hdf5', 'spectra.hspy', 'hspy'],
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
] as const
for (let start = 0; start < containers.length; start += 6) {
  const batch = containers.slice(start, start + 6)
  test(`opens local scientific containers from ${batch[0]?.[0]}`, async ({ page }) => {
    await openReaderTab(page)
    for (const [name, file, reader] of batch) {
      await test.step(name, async () => {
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
        await expect(page.locator('#scientific-metric-physical')).toContainText(
          `purejsimage/${reader}`,
        )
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
  // Make both Z positions point to the first physical IFD.
  const duplicate = await readFile(`${folder}/a.ome.tif`)
  const second = duplicate.indexOf('b.ome.tif')
  const uuid = duplicate.indexOf('000000000001</UUID>', second)
  expect(second).toBeGreaterThan(0)
  expect(uuid).toBeGreaterThan(second)
  duplicate.write('a.ome.tif', second)
  duplicate.write('000000000000', uuid)
  await files.setInputFiles({ name: 'a.ome.tif', mimeType: 'image/tiff', buffer: duplicate })
  await open.click()
  await expect(page.locator('#scientific-status')).toContainText('one IFD to multiple planes')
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
  const mask = array.subarray(0, 132)
  mask.write(`${"{'descr': '|b1', 'fortran_order': False, 'shape': (2, 2), }".padEnd(117)}\n`, 10)
  mask.set([0, 1, 1, 0], 128)
  await files.setInputFiles({ name: 'mask.npy', mimeType, buffer: mask })
  await open.click()
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('2 × 2')
  await page.locator('#scientific-range-mode').selectOption('dataset')
  await expect(page.locator('#scientific-metric-range')).toHaveText('0.00000–1.00000')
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
    await expect(page.locator('#scientific-volume-controls')).toBeHidden()
    await expect(dimensions).toHaveText('24 × 16')
    await expect(canvas).toHaveAttribute('width', '24')
    await expect(canvas).toHaveAttribute('height', '16')
    await page.locator('#scientific-range-mode').selectOption('dataset')
    const range = page.locator('#scientific-metric-range')
    await expect(range).toHaveText('0.00000–383.000')
    await page.locator('#scientific-generic-fixed-axes input').fill('2')
    await expect(range).toHaveText('768.000–1151.00')
    await expect(page.locator('#scientific-selection')).toContainText('index 2')

    if (file === 'coordinates.h5') {
      // An empty fixed index must not silently select the first plane.
      const index = page.locator('#scientific-generic-fixed-axes input')
      await index.fill('')
      await expect(page.locator('#scientific-status')).toHaveAttribute('data-error', 'true')
      await expect(page.locator('#scientific-download-png')).toBeDisabled()
      await expect(canvas).toBeHidden()
      await index.fill('1')
      await expect(range).toHaveText('384.000–767.000')
    }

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
  await files.setInputFiles('tests/fixtures/scientific-containers/coordinates.npy')
  await open.click()
  await expect(status).toContainText('No readable image plane')
  await expect(page.locator('#scientific-canvas')).toBeHidden()
  await expect(page.locator('#scientific-download-png')).toBeDisabled()
  await expect(page.locator('#scientific-metric-name')).toHaveText('Not loaded')
  await expect(page.locator('#scientific-crop')).toBeHidden()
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
  await expect(page.locator('#scientific-canvas')).toBeHidden()
  await expect(page.locator('#scientific-download-png')).toBeDisabled()
  await expect(range).toHaveText('Not rendered')
  await lower.fill('450')
  await upper.fill('472')
  await upper.blur()
  await expect(page.locator('#scientific-status')).toHaveAttribute('data-error', 'false')
  await expect(range).toHaveText('52075.0–100796')
  await expect(page.locator('#scientific-download-png')).toBeEnabled()
})

const loadScientificFiles = async (page: Page, names: readonly string[]) => {
  await page
    .locator('#scientific-generic-files')
    .setInputFiles(names.map((name) => `tests/fixtures/scientific-containers/${name}`))
  await page.locator('#scientific-open-generic').click()
  const status = page.locator('#scientific-status')
  await expect(status).toHaveText('Rendered locally from native numeric samples.', {
    timeout: 10_000,
  })
  await page.locator('#scientific-range-mode').selectOption('dataset')
}

const openScientificFiles = async (page: Page, ...names: string[]) => {
  await openReaderTab(page)
  await loadScientificFiles(page, names)
}

const readSpectrumCsv = async (page: Page) => {
  const pending = page.waitForEvent('download')
  await page.locator('#spectrum-export').click()
  const csv = await pending
  expect(csv.suggestedFilename()).toBe('region-spectra.csv')
  return (await readFile(await csv.path(), 'utf8')).trimEnd().split('\r\n')
}

test('compares point and rectangle spectra, saves CSV and drags a calibrated Raman band', async ({
  page,
}) => {
  await openScientificFiles(page, 'raman.wdf')
  await expect(page.locator('#scientific-metric-range')).toHaveText('1.00000–6.00000')
  const image = page.locator('#scientific-canvas')
  await image.scrollIntoViewIfNeeded()
  const box = await image.boundingBox()
  if (!box) throw new Error('Missing image')
  const scale = Math.min(box.width / 3, box.height / 2)
  await page.mouse.click(box.x + box.width / 2 - scale, box.y + box.height / 2 - scale / 2)
  await expect(page.locator('#spectrum-legend-a')).toHaveText('A (0, 0) · 1 × 1')
  await expect(page.locator('#spectrum-marker-a')).toBeVisible()
  await expect(page.locator('#spectrum-b')).toHaveAttribute('aria-pressed', 'true')
  await page.getByText('Enter pixel coordinates').click()
  await page.locator('#spectrum-x').fill('1')
  await page.locator('#spectrum-w').fill('2')
  await page.locator('#spectrum-h').fill('2')
  await page.getByRole('button', { name: 'Read region' }).click()
  await expect(page.locator('#spectrum-legend-b')).toHaveText('B (1, 0) · 2 × 2')
  const [header, ...values] = await readSpectrumCsv(page)
  expect(header).toContain('coordinate (cm⁻¹)')
  expect(values).toEqual(['500,1,4', '525,11,14', '575,21,24', '610,31,34'])
  const plot = page.locator('#spectrum-plot')
  await plot.scrollIntoViewIfNeeded()
  const graph = await plot.boundingBox()
  if (!graph) throw new Error('Missing spectrum')
  const x = (fraction: number) => graph.x + 68 + (graph.width - 86) * fraction
  await page.mouse.move(x(0.24), graph.y + 40)
  await page.mouse.down()
  await page.mouse.move(x(0.67), graph.y + 50, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('#scientific-selection')).toHaveText('Sum of 2 channels · 525–575 cm⁻¹')
  await expect(page.locator('#scientific-metric-range')).toHaveText('32.0000–42.0000')
  await expect(page.locator('#spectrum-marker-b')).toBeVisible()
  await page.locator('#spectrum-clear').click()
  await expect(plot).toBeHidden()
  await expect(page.locator('#spectrum-export')).toBeDisabled()
  await expect(page.locator('#spectrum-marker-a')).toBeHidden()
})

const acquisitions = [
  ['imzml', ['ions.imzML', 'ions.ibd'], '3 × 2', [], '101.000–106.000'],
  ['nanonis-3ds', ['bias.3ds'], '3 × 2', [4], '41.0000–46.0000'],
  ['lsm', ['stack.lsm'], '4 × 3', [1, 1, 1], '1110.00–1121.00'],
  ['pds4', ['mars.xml', 'mars.img'], '4 × 3', [1], '100.000–123.000'],
  [
    'eiger',
    ['eiger_master.h5', 'eiger_data_000002.h5', 'eiger_data_000001.h5'],
    '5 × 4',
    [3],
    '300.000–65535.0',
  ],
  ['scn', ['areas.scn'], '20 × 18', [], ''],
  ['philips-tiff', ['philips.tiff'], '48 × 48', [], 'RGB 0–255'],
  ['scanimage', ['scanimage.tif'], '4 × 3', [1, 1, 1], '-1121.00–-1110.00'],
  ['edf', ['frames.edf'], '3 × 2', [], '1.00000–6.00000'],
  ['smv', ['adsc.img'], '3 × 2', [], '0.00000–65535.0'],
  ['h5oina', ['scan.h5oina'], '4 × 2', [1, 1], '40.0000–47.0000'],
  ['sdt', ['decay.sdt'], '3 × 2', [15], '115.000–615.000'],
  ['mgh', ['anatomy.mgz'], '4 × 3', [1, 1], '900.000–923.000'],
  ['afni', ['activation+orig.HEAD', 'activation+orig.BRIK'], '4 × 3', [], ''],
  ['spe', ['regions.spe'], '4 × 1', [2], '121.000–124.000'],
  ['sif', ['sequence.sif'], '4 × 2', [2], '21.0000–28.0000'],
  ['ptu', ['events.ptu'], '3 × 2', [], '6.00000–16.0000'],
  ['mat5', ['level5.mat'], '4 × 3', [1], '101.000–112.000'],
  ['minc2', ['scales.mnc'], '3 × 4', [1, 1], '44.0000–255.000'],
  ['chgcar', ['charge.chgcar'], '3 × 2', [0], '-1.00000–4.00000'],
  ['xsf', ['fields.xsf'], '3 × 3', [0], '1.00000–4.00000'],
  ['opendx', ['regular.dx'], '3 × 2', [0], '-3.00000–17.0000'],
  ['vti', ['grid-compressed.vti'], '4 × 3', [1], '13.0000–24.0000'],
  ['ebsp', ['scan.ebsp'], '3 × 2', [2], '200.000–212.000'],
  ['par-rec', ['dynamics.PAR', 'dynamics.REC'], '4 × 3', [1, 1, 1], '1150.00–1173.00'],
  ['gwy', ['session.gwy'], '3 × 2', [], '-6.75000–5.25000'],
  ['nanoscope', ['trace.spm'], '3 × 3', [], '-8.00000–9.00000'],
  ['segy', ['survey.sgy'], '4 × 3', [1], '-121.000–123.000'],
  ['micro-manager', ['positions.ome.tif'], '4 × 3', [0, 0, 0], '0.00000–11.0000'],
  ['dv', ['stack.dv'], '4 × 3', [1, 1, 1], '1110.00–1121.00'],
  ['evt3', ['events.raw'], '32 × 2', [], '0.00000–3.00000'],
  ['grib2', ['weather.grib2'], '5 × 3', [], '270.500–277.500'],
  ['pds3', ['lunar.lbl', 'lunar.img'], '4 × 3', [1], '101.000–123.000'],
  ['vicar', ['multiband.vic'], '4 × 3', [1], '100.000–123.000'],
  ['dsn6', ['density.dsn6'], '10 × 9', [0], '-10.0000–6.50000'],
  ['nid', ['paired.nid'], '3 × 2', [], '1.00000–30.0000'],
  ['jpk', ['height.jpk'], '3 × 2', [], '5.00000e-7–0.00000550000'],
  ['metropro', ['phase.dat'], '3 × 2', [], '-4.76837e-7–4.76837e-7'],
  ['mar345', ['detector.mar3450'], '8 × 4', [], '0.00000–999999'],
  ['sfrm', ['detector.sfrm'], '4 × 2', [], '-5.00000–88032.0'],
  ['isis3', ['surface.cub'], '5 × 3', [1], '100.000–124.000'],
  ['nexrad-level2', ['radar.ar2v'], '6 × 4', [], ''],
  ['oir', ['fluo.oir'], '4 × 3', [1, 1, 1], '1110.00–1121.00'],
  ['dicom', ['tiled-slide.dcm'], '5 × 3', [1, 1], 'RGB 0–255'],
  ['eer', ['falcon.eer'], '32 × 10', [0], '0.00000–1.00000'],
  ['ventana', ['joints.bif'], '28 × 32', [], 'RGB 0–255'],
] as const

const checkAcquisition = async (
  page: Page,
  [reader, names, dimensions, indices, range]: (typeof acquisitions)[number],
) => {
  await loadScientificFiles(page, names)
  await expect(page.locator('#scientific-metric-physical')).toContainText(`purejsimage/${reader}`)
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText(dimensions)
  const inputs = page.locator('#scientific-generic-fixed-axes input')
  for (const [i, index] of indices.entries()) await inputs.nth(i).fill(String(index))
  if (range) await expect(page.locator('#scientific-metric-range')).toHaveText(range)
  if (reader === 'nexrad-level2') {
    await expect(page.locator('#scientific-comparison-caption')).toContainText(
      'gray marks range-folded gates',
    )
    const samples = await page.locator('#scientific-comparison-image').evaluate((node) => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Missing radar view')
      const sample = (x: number) =>
        Array.from(node.getContext('2d')?.getImageData(x, 82, 1, 1).data ?? [])
      return [sample(254), sample(263)]
    })
    expect(samples).toEqual([
      [132, 132, 132, 255],
      [0, 0, 0, 0],
    ])
  }
  if (reader === 'dicom') {
    await expect
      .poll(() =>
        page.locator('#scientific-canvas').evaluate((node) => {
          if (!(node instanceof HTMLCanvasElement)) throw new Error('Missing slide canvas')
          return Array.from(node.getContext('2d')?.getImageData(2, 1, 1, 1).data ?? [])
        }),
      )
      .toEqual([132, 12, 21, 255])
  }
  if (reader === 'scn') {
    await page.locator('#scientific-dataset').selectOption('region-1')
    await expect(page.locator('#scientific-metric-dimensions')).toHaveText('12 × 8')
  }
  if (reader === 'vti') {
    await page.locator('#scientific-dataset').selectOption('cell/label')
    await expect(page.locator('#scientific-metric-dimensions')).toHaveText('3 × 2')
    await expect(page.locator('#scientific-metric-range')).toHaveText('-15.0000–-10.0000')
  }
  if (reader === 'philips-tiff') {
    const pixels = await page.locator('#scientific-canvas').evaluate((node) => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Missing slide canvas')
      return Array.from(node.getContext('2d')?.getImageData(15, 16, 2, 1).data ?? [])
    })
    expect(pixels).toEqual([25, 36, 76, 255, 0, 0, 0, 0])
  }
  if (reader === 'edf') {
    await page.locator('#scientific-dataset').selectOption('frame/1')
    await expect(page.locator('#scientific-metric-dimensions')).toHaveText('2 × 3')
    await expect(page.locator('#scientific-metric-range')).toHaveText('-5.75000–6.25000')
  }
  if (reader === 'afni') {
    await page.locator('#scientific-dataset').selectOption('brick-1')
    await expect(page.locator('#scientific-metric-range')).toHaveText('0.00000–23.0000')
    await inputs.first().fill('1')
    await expect(page.locator('#scientific-metric-range')).toHaveText('100.000–123.000')
  }
  if (reader === 'minc2') {
    await page.locator('#scientific-dataset').selectOption('scaled')
    await expect(page.locator('#scientific-dataset')).toHaveValue('scaled')
    await expect(page.locator('#scientific-metric-range')).not.toHaveText('44.0000–255.000')
    await inputs.nth(0).fill('1')
    await inputs.nth(1).fill('1')
    await expect(page.locator('#scientific-metric-range')).toHaveText('144.000–420.000')
  }
  if (reader === 'ptu') {
    await page.locator('#scientific-dataset').selectOption('decay')
    await expect(page.locator('#scientific-spectral-label')).toContainText('ns')
    await page.locator('#scientific-spectral-reduction').selectOption('sum')
    await page.locator('#scientific-spectral-to').fill('2.5')
    await page.locator('#scientific-spectral-from').fill('0.5')
    await page.locator('#scientific-spectral-from').blur()
    await expect(page.locator('#scientific-metric-range')).toHaveText('4.00000–9.00000')
  }
  if (reader === 'sdt') {
    await page.locator('#scientific-spectral-reduction').selectOption('sum')
    await page.locator('#scientific-spectral-to').fill('2.5')
    await page.locator('#scientific-spectral-from').fill('0.5')
    await page.locator('#scientific-spectral-from').blur()
    await expect(page.locator('#scientific-metric-range')).toHaveText('11.0000–66.0000')
  }
}

for (let start = 0; start < acquisitions.length; start += 6) {
  const batch = acquisitions.slice(start, start + 6)
  test(`discovers and displays ${batch.map(([reader]) => reader).join(', ')} in the scientific worker`, async ({
    page,
  }) => {
    await openReaderTab(page)
    for (const item of batch) {
      await test.step(item[0], () => checkAcquisition(page, item))
    }
  })
}

const checkComparisonRecovery = async (page: Page) => {
  const range = page.locator('#scientific-range-mode')
  const image = page.locator('#scientific-comparison-image')
  await range.selectOption('explicit')
  await page.locator('#scientific-range-min').fill('2')
  await expect(page.locator('#scientific-status')).toHaveAttribute('data-error', 'true')
  await expect(image).toBeHidden()
  await expect(page.locator('#scientific-comparison-caption')).toBeHidden()
  await range.selectOption('dataset')
  await expect(image).toBeVisible()
}

for (const [name, label, width, value] of [
  ['camera.flir.jpg', 'Visible camera', 6, 210],
  ['png.flir.jpg', 'JPEG preview', 8, 32],
] as const) {
  test(`keeps camera pixels separate from FLIR raw counts in ${name}`, async ({ page }) => {
    await openScientificFiles(page, name)
    await expect(page.locator('#scientific-comparison-label')).toHaveText(label)
    await expect(page.locator('#scientific-metric-dimensions')).toHaveText('4 × 3')
    await expect(page.locator('#scientific-metric-range')).toHaveText('17000.0–17023.0')
    const image = page.locator('#scientific-comparison-image')
    await expect(image).toBeVisible()
    await expect(image).toHaveAttribute('width', String(width))
    expect(
      await image.evaluate((node) =>
        node instanceof HTMLCanvasElement
          ? node.getContext('2d')?.getImageData(0, 0, 1, 1).data[0]
          : null,
      ),
    ).toEqual(value)
    if (name === 'camera.flir.jpg') {
      await checkComparisonRecovery(page)
      await expect(page.locator('#scientific-comparison-label')).toHaveText(label)
    }
    await page.locator('#scientific-dataset').selectOption('preview')
    await expect(page.locator('#scientific-metric-dimensions')).toHaveText('8 × 6')
    await expect(page.locator('#scientific-comparison')).toBeHidden()
  })
}

test('places ODIM rays north up with separate undetected, missing and acquired gates', async ({
  page,
}) => {
  await openScientificFiles(page, 'radar.pvol.h5')
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('5 × 4')
  const sweep = page.locator('#scientific-comparison-image')
  await expect(sweep).toBeVisible()
  await expect(page.locator('#scientific-comparison-label')).toContainText('DBZH')
  await expect(page.locator('#scientific-comparison-caption')).toContainText(
    'multiply by 0.5 and add -32',
  )
  const colors = await page.evaluate(() => {
    const at = (id: string, x: number, y: number) => {
      const image = document.getElementById(id)
      if (!(image instanceof HTMLCanvasElement)) throw new Error('Missing radar view')
      return Array.from(image.getContext('2d')?.getImageData(x, y, 1, 1).data ?? [])
    }
    const polar = 'scientific-comparison-image'
    return {
      center: at(polar, 256, 256),
      noEcho: at(polar, 256, 165),
      missing: at(polar, 256, 18),
      east: at(polar, 420, 256),
      row: at('scientific-canvas', 2, 1),
    }
  })
  expect(colors.center[3]).toBe(0)
  expect(colors.noEcho).toEqual([132, 132, 132, 255])
  expect(colors.missing[3]).toBe(0)
  expect(colors.east).toEqual(colors.row)
  expect(colors.row[3]).toBe(255)
  await checkComparisonRecovery(page)
  await page.locator('#scientific-dataset').selectOption('/dataset2/data1/data')
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('5 × 3')
  await expect(sweep).toBeVisible()
})

for (const [name, reader] of [
  ['packed.hspy', 'hspy'],
  ['simulation.emd', 'ncem-emd'],
  ['velox-stream.zip', 'velox-emd'],
] as const) {
  test(`renders the scientific compatibility fixture ${name}`, async ({ page }) => {
    await openScientificFiles(page, name)
    await expect(page.locator('#scientific-metric-physical')).toContainText(`purejsimage/${reader}`)
    if (name === 'velox-stream.zip') {
      const datasets = page.locator('#scientific-dataset')
      await expect(datasets.locator('option[value^="SpectrumStream/"]')).toHaveCount(2)
      await datasets.selectOption('SpectrumStream/generated-stream')
      await expect(page.locator('#scientific-spectral-label')).toContainText('eV')
    }
  })
}

test('maps Velox SpectrumStream events independently by frame and detector', async ({ page }) => {
  await openScientificFiles(page, 'velox-stream.emd')
  const datasets = page.locator('#scientific-dataset')
  await expect(datasets.locator('option[value^="SpectrumStream/"]')).toHaveCount(2)
  await datasets.selectOption('SpectrumStream/generated-stream')
  await expect(page.locator('#scientific-spectral-label')).toContainText('eV')
  const from = page.locator('#scientific-spectral-from')
  const to = page.locator('#scientific-spectral-to')
  await page.locator('#scientific-spectral-reduction').selectOption('sum')
  await to.fill('-85')
  await from.fill('-95')
  await from.blur()
  await expect(page.locator('#scientific-metric-range')).toHaveText('0.00000–3.00000')
  await page.locator('#scientific-generic-fixed-axes input[max="1"]').fill('1')
  await expect(page.locator('#scientific-metric-range')).toHaveText('0.00000–1.00000')
})

const selectStoreFolder = async (page: Page, folder: string) => {
  await openReaderTab(page)
  const input = page.locator('#scientific-generic-folder')
  const primary = page.locator('#scientific-generic-primary')
  await expect(primary).toBeDisabled()
  await selectDirectory(input, `tests/fixtures/scientific-containers/${folder}`)
  await expect(primary).toBeEnabled()
}

for (const [folder, reader, primary, range] of [
  ['sample.n5', 'n5', 'attributes.json', '101.000–112.000'],
  ['sample.precomputed', 'neuroglancer', 'info', '1101.00–1112.00'],
] as const) {
  test(`opens a local ${reader} store with nested chunks`, async ({ page }) => {
    await selectStoreFolder(page, folder)
    await expect(page.locator('#scientific-generic-primary option:checked')).toHaveText(primary)
    await page.locator('#scientific-open-generic').click()
    await expect(page.locator('#scientific-metric-physical')).toContainText(`purejsimage/${reader}`)
    await expect(page.locator('#scientific-metric-dimensions')).toHaveText('4 × 3')
    const axes = page.locator('#scientific-generic-fixed-axes input')
    for (const input of await axes.all()) await input.fill('1')
    await expect(page.locator('#scientific-metric-range')).toHaveText(range)
  })
}

test('exports a calibrated native NPY crop and invalidates both downloads on a new selection', async ({
  page,
}) => {
  await openScientificFiles(page, 'raman.wdf')
  const channel = page.locator('#scientific-generic-fixed-axes input')
  await channel.fill('2')
  await expect(page.locator('#scientific-metric-range')).toHaveText('21.0000–26.0000')
  await page.locator('#scientific-crop summary').click()
  await page.locator('#crop-x').fill('1')
  await page.locator('#crop-y').fill('1')
  await page.locator('#crop-width').fill('2')
  await page.locator('#crop-height').fill('1')
  await page.locator('#crop-prepare').click()
  const download = async (id: string) => {
    const waiting = page.waitForEvent('download')
    await page.locator(id).click()
    const file = await waiting
    return readFile(await file.path())
  }
  const samples = await download('#crop-array')
  expect(samples.toString('ascii', 10, 82)).toContain("'shape': (1, 2)")
  expect([
    samples.readFloatBE(samples.length - 8),
    samples.readFloatBE(samples.length - 4),
  ]).toEqual([25, 26])
  const metadata = await download('#crop-sidecar')
  expect(JSON.parse(metadata.toString())).toMatchObject({
    source: { reader: { id: 'purejsimage/wdf' }, datasetId: 'image' },
    fixedAxes: [{ id: 'shift', coordinates: { values: [575] } }],
  })
  await channel.fill('1')
  await expect(page.locator('#crop-links')).toBeHidden()
  await expect(page.locator('#crop-array')).not.toHaveAttribute('href', /.+/)
})

test('updates the polarity and inclusive event window across rollover', async ({ page }) => {
  await openScientificFiles(page, 'events.raw')
  await expect(page.locator('#scientific-events-recording')).toContainText('16777214–16777217')
  await page.locator('#scientific-events-from').fill('16777215')
  await page.locator('#scientific-events-to').fill('16777216')
  await page.locator('#scientific-events-apply').click()
  const select = page.locator('#scientific-dataset')
  await expect(select).toHaveValue('all-16777215-16777216')
  await select.selectOption('off-16777215-16777216')
  await expect(page.locator('#scientific-metric-range')).toHaveText('0.00000–1.00000')
  await select.selectOption('on-16777215-16777216')
  await expect(page.locator('#scientific-metric-range')).toHaveText('0.00000–2.00000')
})

for (const [folder, x, y] of [
  ['sample-array.zarr', 'dim2', 'dim1'],
  ['sample-v2.zarr', 'column', 'row'],
] as const) {
  test(`waits for explicit axes before showing a generic Zarr array from ${folder}`, async ({
    page,
  }) => {
    await selectStoreFolder(page, folder)
    const primary = page.locator('#scientific-generic-primary option:checked')
    if (
      folder === 'sample-v2.zarr' &&
      (await page.locator('#scientific-zarr-missing').isVisible())
    ) {
      await page
        .locator('#scientific-zarr-metadata')
        .setInputFiles(
          ['.zarray', '.zattrs'].map(
            (name) => `tests/fixtures/scientific-containers/${folder}/${name}`,
          ),
        )
    }
    await expect(primary).toHaveText(folder === 'sample-v2.zarr' ? '.zarray' : 'zarr.json')
    await page.locator('#scientific-open-generic').click()
    await expect(page.locator('#scientific-status')).toContainText('Choose the axes')
    await expect(page.locator('#scientific-download-png')).toBeDisabled()
    await page.locator('#scientific-generic-axis-x').selectOption(x)
    await page.locator('#scientific-generic-axis-y').selectOption(y)
    await page.locator('#scientific-generic-fixed-axes input').fill('1')
    await page.locator('#scientific-show-axes').click()
    await expect(page.locator('#scientific-metric-range')).toHaveText('101.000–112.000')
    await expect(page.locator('#scientific-download-png')).toBeEnabled()
  })
}

test('assembles an explicit DICOM series in patient position order', async ({ page }) => {
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  await page
    .locator('#scientific-generic-files')
    .setInputFiles(
      ['a', 'b', 'c'].map((id) => `tests/fixtures/scientific-containers/slice-${id}.dcm`),
    )
  await page.locator('#scientific-generic-reader').selectOption('dicom-series')
  await page.locator('#scientific-open-generic').click()
  await expect(page.locator('#scientific-metric-range')).toHaveText('-3.00000–2.00000')
  await page.locator('#scientific-generic-fixed-axes input').fill('2')
  await expect(page.locator('#scientific-metric-range')).toHaveText('201.000–206.000')
  await page.locator('#scientific-generic-axis-y').selectOption('z')
  await expect(page.locator('#scientific-metric-dimensions')).toHaveText('3 × 3')
  await expect(page.locator('#scientific-metric-range')).toHaveText('-3.00000–203.000')
})

for (const [folder, reader, primary] of [
  ['synthetic.SAFE', 'sentinel1', 'manifest.safe'],
  ['mirax-example', 'mirax', 'scan.mrxs'],
] as const) {
  test(`resolves nested companions for ${reader}`, async ({ page }) => {
    await selectStoreFolder(page, folder)
    await expect(page.locator('#scientific-generic-primary option:checked')).toHaveText(primary)
    await page.locator('#scientific-open-generic').click()
    await expect(page.locator('#scientific-metric-physical')).toContainText(`purejsimage/${reader}`)
    if (reader === 'sentinel1') {
      await expect(page.locator('#scientific-dataset')).toHaveValue('VV')
      await expect(page.locator('#scientific-metric-range')).toHaveText('1.00000–12.0000')
      await page.locator('#scientific-dataset').selectOption('VH')
      await expect(page.locator('#scientific-metric-range')).toHaveText('101.000–112.000')
    } else {
      await expect(page.locator('#scientific-metric-dimensions')).toHaveText('44 × 8')
      const pixels = await page.locator('#scientific-canvas').evaluate((node) => {
        if (!(node instanceof HTMLCanvasElement)) throw new Error('Missing slide canvas')
        const ctx = node.getContext('2d')
        return [ctx?.getImageData(13, 3, 2, 1), ctx?.getImageData(30, 3, 1, 1)].flatMap((value) =>
          Array.from(value?.data ?? []),
        )
      })
      expect(pixels).toEqual([40, 40, 40, 255, 180, 180, 180, 255, 0, 0, 0, 0])
    }
  })
}

const previewRegion = async (page: Page, x: number, y: number, width: number, height: number) => {
  for (const [id, value] of Object.entries({ x, y, width, height }))
    await page.locator(`#crop-${id}`).fill(String(value))
  await page.locator('#crop-preview').click()
}

test('previews a scalar crop with its own statistics and resets it on an axis change', async ({
  page,
}) => {
  await openScientificFiles(page, 'coordinates.h5')
  await page.locator('#scientific-crop summary').click()
  const canvas = page.locator('#scientific-canvas')
  const range = page.locator('#scientific-metric-range')
  await previewRegion(page, 23, 2, 2, 1)
  await expect(page.locator('#crop-status')).toContainText('fit inside')
  await previewRegion(page, 3, 2, 2, 1)
  await expect(range).toHaveText('51.0000–52.0000')
  await expect(canvas).toHaveAttribute('width', '2')
  await expect(page.locator('#scientific-selection')).toContainText('2 × 1 at (3, 2)')
  const alpha = await canvas.evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected a crop')
    return node.getContext('2d')?.getImageData(1, 0, 1, 1).data[3]
  })
  expect(alpha).toBe(255)
  await page.locator('#scientific-generic-fixed-axes input').fill('1')
  await expect(range).toHaveText('435.000–436.000')
  await previewRegion(page, 4, 2, 2, 1)
  await expect(range).toHaveText('436.000–437.000')
  await page.locator('#crop-reset').click()
  await expect(range).toHaveText('384.000–767.000')
  await expect(canvas).toHaveAttribute('width', '24')
  await previewRegion(page, 4, 2, 2, 1)
  await expect(canvas).toHaveAttribute('width', '2')
  await page.locator('#scientific-generic-axis-x').selectOption('axis0')
  await expect(canvas).toHaveAttribute('width', '3')
})

test('selects a slide resolution for display and native export, then reads a level-zero tile', async ({
  page,
}) => {
  await openScientificFiles(page, 'areas.scn')
  await page.locator('#scientific-crop summary').click()
  const level = page.locator('#crop-level')
  const canvas = page.locator('#scientific-canvas')
  const pixels = () =>
    canvas.evaluate((node) => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected a slide canvas')
      return Array.from(node.getContext('2d')?.getImageData(0, 0, 2, 1).data ?? [])
    })
  await level.selectOption('1')
  await expect(page.locator('#crop-width')).toHaveValue('10')
  await page.locator('#crop-preview').click()
  await expect(canvas).toHaveAttribute('width', '10')
  expect(await pixels()).toEqual([51, 52, 53, 255, 54, 55, 56, 255])
  await page.locator('#crop-prepare').click()
  const download = page.waitForEvent('download')
  await page.locator('#crop-sidecar').click()
  const file = await download
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toMatchObject({
    resolutionLevel: 1,
    shape: [9, 10, 3],
  })
  await level.selectOption('0')
  await expect(page.locator('#crop-links')).toBeHidden()
  await previewRegion(page, 16, 16, 2, 1)
  await expect(canvas).toHaveAttribute('width', '2')
  expect(await pixels()).toEqual([161, 162, 163, 255, 164, 165, 166, 255])
  await page.locator('#scientific-dataset').selectOption('region-1')
  await expect(canvas).toHaveAttribute('width', '12')
})

for (const [name, original, expected] of [
  ['scan.tif', 'stack.lsm', 'lsm'],
  ['scan.mgh.gz', 'anatomy.mgz', 'mgh'],
] as const) {
  test(`keeps the instrument profile when opening ${original} as ${name}`, async ({ page }) => {
    await page.goto('/scientific/')
    await page.getByRole('tab', { name: 'All package readers' }).click()
    await page.locator('#scientific-generic-files').setInputFiles({
      name,
      mimeType: 'application/octet-stream',
      buffer: await readFile(`tests/fixtures/scientific-containers/${original}`),
    })
    await page.locator('#scientific-open-generic').click()
    await expect(page.locator('#scientific-metric-physical')).toContainText(
      `purejsimage/${expected}`,
    )
    await expect(page.locator('#scientific-status')).toHaveText(
      'Rendered locally from native numeric samples.',
    )
  })
}

for (const [name, files, sum, mean, last] of [
  [
    'EMPAD',
    ['scan.empad.xml', 'scan_x3_y2.raw'],
    '259.500–1.00026e+6',
    '129.750–500130',
    '500000–516383',
  ],
  ['H5OINA', ['scan.h5oina'], '11.0000–111.000', '5.50000–55.5000', '50.0000–57.0000'],
] as const) {
  test(`forms a virtual detector map and inspects a scan position for ${name}`, async ({
    page,
  }) => {
    await openScientificFiles(page, ...files)
    const reads = page.locator('#scientific-io-count')
    await expect(reads).toHaveAttribute('title', /^[1-9]\d* bytes returned/)
    await page.locator('#scientific-crop summary').click()
    await previewRegion(page, 1, 1, 2, 1)
    const canvas = page.locator('#scientific-canvas')
    await expect(canvas).toHaveAttribute('width', '2')
    const range = page.locator('#scientific-metric-range')
    await page.locator('#detector-sum').click()
    await expect(range).toHaveText(sum)
    await expect(page.locator('#scientific-selection')).toHaveText('Detector sum · 2 × 1 at (1, 1)')
    await expect(page.locator('#scientific-crop')).toBeHidden()
    await expect(canvas).toHaveAttribute('width', '3')
    await expect(canvas).toHaveAttribute('height', '2')
    await page.locator('#detector-back').click()
    await page.locator('#detector-mean').click()
    await expect(range).toHaveText(mean)
    const bounds = await canvas.boundingBox()
    if (!bounds) throw new Error('Missing scan map')
    await canvas.click({ position: { x: (bounds.width * 5) / 6, y: (bounds.height * 3) / 4 } })
    await expect(range).toHaveText(last)
    await expect(page.locator('#scientific-generic-fixed-axes input[max="2"]')).toHaveValue('2')
    await expect(page.locator('#scientific-generic-fixed-axes input[max="1"]')).toHaveValue('1')
  })
}

test('keeps source coordinates for spectra and band maps in a cropped view', async ({ page }) => {
  await openScientificFiles(page, 'raman.wdf')
  await page.locator('#scientific-crop summary').click()
  await previewRegion(page, 1, 1, 2, 1)
  const canvas = page.locator('#scientific-canvas')
  await expect(canvas).toHaveAttribute('width', '2')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Missing cropped image')
  await canvas.click({ position: { x: box.width * 0.75, y: box.height * 0.5 } })
  await expect(page.locator('#spectrum-legend-a')).toHaveText('A (2, 1) · 1 × 1')
  const [header, ...values] = await readSpectrumCsv(page)
  expect(header).toContain('(2, 1)')
  expect(values).toEqual(['500,6', '525,16', '575,26', '610,36'])
  await page.locator('#scientific-spectral-reduction').selectOption('sum')
  await page.locator('#scientific-spectral-to').fill('575')
  await page.locator('#scientific-spectral-from').fill('525')
  await page.locator('#scientific-spectral-to').focus()
  await expect(page.locator('#scientific-metric-range')).toHaveText('40.0000–42.0000')
  await expect(page.locator('#spectrum-marker-a')).toBeVisible()
  await page.locator('#scientific-spectral-reduction').selectOption('single')
  await page.locator('#crop-reset').click()
  await expect(page.locator('#spectrum-export')).toBeDisabled()
  await expect(canvas).toHaveAttribute('width', '3')
})
