import { expect, test } from '@playwright/test'
import sharp from 'sharp'

test('format comparison re-encodes, zooms and shows RGB differences', async ({ page }) => {
  await page.goto('/tools/compare-image-formats/')
  const status = page.locator('#compare-status')
  await expect(status).toContainText('Smallest file', { timeout: 30_000 })
  const png = page.locator('#comparison-png .size')
  const jpeg = page.locator('#comparison-jpeg .size')
  const lossless = await png.innerText()
  const initial = await jpeg.innerText()
  await page.getByRole('slider').press('Home')
  await expect(status).toContainText('Smallest file', { timeout: 30_000 })
  expect(await png.innerText()).toBe(lossless)
  expect(await jpeg.innerText()).not.toBe(initial)
  await page.locator('#comparison-webp button').click()
  await expect(page.locator('#compare-zoom')).toHaveValue('4')
  const canvases = page.locator('#compare-results canvas')
  for (const canvas of await canvases.all())
    await expect(canvas).toHaveCSS('transform', 'matrix(4, 0, 0, 4, 0, 0)')
  const sample = () =>
    canvases.evaluateAll((nodes) =>
      nodes.map((node) => {
        if (!(node instanceof HTMLCanvasElement)) throw new Error('Missing preview')
        return node.getContext('2d')?.getImageData(470, 155, 1, 1).data[0] ?? 0
      }),
    )
  const original = await sample()
  await page.getByLabel('Highlight differences').check()
  const changed = await sample()
  expect(changed[0]).toBe(original[0])
  for (const index of [1, 2])
    expect(changed[index]).toBe(
      Math.min(255, 8 * Math.abs((original[index] ?? 0) - (original[0] ?? 0))),
    )
})

test('local images produce matching sizes and white backgrounds, with safe recovery', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 780 })
  await page.goto('/tools/compare-image-formats/')
  const status = page.locator('#compare-status')
  const input = page.locator('#local-image')
  const image = await sharp({
    create: { width: 1200, height: 900, channels: 4, background: '#00000000' },
  })
    .png()
    .toBuffer()
  const uploads: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' || request.url().includes('private-file'))
      uploads.push(request.url())
  })
  await input.setInputFiles({ name: 'private-file.png', mimeType: 'image/png', buffer: image })
  await expect(page.locator('#image-info')).toContainText('960 × 720 output', { timeout: 30_000 })
  expect(uploads).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  for (const format of ['png', 'jpeg', 'webp']) {
    const root = page.locator(`#comparison-${format}`)
    const bytes = await root.locator('a').evaluate(async (a) => {
      if (!(a instanceof HTMLAnchorElement)) throw new Error('Missing download')
      return Array.from(new Uint8Array(await (await fetch(a.href)).arrayBuffer()))
    })
    await expect(root.locator('.size')).toHaveAttribute('title', /bytes$/)
    expect(Number((await root.locator('.size').getAttribute('title'))?.replace(/\D/g, ''))).toBe(
      bytes.length,
    )
    const decoded = sharp(Buffer.from(bytes))
    expect(await decoded.metadata()).toMatchObject({ width: 960, height: 720, format })
    const { data } = await decoded.raw().toBuffer({ resolveWithObject: true })
    for (const channel of data.subarray(0, 3)) expect(channel).toBeGreaterThan(248)
  }
  await input.setInputFiles({
    name: 'bad.png',
    mimeType: 'image/png',
    buffer: Buffer.from('invalid'),
  })
  await expect(status).toContainText('Could not compare', { timeout: 15_000 })
  await expect(page.locator('#compare-results a[href]')).toHaveCount(0)
  await input.setInputFiles({
    name: 'large.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(8 * 1024 * 1024 + 1),
  })
  await expect(status).toContainText('8 MiB', { timeout: 15_000 })
  await page.getByRole('button', { name: 'Use example' }).click()
  await expect(status).toContainText('Smallest file', { timeout: 30_000 })
})
