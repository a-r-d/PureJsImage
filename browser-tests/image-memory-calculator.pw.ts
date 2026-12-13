import { expect, test } from '@playwright/test'

test('estimates resize buffers as jobs and copies change without sending data', async ({
  page,
}) => {
  await page.goto('/tools/image-memory-calculator/')
  const summary = page.locator('#memory-result')
  await expect(summary).toContainText('209,280,000 bytes for 4 jobs')
  await expect(summary).toContainText('56.42 MiB left in the 256 MiB budget')
  await expect(summary).toContainText('5 jobs fit')
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' || request.resourceType() === 'fetch')
      requests.push(request.url())
  })
  await page.getByRole('button', { name: '24 MP batch' }).click()
  await expect(summary).toContainText('408,000,000 bytes')
  await expect(summary).toContainText('133.1 MiB over')
  await expect(summary).toContainText('2 jobs fit')
  await page.getByLabel('Concurrent jobs').fill('2')
  await expect(summary).toContainText('204,000,000 bytes')
  await page.getByLabel('Keep an extra copy').check()
  await expect(summary).toContainText('396,000,000 bytes')
  await expect(summary).toContainText('1 job fits')
  await page.getByRole('button', { name: '16-bit scan' }).click()
  await expect(page.getByLabel('Keep an extra copy')).not.toBeChecked()
  await expect(summary).toContainText('202,097,152 bytes for 1 job')
  await page.getByLabel('Pixel budget').fill('128')
  await expect(summary).toContainText('Even one job exceeds')
  expect(requests).toEqual([])
})

test('handles invalid edits and exact fits on narrow dark screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/tools/image-memory-calculator/')
  const summary = page.locator('#memory-result')
  await expect(summary).toBeVisible()
  const width = page.getByLabel('Source width')
  await width.fill('')
  await expect(page.getByRole('alert')).toContainText('Source width must be a whole number')
  await expect(summary).toBeHidden()
  await width.fill('256')
  await page.getByLabel('Source height').fill('256')
  await page.getByLabel('Output width').fill('256')
  await page.getByLabel('Output height').fill('256')
  await page.getByRole('combobox', { name: 'Channels' }).selectOption('2')
  await page.getByLabel('Bits per channel').selectOption('16')
  await page.getByLabel('Concurrent jobs').fill('2')
  await page.getByLabel('Pixel budget').fill('1')
  await expect(summary).toContainText('1,048,576 bytes for 2 jobs')
  await expect(summary).toContainText('Exactly at the pixel budget')
  await expect(page.getByRole('link', { name: 'See estimate · 1 MiB' })).toBeVisible()
  await expect(page.getByRole('alert')).toBeHidden()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true)
})
