import { expect, test } from '@playwright/test'
import { createGeneratedVeloxSpectrumFixture } from '../benchmark/velox-emd/generated-spectrum-fixture.ts'

test('opens a dense Velox spectrum and keeps detector series separate', async ({ page }) => {
  const fixture = createGeneratedVeloxSpectrumFixture({ denseSeries: 2 })
  await page.goto('/scientific/')
  await page.getByRole('tab', { name: 'All package readers' }).click()
  await page.locator('#scientific-generic-files').setInputFiles({
    name: 'spectra.emd',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(fixture.bytes),
  })
  await expect(page.locator('#scientific-generic-primary')).toBeEnabled()
  await page.locator('#scientific-open-generic').click()
  await expect(page.locator('#scientific-metric-physical')).toContainText('purejsimage/velox-emd')
  await expect(page.locator('#scientific-dataset')).toHaveValue(`Spectrum/${fixture.denseId}`)
  await expect(page.locator('#scientific-metric-samples')).toContainText('uint32')
  await page.locator('#scientific-range-mode').selectOption('dataset')
  await expect(page.locator('#scientific-metric-range')).toHaveText('1.00000–108.000')
})
