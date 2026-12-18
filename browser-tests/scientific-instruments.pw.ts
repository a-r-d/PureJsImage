import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

for (const [name, reader, type] of [
  ['height.lext', 'lext', 'float64'],
  ['layer.plux', 'plux', 'float64'],
  ['plane.prz', 'panta-rhei', 'int16'],
  ['surface.datx', 'datx', 'float64'],
  ['dense.mnc', 'minc2', 'float64'],
] as const) {
  test(`opens ${name} through browser reader discovery`, async ({ page }) => {
    await page.goto('/scientific/')
    await page.getByRole('tab', { name: 'All package readers' }).click()
    await page.locator('#scientific-generic-files').setInputFiles({
      name,
      mimeType: 'application/octet-stream',
      buffer: readFileSync(`tests/fixtures/scientific-containers/${name}`),
    })
    await expect(page.locator('#scientific-generic-primary')).toBeEnabled()
    await page.locator('#scientific-open-generic').click()
    await expect(page.locator('#scientific-metric-physical')).toContainText(`purejsimage/${reader}`)
    await expect(page.locator('#scientific-metric-samples')).toContainText(type)
  })
}
