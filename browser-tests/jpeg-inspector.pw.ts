import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'

test('selects actual scan prefixes, switches encoding and fits narrow screens', async ({
  page,
}) => {
  await page.goto('/tools/jpeg-inspector/')
  await expect(page.locator('#jpg-mode')).toHaveText('Progressive')
  await expect(page.locator('#jpg-sampling')).toHaveText('4:2:0')
  const preview = page.locator('#jpg-image')
  await expect(preview).toBeVisible()
  const final = await preview.screenshot()
  await page.getByRole('button', { name: /^Scan 1,/ }).click()
  await expect(page.locator('#jpg-details')).toContainText('Block averages')
  await expect(preview).toBeVisible()
  expect(await preview.screenshot()).not.toEqual(final)
  await page.getByRole('button', { name: /^Scan 1,/ }).press('ArrowRight')
  await expect(page.locator('#jpg-scan')).toContainText('Scan 2 of')
  await page.getByRole('button', { name: 'Baseline sample' }).click()
  await expect(page.locator('#jpg-mode')).toHaveText('Baseline')
  await expect(page.locator('#jpg-sampling')).toHaveText('4:4:4')
  await expect(page.locator('#jpg-scan')).toContainText('Scan 1 of 1')
  await page.setViewportSize({ width: 360, height: 720 })
  await page.locator('#jpg-summary').click()
  await expect(page.locator('#jpg-rows')).toContainText('SOF0')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('keeps the file and tag values local, reports only structure and recovers from bad input', async ({
  page,
}) => {
  const input = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'red' } })
    .withMetadata({ exif: { IFD0: { Artist: 'Private Artist' } } })
    .jpeg({ progressive: true })
    .toBuffer()
  await page.goto('/tools/jpeg-inspector/')
  await expect(page.locator('#jpg-image')).toBeVisible()
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith('http')) requests.push(request.url())
  })
  const picker = page.locator('#jpg-file')
  await picker.setInputFiles({
    name: 'bad.jpg',
    mimeType: 'image/jpeg',
    buffer: input.subarray(0, -2),
  })
  await expect(page.locator('#jpg-status')).toContainText('end marker')
  await expect(page.locator('#jpg-result')).toBeHidden()
  await picker.setInputFiles({ name: 'private-photo.jpg', mimeType: 'image/jpeg', buffer: input })
  await expect(page.locator('#jpg-dimensions')).toHaveText('64 × 32')
  await expect(page.locator('#jpg-metadata')).toContainText('EXIF present · ICC present')
  await expect(page.locator('#jpg-result')).not.toContainText('Private Artist')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save structure as JSON' }).click()
  const report = await readFile(await (await download).path(), 'utf8')
  expect(report).toContain('"Progressive"')
  expect(report).not.toMatch(/private-photo|Private Artist/i)
  expect(requests).toEqual([])
})
