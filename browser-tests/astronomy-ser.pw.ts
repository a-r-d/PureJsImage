import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { encodeSer } from '../src/scientific/astronomy/ser.ts'
import { openFits } from '../src/scientific/readers/fits.ts'

test('ranks local SER frames, switches alignment and exports scientific mean and counts', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/astronomy/planetary/')
  const frames = [0, 10, 60, 20].map((peak) =>
    Uint16Array.from({ length: 24 * 20 }, (_, i) => 100 + (i === 250 ? peak : 0)),
  )
  const bytes = await encodeSer({
    width: 24,
    height: 20,
    layout: 'MONO',
    pixelDepth: 16,
    frameCount: 4,
    frames,
  })
  await page
    .locator('#file')
    .setInputFiles({
      name: 'lucky.ser',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(bytes),
    })
  await expect(page.locator('#kept')).toHaveText('1 of 4')
  await page.getByRole('button', { name: 'View sharpest' }).click()
  await expect(page.locator('#rank')).toHaveText('Rank 1 of 4')
  await expect(page.locator('#time')).toContainText('Frame 3')
  await page.locator('#align').uncheck()
  await expect(page.locator('#keep')).toBeEnabled()
  await page.locator('#keep').press('End')
  await expect(page.locator('#kept')).toHaveText('4 of 4')
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save stack as FITS' }).click()
  const file = await readFile(await (await pending).path())
  const fits = await openFits(file)
  expect(fits.hdus[0]).toMatchObject({ dimensions: [24, 20], bitpix: -64 })
  expect(file.readDoubleBE((fits.hdus[0]?.dataByteOffset ?? 0) + 250 * 8)).toBe(122.5)
  expect(fits.hdus[1]?.cards.find((c) => c.keyword === 'EXTNAME')?.value).toBe('COVERAGE')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('rejects a substituted public recording before decoding', async ({ page }) => {
  await page.route('**/16bit_mono.ser', (route) => route.fulfill({ body: 'short' }))
  await page.goto('/astronomy/planetary/')
  await page.getByRole('button', { name: /Load lunar/ }).click()
  await expect(page.locator('#status')).toContainText('SHA-256')
  await expect(page.locator('#desk')).toBeHidden()
})
