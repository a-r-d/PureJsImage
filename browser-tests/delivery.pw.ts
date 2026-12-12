import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { run } from '../tests/helpers/delivery.ts'

test('browser crops, optimized PNGs and shared APNG palettes match decoded samples', async ({
  page,
}) => {
  const pixels = Uint8Array.from({ length: 128 * 96 * 3 }, (_, i) => (i * 19 + (i % 41)) % 256)
  const input = await sharp(pixels, { raw: { width: 128, height: 96, channels: 3 } })
    .jpeg()
    .toBuffer()
  const bundle = await build({
    entryPoints: ['tests/helpers/delivery.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'deliveryApi',
    write: false,
  })
  const code = bundle.outputFiles[0]?.text
  if (!code) throw new Error('Missing browser bundle')
  await page.goto('about:blank')
  await page.addScriptTag({ content: code })
  const args = {
    photo: Array.from(input),
    frames: Array.from(readFileSync('tests/fixtures/apng/valid/10frame_gradient.png')),
  }
  const actual = await page.evaluate(async (data) => {
    const api: unknown = Reflect.get(globalThis, 'deliveryApi')
    if (!api || typeof api !== 'object' || !('run' in api) || typeof api.run !== 'function')
      throw new Error('Missing browser API')
    return api.run(data)
  }, args)
  expect(actual).toEqual(await run(args))
})
