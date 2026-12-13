import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { astroPlane } from '../src/scientific/astronomy/frame.ts'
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
