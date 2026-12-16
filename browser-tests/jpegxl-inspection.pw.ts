import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { inspectJpegXl } from '../src/jpegxl.ts'

test('JPEG XL inspection agrees on animation, preview and floating-point alpha', async ({
  page,
}) => {
  await page.goto('/compatibility.html')
  for (const name of [
    'm8-sequence/spline',
    'm6-preview/embedded-preview',
    'practical-float/gray16-alpha32-associated',
  ]) {
    const bytes = await readFile(new URL(`../tests/fixtures/jpegxl/${name}.jxl`, import.meta.url))
    const expected = await inspectJpegXl(bytes)
    const actual: unknown = await page.evaluate(async (input) => {
      const path = '/jpegxl-pipeline.js'
      return (await import(path)).inspectJpegXl(new Uint8Array(input))
    }, Array.from(bytes))
    expect(actual).toEqual(expected)
  }
})
