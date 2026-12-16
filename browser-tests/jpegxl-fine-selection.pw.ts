import { expect, test } from '@playwright/test'
import { exhaustiveJpegXl, fineResult } from '../tests/helpers/jpegxl-parity.ts'

test('JPEG XL fine-photo policy preserves complete browser rows and opaque alpha', async ({
  page,
}) => {
  if (exhaustiveJpegXl) test.setTimeout(600_000)
  await page.goto('/compatibility.html')
  const payload = await page.evaluate(async (original) => {
    const path = '/jpegxl-pipeline.js'
    const namespace: unknown = await import(path)
    if (
      namespace === null ||
      typeof namespace !== 'object' ||
      !('verifyFinePhoto' in namespace) ||
      typeof namespace.verifyFinePhoto !== 'function'
    )
      throw new Error('Missing JPEG XL fine-photo fixture')
    const result: unknown = await namespace.verifyFinePhoto(original)
    const serialized = JSON.stringify(result)
    if (typeof serialized !== 'string') throw new Error('Missing JPEG XL fine-photo result')
    return serialized
  }, exhaustiveJpegXl)
  const result: unknown = JSON.parse(payload)
  expect(result).toMatchObject(fineResult)
  if (
    result === null ||
    typeof result !== 'object' ||
    !('quantizers' in result) ||
    !Array.isArray(result.quantizers) ||
    !('ownedPeak' in result)
  )
    throw new Error('JPEG XL fine-photo result is incomplete')
  expect(result.quantizers.length).toBeGreaterThan(1)
  expect(result.ownedPeak).toBeLessThanOrEqual(67_108_864)
})
