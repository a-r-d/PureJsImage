import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

test('round-trips ImageData, Canvas, OffscreenCanvas and PNG with one shared pipeline', async ({
  page,
}) => {
  const bundle = await build({
    entryPoints: ['tests/helpers/canvas.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'canvasApi',
    write: false,
  })
  const code = bundle.outputFiles[0]?.text
  if (!code) throw new Error('Missing Canvas bundle')
  await page.goto('about:blank')
  await page.addScriptTag({ content: code })
  const actual = await page.evaluate(async () => {
    const api: unknown = Reflect.get(globalThis, 'canvasApi')
    if (!api || typeof api !== 'object' || !('run' in api) || typeof api.run !== 'function')
      throw new Error('Missing browser API')
    return api.run()
  })
  const exact = [42, 13, 81, 127, 9, 7, 2, 0]
  const red = [255, 0, 0, 255, 255, 0, 0, 255]
  expect(actual).toEqual({
    exact,
    decoded: exact,
    cornerAlpha: 0,
    small: [2, 1],
    pixels: red,
    gray: [21, 21, 21, 255, 255, 255, 255, 255],
    offscreen: red,
    rejected: true,
  })
})

test('the pixel guide renders and exports the selected palette and filter', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/raw-pixels/')
  const save = page.locator('#pixel-save')
  await expect(save).toHaveAttribute('href', /^blob:/u)
  const initial = await save.getAttribute('href')
  await page.selectOption('#pixel-palette', 'day')
  await page.selectOption('#pixel-kernel', 'bilinear')
  await expect(save).toHaveAttribute('href', /^blob:/u)
  expect(await save.getAttribute('href')).not.toBe(initial)
  const result = await page.evaluate(async () => {
    const canvas = document.querySelector('#pixel-preview')
    const link = document.querySelector('#pixel-save')
    if (!(canvas instanceof HTMLCanvasElement) || !(link instanceof HTMLAnchorElement))
      throw new Error('Missing pixel demo')
    const file = await (await fetch(link.href)).blob()
    const decoded = new Image()
    decoded.src = link.href
    await decoded.decode()
    const copy = document.createElement('canvas')
    copy.width = decoded.naturalWidth
    copy.height = decoded.naturalHeight
    const context = copy.getContext('2d')
    const preview = canvas.getContext('2d')
    if (!context || !preview) throw new Error('Missing 2D context')
    context.drawImage(decoded, 0, 0)
    const saved = context.getImageData(0, 0, copy.width, copy.height).data
    const shown = preview.getImageData(0, 0, canvas.width, canvas.height).data
    return {
      type: file.type,
      width: copy.width,
      height: copy.height,
      matches: saved.every((value, i) => value === shown[i]),
      fits: document.documentElement.scrollWidth === document.documentElement.clientWidth,
    }
  })
  expect(result).toEqual({ type: 'image/png', width: 576, height: 288, matches: true, fits: true })
})

test('round avatar exports transparent corners and can switch back to a landscape', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await page.goto('/raw-pixels/#try')
  await page.selectOption('#pixel-shape', 'circle')
  const status = page.locator('#pixel-status')
  await expect(status).toContainText('288 × 288 PNG')
  const result = await page.evaluate(async () => {
    const save = document.querySelector('#pixel-save')
    if (!(save instanceof HTMLAnchorElement)) throw new Error('Missing avatar export')
    const image = new Image()
    image.src = save.href
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Missing 2D context')
    context.drawImage(image, 0, 0)
    return {
      width: canvas.width,
      height: canvas.height,
      corner: context.getImageData(0, 0, 1, 1).data[3],
      center: context.getImageData(144, 144, 1, 1).data[3],
      fits: document.documentElement.scrollWidth === document.documentElement.clientWidth,
    }
  })
  expect(result).toEqual({ width: 288, height: 288, corner: 0, center: 255, fits: true })
  await page.selectOption('#pixel-shape', 'landscape')
  await expect(status).toContainText('576 × 288 PNG')
})
