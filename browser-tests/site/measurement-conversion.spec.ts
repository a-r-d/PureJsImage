import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { readZip } from '../../docs-astro/src/scripts/measurements/archive.ts'

const route = '/scientific/ome-zarr-writing/'
const sample = resolve('tests/fixtures/scientific-containers/channels.lif')

async function acceptLosses(page: Page) {
  await expect(page.locator('#stack-decision')).toContainText('Strict mode declined')
  await expect(page.locator('#stack-run')).toBeDisabled()
  await expect(page.locator('#stack-pause')).toBeDisabled()
  await page.getByRole('radio', { name: 'Report mode' }).press('Space')
  await expect(page.locator('#stack-run')).toBeEnabled()
}

async function downloadStack(page: Page) {
  const pending = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download ZIP', exact: true }).click()
  const download = await pending
  expect(download.suggestedFilename()).toBe('scan.zarr.zip')
  return readZip(await readFile(await download.path()))
}

function samples(files: ReadonlyMap<string, Uint8Array>, key: string) {
  const bytes = files.get(key)
  if (!bytes) throw new Error(`Missing ${key}`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  return Array.from({ length: view.byteLength / 4 }, (_, i) => view.getFloat32(4 * i))
}

async function setTile(page: Page, dimension: 'width' | 'height', value: string) {
  const field = page.locator(`#stack-${dimension}`)
  await field.fill(value)
  await field.press('Enter')
  await expect(field).toBeEnabled()
}

test('prove the sample coordinates and save the six resumed chunks', async ({
  page,
  browserName,
}) => {
  await page.goto('/scientific/')
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(response.url())
  })
  page.on('requestfailed', (request) => errors.push(request.url()))
  await page.locator(`a[href="${route}"]`).first().click()
  await expect(page.locator('#stack-dataset')).toHaveValue('Scan')
  await expect(page.locator('#stack-shape')).toContainText('float32')
  await expect(page.locator('#stack-channel option')).toHaveText(['A', 'B', 'C'])
  await expect(page.locator('#stack-depth option')).toHaveText(['0 · 2 µm', '1 · -2 µm'])
  await expect(page.locator('#stack-preview')).toHaveAttribute(
    'aria-label',
    /-0.5, 0.5, 1.5, 9.5, 10.5, 11.5$/,
  )
  await expect(page.locator('#stack-z-after')).toHaveText('Plane 1 · 2 µm')
  await expect(page.locator('#stack-layout')).toHaveText('3 × 2 × 2 × 3 · >f4 · uncompressed')
  await expect(page.locator('#stack-chunks')).toHaveText('6')
  await expect(page.locator('#stack-payload')).toHaveText('144 B')
  await expect(page.locator('#stack-reads')).toHaveText('12')
  await page.locator('#stack-report-details summary').click()
  for (const state of ['retained', 'transformed', 'sidecar-only', 'dropped', 'unsupported']) {
    await expect(page.locator('#stack-fields')).toContainText(state)
  }

  // Conversion and download must keep working after the assets have loaded.
  await page.context().setOffline(true)
  await page.locator('#stack-channel').selectOption('2')
  await page.locator('#stack-depth').selectOption('1')
  await expect(page.locator('#stack-preview')).toHaveAttribute('aria-label', /111.25, 112.25$/)
  await expect(page.locator('#stack-z-before')).toHaveText('Plane 1 · -2 µm')
  await expect(page.locator('#stack-z-after')).toHaveText('Plane 0 · -2 µm')
  await acceptLosses(page)
  await page.getByRole('button', { name: 'Pause after one chunk' }).click()
  await expect(page.locator('#stack-status')).toContainText('Paused after 1 chunk.')
  await expect(page.locator('#stack-width')).toBeDisabled()
  await expect(page.locator('#stack-identify-count')).toHaveText('6/6')
  await expect(page.locator('#stack-write-count')).toHaveText('1/6')
  await expect(page.locator('#stack-verify-count')).toHaveText('0/6')
  await expect(page.locator('#stack-download')).toBeHidden()
  await page.getByRole('button', { name: 'Resume conversion' }).click()
  await expect(page.locator('#stack-status')).toContainText(
    '6 chunks verified. 36 reopened samples matched.',
  )
  await expect(page.locator('#stack-verify-count')).toHaveText('6/6')
  await page.getByText('Memory and read costs', { exact: true }).click()
  await expect(page.locator('#stack-costs-observed')).toContainText('wrote 5 chunks and reused 1')
  await expect(page.locator('#stack-costs-observed')).toContainText('11 source tiles')
  const files = await downloadStack(page)
  expect(files.size).toBe(11)
  const json = (name: string): unknown => JSON.parse(new TextDecoder().decode(files.get(name)))
  expect(json('.zgroup')).toEqual({ zarr_format: 2 })
  expect(json('0/.zarray')).toMatchObject({
    chunks: [1, 1, 2, 3],
    shape: [3, 2, 2, 3],
    dtype: '>f4',
    compressor: null,
  })
  expect(json('0/.zattrs')).toEqual({ _ARRAY_DIMENSIONS: ['c', 'z', 'y', 'x'] })
  expect(json('.zattrs')).toMatchObject({
    multiscales: [
      {
        version: '0.4',
        datasets: [
          {
            path: '0',
            coordinateTransformations: [
              { type: 'scale', scale: [1, 4, 1, 0.5] },
              { type: 'translation', translation: [0, -2, 2, 2] },
            ],
          },
        ],
      },
    ],
    omero: { channels: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] },
  })
  expect(json('purejsimage.json')).toMatchObject({
    source: {
      selection: { datasetId: 'Scan' },
      chunkTableSha256: 'fa5494fa3d170c0c4b83b3425a752aaf94d77965cb7d17d75789c87bc259d3c7',
    },
    plan: { reverseZ: true, fidelity: 'report' },
  })
  for (const [c, base] of [-0.5, 0.125, 0.25].entries()) {
    for (const z of [0, 1]) {
      expect(samples(files, `0/${c}/${z}/0/0`)).toEqual(
        [0, 1, 2, 10, 11, 12].map((n) => n + base + 100 * (1 - z)),
      )
    }
  }
  expect(errors).toEqual([])

  // The independent Python job consumes these exact browser downloads.
  const root = process.env.PUREJSIMAGE_MEASUREMENT_EXPORTS
  if (root) {
    for (const [name, bytes] of files) {
      const path = join(root, browserName, 'stack', name)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes, { flag: 'wx' })
    }
  }
})

test('resume rejects a changed sample or calibration, then preserves padded edges', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(route)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Open local LIF' }).click()
  await (await chooser).setFiles(sample)
  await expect(page.locator('#stack-source')).toContainText('Local LIF')
  await acceptLosses(page)
  await setTile(page, 'width', '2')
  await expect(page.locator('#stack-chunks')).toHaveText('12')
  await expect(page.locator('#stack-padding')).toHaveText('48 B')
  await page.locator('#stack-pause').click()
  await expect(page.locator('#stack-status')).toContainText('Paused after 1 chunk.')
  const original = await readFile(sample)
  const pixels = Buffer.from(original)
  // This fixture ends with a 212-byte block. Channel A starts 8 bytes into it.
  pixels.writeFloatLE(73.5, pixels.length - 212 + 8)
  const axis = Buffer.from(original)
  const origin = axis.indexOf(Buffer.from('Length="-4"', 'utf16le'))
  expect(origin).toBeGreaterThan(0)
  axis.write('Length="-5"', origin, 'utf16le')
  for (const buffer of [pixels, axis]) {
    const pending = page.waitForEvent('filechooser')
    await page.locator('#stack-rebind').click()
    await (await pending).setFiles({
      name: 'candidate.lif',
      mimeType: 'application/octet-stream',
      buffer,
    })
    await expect(page.locator('#stack-status')).toContainText(
      'content mismatch for purejsimage.json',
    )
    await expect(page.locator('#stack-resume')).toBeVisible()
    await expect(page.locator('#stack-download')).toBeHidden()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.locator('#stack-resume').click()
  await expect(page.locator('#stack-status')).toContainText(
    '12 chunks verified. 36 reopened samples matched.',
  )
  const files = await downloadStack(page)
  expect(samples(files, '0/0/0/0/1')).toEqual([101.5, 0, 111.5, 0])
  await page.locator('#stack-example').click()
  await expect(page.locator('#stack-strict')).toBeChecked()
  await expect(page.locator('#stack-download')).toBeHidden()
  await expect(page.locator('#stack-chunks')).toHaveText('6')
})

test('invalid input, tile limits and a discarded checkpoint leave no stale output', async ({
  page,
}) => {
  await page.goto(route)
  await expect(page.locator('#stack-decision')).toContainText('Strict mode declined')
  await page.locator('#stack-file').setInputFiles({
    name: 'truncated.lif',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([1, 2, 3]),
  })
  await expect(page.locator('#stack-source')).toHaveText('No file open')
  await expect(page.locator('#stack-status')).toHaveAttribute('data-state', 'error')
  await expect(page.locator('#stack-figure')).toBeHidden()
  // A readable LIF with an unsupported spatial unit still cannot be exported.
  const missingUnit = await readFile(sample)
  const unit = missingUnit.indexOf(Buffer.from('Unit="um"', 'utf16le'))
  expect(unit).toBeGreaterThan(0)
  missingUnit.write('Unit="px"', unit, 'utf16le')
  await page.locator('#stack-file').setInputFiles({
    name: 'pixels.lif',
    mimeType: 'application/octet-stream',
    buffer: missingUnit,
  })
  await expect(page.locator('#stack-decision')).toContainText('supported physical length unit')
  await page.locator('#stack-report').check()
  await expect(page.locator('#stack-report')).toBeEnabled()
  await expect(page.locator('#stack-status')).toBeEmpty()
  await expect(page.locator('#stack-width')).toBeDisabled()
  await expect(page.locator('#stack-decision')).toContainText('supported physical length unit')
  await expect(page.locator('#stack-run')).toBeDisabled()
  await expect(page.locator('#stack-figure')).toBeHidden()
  await page.locator('#stack-example').click()
  await acceptLosses(page)
  // Queue both clicks in the same task so cancellation beats the six tiny writes.
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#stack-run')?.click()
    document.querySelector<HTMLButtonElement>('#stack-cancel')?.click()
  })
  await expect(page.locator('#stack-status')).toContainText('Cancelled.')
  await expect(page.locator('#stack-download')).toBeHidden()
  await setTile(page, 'width', '0')
  await expect(page.locator('#stack-status')).toContainText('Choose integer tile edges')
  await expect(page.locator('#stack-payload')).toHaveText('—')
  await expect(page.locator('#stack-run')).toBeDisabled()
  await setTile(page, 'width', '1024')
  await setTile(page, 'height', '1024')
  await expect(page.locator('#stack-budget')).toContainText(/limit|12 MiB/)
  await expect(page.locator('#stack-run')).toBeDisabled()
  await setTile(page, 'height', '2')
  await page.locator('#stack-pause').click()
  await page.locator('#stack-discard').click()
  await expect(page.locator('#stack-download')).toBeHidden()
  await expect(page.locator('#stack-resume')).toBeHidden()
  await expect(page.locator('#stack-status')).toContainText('Checkpoint discarded')
  await expect(page.locator('#stack-run')).toBeEnabled()
  await page.locator('#stack-pause').click()
  await expect(page.locator('#stack-resume')).toBeVisible()
  await page.reload()
  await expect(page.locator('#stack-decision')).toContainText('Strict mode declined')
  await expect(page.locator('#stack-resume')).toBeHidden()
  await expect(page.locator('#stack-download')).toBeHidden()
})

test('feature-detect directory export, publish last and reject occupied output', async ({
  page,
  browserName,
}) => {
  if (browserName !== 'chromium') {
    await page.goto(route)
    await acceptLosses(page)
    if (!(await page.evaluate(() => 'showDirectoryPicker' in window))) {
      await expect(page.locator('#stack-folder-option')).toBeHidden()
      await expect(page.locator('#stack-budget')).toContainText('ZIP limit')
      return
    }
  }
  // Only substitute the native dialog. The worker gets a real browser storage handle.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('scan', { create: true }),
    })
  })
  await page.goto(route)
  await acceptLosses(page)
  // A padded layout just above the ZIP limit must stream to the selected folder.
  await setTile(page, 'width', '1024')
  await setTile(page, 'height', '513')
  await expect(page.locator('#stack-run')).toBeDisabled()
  await page.locator('#stack-folder').check()
  await page.locator('#stack-pause').click()
  await expect(page.locator('#stack-status')).toContainText('Paused after 1 chunk.')
  const contents = () =>
    page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('scan')
      const names: string[] = []
      for await (const name of dir.keys()) names.push(name)
      return names.sort()
    })
  expect(await contents()).toEqual(['0'])
  await page.locator('#stack-resume').click()
  await expect(page.locator('#stack-status')).toContainText('Saved in your folder.')
  await expect(page.locator('#stack-download')).toBeHidden()
  expect(await contents()).toEqual(['.zattrs', '.zgroup', '0', 'purejsimage.json'])
  await page.locator('#stack-run').click()
  await expect(page.locator('#stack-status')).toContainText('Choose an empty folder')
  const value = await page.evaluate(async () => {
    let dir = await navigator.storage.getDirectory()
    for (const part of ['scan', '0', '2', '0', '0']) dir = await dir.getDirectoryHandle(part)
    const file = await (await dir.getFileHandle('0')).getFile()
    return new DataView(await file.arrayBuffer()).getFloat32(4 * (1024 + 2))
  })
  expect(value).toBe(112.25)
})
