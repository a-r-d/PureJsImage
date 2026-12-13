import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

async function copy(page: Page, button: string) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copied = text
        },
      },
    })
  })
  await page.locator(button).click()
  await expect(page.locator('html')).toHaveAttribute('data-copied', /.+/)
  const text = await page.locator('html').getAttribute('data-copied')
  if (!text) throw new Error('Expected clipboard text')
  return text
}

test('the copied browser program reproduces the configured sample preview', async ({ page }) => {
  await page.goto('/playground/')
  const result = page.locator('#pg-result')
  await expect(result).toContainText('240 × 240', { timeout: 20_000 })
  await page.locator('#pg-width').fill('160')
  await page.locator('#pg-fit').selectOption('inside')
  await page.locator('#pg-quality').press('ArrowLeft')
  await expect(result).toContainText('160 × 107')
  const code = await copy(page, '#pg-copy')
  expect(code).toEqual((await page.locator('#pg-code').textContent())?.trim())
  expect(code).toMatch(/quality["']?\s*:\s*81/u)
  const bytes = await page.locator('#pg-preview').evaluate(async (img: HTMLImageElement) => {
    const blob = await (await fetch(img.src)).blob()
    return { size: blob.size, type: blob.type }
  })
  expect(bytes.type).toBe('image/jpeg')
  expect(bytes.size).toBeGreaterThan(0)
  await expect(result).toContainText(bytes.size.toLocaleString('en-US'))

  // Run the copied module independently, with the public sample served from the checkout.
  const bundle = await build({
    stdin: { contents: code, resolveDir: process.cwd() },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing playground program')
  await page.route('/copied.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
  )
  await page.route('/copied.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('https://purejsimage.com/fixtures/exif/orientation-1.jpg', (route) =>
    route.fulfill({
      path: 'docs-astro/public/fixtures/exif/orientation-1.jpg',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  )
  await page.goto('/copied.html')
  await page.evaluate(async (url) => {
    await import(url)
  }, '/copied.js')
  await expect(page.locator('img')).toHaveJSProperty('naturalWidth', 160)
  await expect(page.locator('img')).toHaveJSProperty('naturalHeight', 107)
})

test('a local crop downloads the selected pixels and shares only the settings on mobile', async ({
  page,
}) => {
  await page.goto('/playground/?private=unrelated')
  await expect(page.locator('#pg-result')).toContainText('240 × 240', { timeout: 20_000 })
  await page.setViewportSize({ width: 320, height: 720 })
  const origin = new URL(page.url()).origin
  const unexpected: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (!/^https?:$/u.test(url.protocol)) return
    // The PNG codec lazy-loads modules. Chromium may refresh the icon on fragment changes.
    if (
      request.method() !== 'GET' ||
      url.origin !== origin ||
      url.search ||
      !(url.pathname === '/favicon.svg' || /\.[jt]s$/u.test(url.pathname))
    )
      unexpected.push(request.url())
  })
  const buffer = await sharp({ create: { width: 192, height: 64, channels: 3, background: 'red' } })
    .composite([
      {
        input: { create: { width: 64, height: 64, channels: 3, background: 'blue' } },
        left: 128,
        top: 0,
      },
    ])
    .png()
    .toBuffer()
  // A misleading filename and MIME type must not determine the original preview's type.
  await page
    .locator('#pg-file')
    .setInputFiles({ name: 'secret.jpg', mimeType: 'image/jpeg', buffer })
  await expect(page.locator('#pg-original')).toContainText('192 × 64')
  await expect(page.locator('#pg-type')).toHaveText('PNG')
  const sourceType = await page.locator('#pg-source').evaluate(async (img: HTMLImageElement) => {
    const source = await fetch(img.src)
    return (await source.blob()).type
  })
  expect(sourceType).toBe('image/png')
  await expect(page.getByText('Scroll code horizontally', { exact: true })).toBeVisible()
  // The skip link is a fragment too. Following it must keep the local image.
  await page.locator('a.skip-link').press('Enter')
  await expect(page).toHaveURL(/#main$/u)
  const options = { width: 64, height: 64, fit: 'cover', format: 'png', quality: 78, x: 50, y: 50 }
  await page.locator('#pg-json').fill(JSON.stringify(options))
  await page.locator('#pg-run').click()
  await expect(page.locator('#pg-result')).toContainText('64 × 64')
  await expect(page.locator('#pg-format')).toHaveValue('png')
  await expect(page.locator('#pg-width')).toHaveValue('64')
  const download = page.locator('#pg-download')
  const centered = await download.getAttribute('href')
  await page.locator('#pg-x').press('End')
  await expect(download).toHaveAttribute('href', /^blob:/u)
  expect(await download.getAttribute('href')).not.toBe(centered)
  const saving = page.waitForEvent('download')
  await download.click()
  const file = await saving
  expect(file.suggestedFilename()).toMatch(/\.png$/u)
  const image = sharp(await file.path())
  expect(await image.metadata()).toMatchObject({ format: 'png', width: 64, height: 64 })
  const center = await image
    .extract({ left: 32, top: 32, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer()
  expect([...center]).toEqual([0, 0, 255])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const url = new URL(await copy(page, '#pg-share'))
  expect(unexpected).toEqual([])
  expect(url.origin).toBe(origin)
  expect(url.search).toBe('')
  expect(url.pathname).toBe('/playground/')
  expect(Object.fromEntries(new URLSearchParams(url.hash.slice(1)))).toEqual({
    width: '64',
    height: '64',
    fit: 'cover',
    format: 'png',
    quality: '78',
    x: '100',
    y: '50',
  })
  await page.goto(url.href)
  await expect(page.locator('#pg-result')).toContainText('64 × 64')
  await expect(page.locator('#pg-x')).toHaveValue('100')
  await expect(page.locator('#pg-code')).toContainText('orientation-1.jpg')
})

test('invalid edits and files cannot leave a stale download', async ({ page }) => {
  const download = page.locator('#pg-download')
  await page.goto('/playground/#width=320&width=16')
  await expect(page.locator('#pg-error')).toContainText(/link/iu)
  await expect(download).not.toHaveAttribute('href', /.+/)
  await page.locator('#pg-reset').click()
  await expect(download).toHaveAttribute('href', /^blob:/u, { timeout: 20_000 })
  const editor = page.locator('#pg-json')
  for (const input of ['{', '{"width":2049}']) {
    await editor.fill(input)
    await page.locator('#pg-run').click()
    await expect(page.locator('#pg-error')).toBeVisible()
    await expect(download).not.toHaveAttribute('href', /.+/)
  }
  await page.locator('#pg-reset').click()
  await expect(download).toHaveAttribute('href', /^blob:/u)
  await page.locator('#pg-file').setInputFiles({
    name: 'damaged.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('broken'),
  })
  await expect(page.locator('#pg-error')).toBeVisible()
  await expect(download).not.toHaveAttribute('href', /.+/)
  await expect(page.locator('#pg-source')).not.toHaveAttribute('src', /.+/)
})
