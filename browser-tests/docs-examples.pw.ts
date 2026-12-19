import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { pages, sample } from '../docs-astro/src/data/docs/catalog.ts'
import { previewJpegBytes } from './docs-preview.ts'

for (const { path, data } of pages) {
  if (data.runtime !== 'Browser' || ('unreleased' in data && data.unreleased)) continue

  test(`run the published browser example at ${path}`, async ({ page }) => {
    const snippets =
      'example' in data ? [data.example] : data.sections.flatMap(({ code }) => (code ? [code] : []))
    expect(snippets).toHaveLength(1)
    const code = snippets[0]
    if (!code) throw new Error(`Missing example at ${path}`)
    const bundle = await build({
      stdin: { contents: code, resolveDir: process.cwd() },
      tsconfigRaw: {}, // Resolve package exports from dist without the repository's source aliases.
      bundle: true,
      format: 'esm',
      platform: 'browser',
      write: false,
    })
    const body = bundle.outputFiles[0]?.text
    if (!body) throw new Error(`Missing bundle at ${path}`)

    // The worker chapter starts another copy of this module using import.meta.url.
    await page.route('/worker-demo.js', (route) =>
      route.fulfill({ body, contentType: 'text/javascript' }),
    )
    await page.route('/photo.jpg', (route) => route.fulfill({ path: `docs-astro/public${sample}` }))
    await page.route('/example.html', (route) =>
      route.fulfill({ body: '<!doctype html><body></body>', contentType: 'text/html' }),
    )
    await page.goto('/example.html')
    const logs: Promise<unknown[]>[] = []
    const workers: string[] = []
    page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname))
    page.on('console', (message) => {
      if (message.type() === 'log')
        logs.push(Promise.all(message.args().map((arg) => arg.jsonValue())))
    })
    await page.evaluate(async (url) => {
      await import(url)
    }, '/worker-demo.js')

    if (data.id === 'browser' || data.id === 'from-canvas') {
      const result = await page.evaluate(async () => {
        const img = document.querySelector('img')
        if (!img) throw new Error('Missing preview')
        await img.decode()
        // Take a decoded snapshot before reading pixels. WebKit can defer the
        // first paint of an image element even after its size is available.
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Canvas unavailable')
        const snapshot = await createImageBitmap(img)
        ctx.drawImage(snapshot, 0, 0)
        snapshot.close()
        return [img.naturalWidth, img.naturalHeight, ...ctx.getImageData(0, 0, 1, 1).data]
      })
      if (data.id === 'from-canvas') expect(result).toEqual([160, 80, 82, 58, 158, 255])
      else {
        expect(result.slice(0, 2)).toEqual([480, 296])
        expect(result[5]).toBe(255)
      }
    } else if (data.id === 'to-image-data') {
      const result = await page.evaluate(() => {
        const canvas = document.querySelector('canvas')
        const ctx = canvas?.getContext('2d')
        if (!canvas || !ctx) throw new Error('Missing image canvas')
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        return [canvas.width, canvas.height, pixels.length, pixels[3]]
      })
      expect(result).toEqual([320, 197, 252160, 255])
    } else {
      const output = await Promise.all(logs)
      if (data.id === 'workers') {
        expect(workers).toEqual(['/worker-demo.js'])
        expect(output).toEqual([[previewJpegBytes]])
      } else if (data.id === 'from-image-data')
        expect(output).toEqual([[200, 100], [[255, 80, 0, 255]]])
      else if (data.id === 'to-uint8-array')
        expect(output).toEqual([['image/jpeg', previewJpegBytes]])
      else if (data.id === 'to-blob')
        expect(output).toEqual([['image/jpeg', previewJpegBytes, true]])
      else throw new Error(`Add an output check for ${path}`)
    }
  })
}
