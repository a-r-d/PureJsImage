import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, firefox, webkit } from '@playwright/test'
import sharp from 'sharp'

const types = ['jpeg', 'png', 'webp'] as const
const fixtures = new Map<string, Buffer>()
for (let tag = 1; tag <= 8; tag++) {
  const jpeg = await readFile(`docs-astro/public/fixtures/exif/orientation-${tag}.jpg`)
  for (const type of types) {
    const prepared = sharp(jpeg).withMetadata({ orientation: tag })
    const file =
      type === 'jpeg'
        ? jpeg
        : type === 'png'
          ? await prepared.png().toBuffer()
          : await prepared.webp({ lossless: true }).toBuffer()
    const meta = await sharp(file).metadata()
    assert.deepEqual(
      [meta.format, meta.orientation, meta.width, meta.height],
      [type, tag, tag <= 4 ? 384 : 256, tag <= 4 ? 256 : 384],
    )
    fixtures.set(`/${tag}.${type}`, file)
  }
}

const lines = ['engine,version,format,tag,path,width,height,markers']
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch(
    engine === chromium ? { channel: 'chrome', chromiumSandbox: true } : {},
  )
  try {
    const page = await browser.newPage()
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>EXIF test</title>',
        })
      const body = fixtures.get(path)
      if (!body) return route.abort()
      return route.fulfill({ contentType: `image/${path.split('.')[1]}`, body })
    })
    await page.goto('https://fixtures.invalid/')
    const rows = await page.evaluate(async (formats) => {
      const markers = [
        [56, 52, 255, 202, 88],
        [328, 52, 255, 247, 233],
        [56, 204, 25, 62, 53],
        [328, 204, 72, 213, 207],
      ] as const
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw Error('Missing Canvas 2D')
      const output: string[] = []
      for (const type of formats) {
        for (let tag = 1; tag <= 8; tag++) {
          const path = `/${tag}.${type}`
          const blob = await (await fetch(path)).blob()
          const image = new Image()
          image.src = path
          await image.decode()
          const check = (name: string, source: HTMLImageElement | ImageBitmap) => {
            const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width
            const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height
            canvas.width = width
            canvas.height = height
            ctx.drawImage(source, 0, 0)
            const matches = (x: number, y: number, r: number, g: number, b: number) => {
              const pixel = ctx.getImageData(x, y, 1, 1).data
              return [r, g, b].every((c, i) => Math.abs(c - (pixel[i] ?? -255)) <= 24)
            }
            const upright =
              width === 384 &&
              height === 256 &&
              markers.every(([x, y, r, g, b]) => matches(x, y, r, g, b))
            const stored =
              width === (tag < 5 ? 384 : 256) &&
              height === (tag < 5 ? 256 : 384) &&
              markers.every(([x, y, r, g, b]) => {
                const xs = [x, 383 - x, 383 - x, x, y, y, 255 - y, 255 - y]
                const ys = [y, y, 255 - y, 255 - y, x, 383 - x, 383 - x, x]
                return matches(xs[tag - 1] ?? -1, ys[tag - 1] ?? -1, r, g, b)
              })
            output.push(
              [
                type,
                tag,
                name,
                width,
                height,
                upright ? 'upright' : stored ? 'stored' : 'other',
              ].join(','),
            )
          }
          check('img', image)
          for (const plan of ['default', 'from-image', 'none'] as const) {
            try {
              const bitmap =
                plan === 'default'
                  ? await createImageBitmap(blob)
                  : await createImageBitmap(blob, { imageOrientation: plan })
              check(plan, bitmap)
              bitmap.close()
            } catch (error) {
              output.push(
                [type, tag, plan, 0, 0, error instanceof Error ? error.name : 'failure'].join(','),
              )
            }
          }
        }
      }
      return output
    }, types)
    for (const row of rows) lines.push([engine.name(), browser.version(), row].join(','))
  } finally {
    await browser.close()
  }
}
console.log(lines.join('\n'))
