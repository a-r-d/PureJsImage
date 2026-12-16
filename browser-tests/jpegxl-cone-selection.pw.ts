import { expect, test } from '@playwright/test'
import { coneResult, exhaustiveJpegXl } from '../tests/helpers/jpegxl-parity.ts'

test('JPEG XL cone selection preserves independently verified samples', async ({ page }) => {
  if (exhaustiveJpegXl) test.setTimeout(600_000)
  await page.goto('/compatibility.html')
  const payload = await page.evaluate(async (original) => {
    const path = '/jpegxl-pipeline.js'
    const namespace: unknown = await import(path)
    if (
      namespace === null ||
      typeof namespace !== 'object' ||
      !('verifyConePhoto' in namespace) ||
      typeof namespace.verifyConePhoto !== 'function'
    )
      throw new Error('Missing JPEG XL public photo fixture')
    const result: unknown = await namespace.verifyConePhoto(original)
    const serialized = JSON.stringify(result)
    if (typeof serialized !== 'string') throw new Error('Missing JPEG XL photo result')
    return serialized
  }, exhaustiveJpegXl)
  const result: unknown = JSON.parse(payload)
  expect(result).toMatchObject(coneResult)
})
