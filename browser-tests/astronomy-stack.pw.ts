import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { astroPlane } from '../src/scientific/astronomy/frame.ts'
import { createCelestialWcs } from '../src/scientific/astronomy/wcs.ts'
import { openFits } from '../src/scientific/readers/fits.ts'
import { encodeFits, encodeFitsCompressed } from '../src/scientific/writers/fits.ts'
import { encodeXisf } from '../src/scientific/writers/xisf.ts'

async function save(page: Page) {
  const pending = page.waitForEvent('download')
  await page.locator('#stack-save').click()
  return openFits(await readFile(await (await pending).path()))
}

test('finds sources on a Hubble field, aligns simulated shifts, clips and exports count maps', async ({
  page,
}) => {
  await page.goto('/astronomy/stack/')
  await expect(page.locator('#stack-status')).toContainText('7 simulated frames', {
    timeout: 60000,
  })
  await expect(page.locator('#stack-fit')).toContainText('matches to frame 1')
  const [before, after] = (await page.locator('#stack-noise').innerText()).split(' → ').map(Number)
  expect(after).toBeLessThan(before ?? 0)
  expect(Number(await page.locator('#stack-count').innerText())).toBeGreaterThan(20)
  const rejected = Number((await page.locator('#stack-rejected').innerText()).replaceAll(',', ''))
  expect(rejected).toBeGreaterThan(0)
  await page.locator('#stack-rejections').check()
  await expect(page.locator('#stack-details')).toContainText('Pink marks')
  await page.locator('#stack-frame').press('Home')
  await expect(page.locator('#stack-rms')).toHaveText('Reference')
  const file = await save(page)
  expect(file.hdus).toHaveLength(4)
  const original = await openFits(
    await readFile('docs-astro/public/fixtures/astronomy/m51-f555w.fits'),
  )
  const reference = createCelestialWcs((await original.openImage(0)).hdu)
  for (const hdu of file.hdus)
    expect(createCelestialWcs(hdu).pixelToSky(43, 51)).toEqual(reference.pixelToSky(43, 51))
  expect(file.hdus[0]?.cards.some((c) => c.text?.includes('Simulated M51'))).toBe(true)
  expect(file.hdus[0]).toMatchObject({ dimensions: [384, 320], bitpix: -64 })
  const map = astroPlane(await file.openImage(2))
  const values = await map.read({ x: 0, y: 0, width: 384, height: 320 })
  let sum = 0
  for (const value of values.data) sum += value
  expect(sum).toBe(rejected)
  await page.setViewportSize({ width: 360, height: 750 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('stacks lossless HCOMPRESS exposures from the local file picker', async ({ page }) => {
  const inputs = await Promise.all(
    [0, 1].map(async (offset) => {
      const bytes = await encodeFitsCompressed({
        dimensions: [8, 8],
        values: Int16Array.from({ length: 64 }, (_, i) => i + offset),
        compression: 'HCOMPRESS_1',
      })
      return {
        name: `exposure-${offset}.fits.fz`,
        mimeType: 'application/fits',
        buffer: Buffer.from(bytes),
      }
    }),
  )
  await page.goto('/astronomy/stack/')
  await page.locator('#stack-model').selectOption('none')
  await page.locator('#stack-method').selectOption('mean')
  await page.locator('#stack-files').setInputFiles(inputs)
  await expect(page.locator('#stack-status')).toContainText('2 local frames')
  const output = await save(page)
  const source = astroPlane(await output.openImage(0))
  const frame = await source.read({ x: 0, y: 0, width: 8, height: 8 })
  expect(frame.data).toEqual(Float64Array.from({ length: 64 }, (_, i) => i + 0.5))
})

test('combines local FITS and XISF measurements without quantizing fractional means', async ({
  page,
}) => {
  const fits = await encodeFits({
    dimensions: [3, 2],
    values: Float64Array.of(-1, 0, 10, 13, 16, NaN),
  })
  const xisf = await encodeXisf({
    images: [{ width: 3, height: 2, values: Uint16Array.of(0, 0, 11, 14, 19, 7) }],
  })
  await page.goto('/astronomy/stack/')
  await page.locator('#stack-model').selectOption('none')
  await page.locator('#stack-method').selectOption('mean')
  await page.locator('#stack-files').setInputFiles([
    { name: 'first.fits', mimeType: 'application/fits', buffer: Buffer.from(fits) },
    { name: 'second.xisf', mimeType: 'application/octet-stream', buffer: Buffer.from(xisf) },
  ])
  await expect(page.locator('#stack-status')).toContainText('2 local frames', { timeout: 60000 })
  await expect(page.locator('#stack-rejections')).toBeDisabled()
  const output = await save(page)
  const image = astroPlane(await output.openImage(0))
  const region = { x: 0, y: 0, width: 3, height: 2 }
  expect([...(await image.read(region)).data]).toEqual([-0.5, 0, 10.5, 13.5, 17.5, 7])
  const coverage = astroPlane(await output.openImage(1))
  expect([...(await coverage.read(region)).data]).toEqual([2, 2, 2, 2, 2, 1])
})

test('checks FITS positions in the worker, carries units through the stack and rejects mixed units', async ({
  page,
}) => {
  const exposure = async (offset: number, unit: string) => {
    const samples = new Float32Array(64 * 64)
    for (const [x, y] of [
      [10, 10],
      [22, 16],
      [13, 43],
      [45, 26],
      [51, 51],
    ] as const)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) samples[(y + dy) * 64 + x + offset + dx] = 100
    const bytes = await encodeFits({
      dimensions: [64, 64],
      values: samples,
      header: {
        CTYPE1: 'RA---TAN',
        CTYPE2: 'DEC--TAN',
        CRPIX1: 33 + offset,
        CRPIX2: 33,
        CRVAL1: 22,
        CRVAL2: -30,
        CDELT1: -0.001,
        CDELT2: 0.001,
        BUNIT: unit,
      },
    })
    return {
      name: `image${offset}.fits`,
      mimeType: 'application/fits',
      buffer: Buffer.from(bytes),
    }
  }
  const first = await exposure(0, 'K')
  await page.goto('/astronomy/stack/')
  await page.locator('#stack-files').setInputFiles([first, await exposure(3, 'K')])
  await expect(page.locator('#stack-fit')).toContainText('5 of 5 projected stars')
  const output = await save(page)
  const image = await output.openImage(0)
  expect(image.channels[0]?.unit).toBe('K')
  expect((await astroPlane(image).read({ x: 10, y: 10, width: 1, height: 1 })).data[0]).toBeCloseTo(
    100,
    7,
  )
  for (const hdu of output.hdus) {
    expect(createCelestialWcs(hdu).pixelToSky(32, 32).lon).toBeCloseTo(22, 8)
    if (!hdu.primary) expect(hdu.cards.some((card) => card.keyword === 'BUNIT')).toBe(false)
  }
  await page.locator('#stack-files').setInputFiles([first, await exposure(3, 'ADU')])
  await expect(page.locator('#stack-status')).toContainText('same brightness unit')
  await expect(page.locator('#stack-save')).toBeDisabled()
})

test('reprojects the real TESS cutouts onto their SIP grid on demand', async ({ page }) => {
  const transfers: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/fixtures/tess/')) transfers.push(request.url())
  })
  await page.goto('/astronomy/stack/')
  await expect(page.locator('#stack-status')).toContainText('7 simulated frames', {
    timeout: 30000,
  })
  expect(transfers).toHaveLength(0)
  await page.locator('#stack-tess').click()
  await expect(page.locator('#stack-status')).toContainText('7 TESS frames', { timeout: 30000 })
  expect(transfers).toHaveLength(7)
  await expect(page.locator('#stack-rejected')).toHaveText('55')
  await page.locator('#stack-frame').fill('2')
  await expect(page.locator('#stack-fit')).toContainText('114 of 116 projected stars')
  const file = await save(page)
  const ref = await file.openImage(0)
  expect(ref.channels[0]?.unit).toBe('electrons/s')
  for (const hdu of file.hdus) {
    const wcs = createCelestialWcs(hdu)
    expect(wcs.distortion).toBe('SIP')
    // Independent Astropy sky solution for the first cutout.
    const center = wcs.pixelToSky(128, 128)
    expect(center.lon).toBeCloseTo(319.4139436981151, 8)
    expect(center.lat).toBeCloseTo(-41.231867539716, 8)
  }
})
