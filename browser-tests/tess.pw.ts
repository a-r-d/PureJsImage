import { expect, test } from '@playwright/test'

test('plots the real Pi Mensae table, preserves flagged observations and supports a keyboard cursor', async ({
  page,
}) => {
  await page.goto('/astronomy/tess/')
  const status = page.locator('#tess-status')
  await expect(status).toContainText('18,264 usable rows of 20,076 · 1,748 in view')
  await expect(page.locator('#tess-summary')).toContainText('-306 ppm')
  const chart = page.locator('#tess-plot')
  const folded = await chart.screenshot()
  await page.getByRole('combobox', { name: 'Time' }).selectOption('all')
  await expect(status).toContainText('18,264 in view')
  expect(await chart.screenshot()).not.toEqual(folded)
  await page.getByRole('combobox', { name: 'Brightness' }).selectOption('sap')
  await page.getByLabel('Exclude flagged rows').uncheck()
  await expect(status).toContainText('19,190 usable rows')
  const slide = page.getByRole('slider')
  await slide.press('Home')
  await expect(page.locator('#tess-reading')).toContainText('Row 0 · 1325.29557 d · 1,435,280.75')
  await slide.press('End')
  await expect(page.locator('#tess-reading')).toContainText(
    'Row 20075 · 1353.17707 d · 1,435,899.375',
  )
  await page.setViewportSize({ width: 360, height: 800 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(360)
})
