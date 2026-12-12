import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const comparison: typeof import('../src/rgba.ts')

test('compares transparent pixels and locates visible differences in a browser', async ({
  page,
}) => {
  const bundle = await build({
    entryPoints: ['src/rgba.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'comparison',
    write: false,
  })
  const code = bundle.outputFiles[0]?.text
  if (!code) throw new Error('Missing RGBA bundle')
  await page.addScriptTag({ content: code })
  const result = await page.evaluate(() => {
    const layout = { width: 2, height: 2, stride: 8, format: 'rgba8', alpha: 'straight' } as const
    const a = { ...layout, data: new Uint8Array(16) }
    const b = { ...layout, data: Uint8Array.of(255, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0) }
    const pixels = new ImageData(layout.width, layout.height)
    const output = { ...layout, data: new Uint8Array(pixels.data.buffer) }
    const changes = comparison.diff(a, b, { output, tolerance: 1 })
    const bounds = comparison.trimBounds(b, { tolerance: 1 })
    return { changes, bounds, bytes: Array.from(pixels.data) }
  })
  const region = { x: 0, y: 1, width: 1, height: 1 }
  expect(result).toEqual({
    changes: { mismatches: 1, fraction: 0.25, region },
    bounds: { region, empty: false },
    bytes: [0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0],
  })
})
