import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { loadBundles } from './load-bundles.ts'

declare const browserImages: typeof import('../src/browser.ts')
declare const geometry: typeof import('../src/geometry.ts')
declare const jp2: typeof import('../src/codec-entries/jpeg2000.ts')
declare const jxl: typeof import('../src/codec-entries/jpegxl.ts')

test('decodes the last grayscale pixels when the JPEG 2000 packet header ends in FF', async ({
  page,
}) => {
  await loadBundles(page, {
    browserImages: 'src/browser.ts',
    jp2: 'src/codec-entries/jpeg2000.ts',
  })
  const pixels = await page.evaluate(
    async (data) => {
      const images = browserImages.createImageLibrary([jp2.jpeg2000Codec])
      const image = await images.open(Uint8Array.from(data))
      const crop = await image.crop({ x: 13, y: 13, width: 4, height: 3 }).toRaw()
      return Array.from(crop.data)
    },
    [...(await readFile('tests/fixtures/jpeg2000/terminal-ff.jp2'))],
  )
  expect(pixels).toEqual([169, 188, 75, 172, 132, 77, 174, 124, 158, 182, 105, 77])
})

test('keeps the original crop colors in JPEG 2000 and JPEG-derived JPEG XL thumbnails', async ({
  page,
}) => {
  await loadBundles(page, {
    browserImages: 'src/browser.ts',
    jp2: 'src/codec-entries/jpeg2000.ts',
    jxl: 'src/codec-entries/jpegxl.ts',
  })
  const samples = await page.evaluate(
    async ([first, second]) => {
      const images = browserImages.createImageLibrary([jp2.jpeg2000Codec, jxl.jpegxlCodec])
      const target = { width: 1, height: 1, fit: 'fill' } as const
      const white = await images.open(Uint8Array.from(first))
      const blue = await images.open(Uint8Array.from(second))
      return [
        [...(await white.crop({ x: 28, y: 0, width: 4, height: 4 }).resize(target).toRaw()).data],
        [...(await blue.crop({ x: 152, y: 120, width: 8, height: 8 }).resize(target).toRaw()).data],
      ]
    },
    [
      [...(await readFile('benchmark/corpus/files/jp2/ffmpeg-lossy-rgb8.jp2'))],
      [
        ...(await readFile(
          'benchmark/fixtures/jpegxl/jpeg-reconstruction-v0.12.0/baseline-yuv420.jxl',
        )),
      ],
    ] as const,
  )
  expect(samples).toEqual([
    [255, 255, 255],
    [3, 5, 234],
  ])
})

test('rounds the same canvas bounds for mirrored rotations and half-pixel resizes', async ({
  page,
}) => {
  await loadBundles(page, { browserImages: 'src/browser.ts' })
  const sizes = await page.evaluate(async () => {
    const images = browserImages.createImageLibrary([])
    const angle = (Math.atan2(3, 4) * 180) / Math.PI
    const source = images.create({ width: 7, height: 6, background: '#abcdef' })
    const banner = images.create({ width: 22, height: 11, background: '#abcdef' })
    const results = []
    for (const image of [
      source.rotate(angle),
      source.rotate(-angle),
      banner.resize({ width: 15 }),
    ]) {
      const { width, height } = await image.toRaw()
      results.push([width, height])
    }
    return results
  })
  expect(sizes).toEqual([
    [10, 9],
    [10, 9],
    [15, 8],
  ])
})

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
