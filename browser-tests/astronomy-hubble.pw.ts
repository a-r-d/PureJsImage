import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import sharp from 'sharp'
import { openFits } from '../src/scientific/formats/fits.ts'
import { verifyFitsChecksums } from '../src/scientific/formats/fits-verify.ts'

const save = async (page: Page, format: 'PNG' | 'FITS') => {
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: `Save ${format}` }).click()
  return readFile(await (await pending).path())
}
test('inspect and align real Hubble samples, change colors and save both displays and measurements', async ({
  page,
}) => {
  await page.goto('/astronomy/hubble/')
  await expect(page.locator('#h-png')).toBeEnabled({ timeout: 30000 })
  const image = page.locator('#h-image')
  const raw = page.locator('[id^=h-raw-]')
  await expect(raw).toHaveText(['73.485840', '33.428806', '21.283663'])
  await expect(page.locator('#h-location')).toContainText('X 193 Y 161')
  const center = (160 * 384 + 192) * 8
  const aligned = await save(page, 'FITS')
  const { hdus } = await openFits(aligned)
  expect(hdus).toHaveLength(3)
  const checks = await verifyFitsChecksums(aligned)
  expect(checks.every((h) => h.checksum === 'valid' && h.datasum === 'valid')).toBe(true)
  for (const [index, hdu] of hdus.entries()) {
    // Astropy 8.0.3. Map F555W (192,160) through SkyCoord to each input
    // WCS, then linearly interpolate in x and y.
    const reference = [73.77139503356581, 33.42880630493164, 19.70887307985869]
    expect(aligned.readDoubleBE(hdu.dataByteOffset + center)).toBeCloseTo(
      reference[index] ?? NaN,
      7,
    )
    expect(hdu.bitpix).toBe(-64)
    expect(hdu.dimensions).toEqual([384, 320])
    expect(hdu.cards.find((c) => c.keyword === 'FILTER')?.value).toBe(
      ['F814W', 'F555W', 'F435W'][index],
    )
    expect(hdu.cards.find((c) => c.keyword === 'CRPIX1')?.value).toBeCloseTo(-552.727358499219, 10)
  }
  const colored = await image.screenshot()
  await page.locator('#h-chan-0').selectOption('2')
  await page.locator('#h-chan-1').selectOption('2')
  await page.locator('#h-q').fill('0')
  await expect(page.locator('#h-q-val')).toHaveText('Linear')
  expect(await image.screenshot()).not.toEqual(colored)
  await expect(raw).toHaveText(['73.485840', '33.428806', '21.283663'])
  const png = await sharp(await save(page, 'PNG'))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(png.info).toMatchObject({ width: 384, height: 320 })
  expect(png.data.every((v, i) => i % 4 > 1 || v === png.data[i + 1])).toBe(true)
  expect(png.data.some((v, i) => i % 4 === 0 && v > 0 && v < 255)).toBe(true)
  await page.locator('#h-align').uncheck()
  await expect(page.locator('#h-status')).toHaveText('Original grids')
  const original = await save(page, 'FITS')
  const saved = await openFits(original)
  expect(original.readDoubleBE((saved.hdus[0]?.dataByteOffset ?? 0) + center)).toBe(73.48583984375)
  await image.press('ArrowRight')
  await expect(page.locator('#h-raw-0')).toHaveText('73.306610')
  await page.setViewportSize({ width: 360, height: 750 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.locator('#h-reset').click()
  await expect(page.locator('#h-status')).toHaveText('Aligned · F555W grid')
})
