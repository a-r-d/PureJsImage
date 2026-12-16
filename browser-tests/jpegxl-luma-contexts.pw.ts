import { expect, test } from '@playwright/test'
import { lumaFixture } from '../tests/helpers/jpegxl-parity.ts'

test('luma and spatial context selection and LIMIT recovery match Node', async ({ page }) => {
  if (lumaFixture.exhaustive) test.setTimeout(1_200_000)
  await page.goto('/compatibility.html')
  const actual = await page.evaluate(async (blocks) => {
    const path = '/jpegxl-pipeline.js'
    const module = await import(path)
    const results = []
    for (const failure of ['limit', 'group-limit', 'none'])
      results.push(await module.verifyJpegXlLumaContexts(true, blocks, failure))
    return results
  }, lumaFixture.blocks)
  expect(actual).toEqual(lumaFixture.results)
})
