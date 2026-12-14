import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const browserImages: typeof import('../src/browser.ts')
declare const geometry: typeof import('../src/geometry.ts')

test('streams warps and removes the temporary IndexedDB store after reversing rows', async ({
  page,
}) => {
  await page.route('https://geometry.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<body></body>' }),
  )
  await page.goto('https://geometry.test/')
  for (const [entry, globalName] of [
    ['src/browser.ts', 'browserImages'],
    ['src/geometry.ts', 'geometry'],
  ] as const) {
    const result = await build({
      entryPoints: [entry],
      globalName,
      platform: 'browser',
      bundle: true,
      write: false,
      format: 'iife',
    })
    const content = result.outputFiles[0]?.text
    if (!content) throw new Error('Missing browser bundle')
    await page.addScriptTag({ content })
  }
  const result = await page.evaluate(async () => {
    const images = browserImages.createImageLibrary([])
    const width = 67,
      height = 91
    const data = Uint8Array.from({ length: width * height }, (_, i) => (i * 3) % 251)
    const input = images.fromRaw(data, { width, height, format: 'gray8' })
    const flipped = await input
      .warp(geometry.affine([1, 0, 0, -1], { dy: height - 1, maxMemoryBytes: 0 }))
      .toRaw()
    const ok = flipped.data.every(
      (value, i) => value === data[(height - 1 - Math.floor(i / width)) * width + (i % width)],
    )
    const dbs = await indexedDB.databases()
    const mask = images.fromRaw(Uint8Array.of(0, 40, 80, 120, 160), {
      width: 5,
      height: 1,
      format: 'gray8',
    })
    const map = { width: 1, height: 1, format: 'gray8', data: Uint8Array.of(255) } as const
    const moved = await mask
      .warp(geometry.fisheye({ strength: 1, radius: 2 }))
      .warp(geometry.displace(map, { x: 1 }))
      .warp(geometry.skew({ x: 20 }))
      .toRaw()
    return {
      ok,
      remaining: dbs.filter((db) => db.name?.startsWith('purejsimage-warp-')).length,
      moved: Array.from(moved.data),
    }
  })
  expect(result).toEqual({ ok: true, remaining: 0, moved: [0, 0, 70, 80, 90] })
})
