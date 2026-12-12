import { expect, test } from '@playwright/test'
import { lumaResults } from '../tests/helpers/jpegxl-parity.ts'

test('original-size luma and spatial context selection and LIMIT recovery match Node', async ({
  page,
}) => {
  test.setTimeout(1_200_000)
  await page.goto('/compatibility.html')
  const actual = await page.evaluate(async () => {
    const path = '/jpegxl-pipeline.js'
    const module = await import(path)
    const results = []
    for (const failure of ['limit', 'group-limit', 'none'])
      results.push(await module.verifyJpegXlLumaContexts(true, failure))
    return results
  })
  expect(actual).toEqual(lumaResults)
})
