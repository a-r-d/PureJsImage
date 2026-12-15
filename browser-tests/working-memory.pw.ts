import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { jpegWithExifOrientation } from '../tests/helpers/jpegxl-untagged-input.ts'
import { run } from '../tests/helpers/working-memory.ts'

test('JPEG memory plans and bounded output match Node', async ({ page }) => {
  const pixels = Uint8Array.from({ length: 128 * 96 * 3 }, (_, i) => (i * 19 + (i % 41)) % 256)
  const jpeg = await sharp(pixels, { raw: { width: 128, height: 96, channels: 3 } })
    .jpeg({ progressive: true })
    .toBuffer()
  const input = jpegWithExifOrientation(jpeg, 6)
  const bundle = await build({
    entryPoints: ['tests/helpers/working-memory.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'budgetApi',
    write: false,
  })
  const code = bundle.outputFiles[0]?.text
  if (!code) throw new Error('Missing browser bundle')
  await page.goto('about:blank')
  await page.addScriptTag({ content: code })
  const actual = await page.evaluate(async (data) => {
    const api: unknown = Reflect.get(globalThis, 'budgetApi')
    if (!api || typeof api !== 'object' || !('run' in api) || typeof api.run !== 'function')
      throw new Error('Missing browser API')
    return api.run(data)
  }, Array.from(input))
  expect(actual).toEqual(await run(Array.from(input)))
})
