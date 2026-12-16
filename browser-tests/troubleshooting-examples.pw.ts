import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { sample } from '../docs-astro/src/data/docs/catalog.ts'
import { browser } from '../docs-astro/src/data/troubleshooting/browser.ts'
import { previewJpegBytes } from './docs-preview.ts'

for (const { id, code } of browser) {
  test(`run the troubleshooting example for ${id}`, async ({ page }) => {
    for (const file of ['orientation-2.jpg', 'orientation-6.jpg']) {
      const path = `/fixtures/exif/${file}`
      await page.route(path, (route) => route.fulfill({ path: `docs-astro/public${path}` }))
    }
    await page.route('/photo.jpg', (route) => route.fulfill({ path: `docs-astro/public${sample}` }))
    await page.route('/problem.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
    )
    await page.goto('/problem.html')

    const logs: Promise<unknown[]>[] = []
    const workers: string[] = []
    page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname))
    page.on('console', (message) => {
      if (message.type() === 'log')
        logs.push(Promise.all(message.args().map((arg) => arg.jsonValue())))
    })

    async function run(source: string, url: string) {
      const built = await build({
        stdin: { contents: source, resolveDir: process.cwd() },
        tsconfigRaw: {},
        bundle: true,
        platform: 'browser',
        format: 'esm',
        write: false,
      })
      const body = built.outputFiles[0]?.text
      if (!body) throw new Error(`Missing example for ${id}`)
      await page.route(url, (route) => route.fulfill({ body, contentType: 'text/javascript' }))
      await page.evaluate(async (path) => {
        await import(path)
      }, url)
    }

    // Use the same file URL in the page and the preview worker.
    await run(code, '/preview.js')
    if (id === 'vercel-413') {
      expect(await Promise.all(logs)).toEqual([['image/jpeg', true]])
    } else if (id === 'sideways-phone-photo' || id === 'mirrored-canvas-crop') {
      const size = await page.evaluate(() => {
        const source = document.querySelector('img, canvas')
        if (!(source instanceof HTMLCanvasElement || source instanceof HTMLImageElement))
          throw new Error('Missing preview')
        const ctx = document.createElement('canvas').getContext('2d')
        if (!ctx) throw new Error('Canvas 2D unavailable')
        ctx.drawImage(source, 0, 0)
        const [r = 0, g = 0, b = 255] =
          source instanceof HTMLImageElement
            ? ctx.getImageData(28, 26, 1, 1).data
            : ctx.getImageData(56, 52, 1, 1).data
        return [source.width, source.height, r > 210 && g > 155 && b < 115]
      })
      if (id === 'sideways-phone-photo') {
        expect(size).toEqual([192, 128, true])
        expect(await Promise.all(logs)).toEqual([[256, 384, 192, 128]])
      } else expect(size).toEqual([96, 96, true])
    } else if (id === 'transparent-png-black') {
      expect(await Promise.all(logs)).toEqual([['image/jpeg', 255, 255, 255, 255]])
    } else if (id === 'canvas-webp-fallback') {
      // Exercise the fallback even on browsers with a built-in WebP encoder.
      await run(
        code.replace("canvas.toBlob(resolve, 'image/webp')", "canvas.toBlob(resolve, 'image/png')"),
        '/fallback.js',
      )
      const [native, fallback] = await Promise.all(logs)
      expect(native?.slice(1)).toEqual(['image/webp', 64, 32])
      expect(fallback).toEqual(['image/png', 'image/webp', 64, 32])
    } else if (id === 'tainted-canvas') {
      const origin = 'https://images.example.test'
      const path = `docs-astro/public${sample}`
      await page.route(`${origin}/allowed.jpg`, (route) =>
        route.fulfill({ path, headers: { 'Access-Control-Allow-Origin': '*' } }),
      )
      await page.route(`${origin}/blocked.jpg`, (route) => route.fulfill({ path }))
      await run(code.replace('/photo.jpg', `${origin}/allowed.jpg`), '/cors.js')
      expect(await Promise.all(logs)).toEqual([
        ['image/png', true],
        ['image/png', true],
      ])
      const blocked = code.replace('/photo.jpg', `${origin}/blocked.jpg`)
      await expect(
        run(blocked.replace("image.crossOrigin = 'anonymous'", ''), '/tainted.js'),
      ).rejects.toThrow(/security|taint|insecure/iu)
    } else if (id === 'stale-preview') {
      expect(workers).toContain('/preview.js')
      expect(await Promise.all(logs)).toEqual([['Preview', 350, previewJpegBytes]])
    } else if (id === 'wrong-rgba-colors') {
      expect(await Promise.all(logs)).toEqual([[255, 0, 0, 128, 0, 0, 255, 255]])
    } else throw new Error(`Add an output check for ${id}`)
  })
}
