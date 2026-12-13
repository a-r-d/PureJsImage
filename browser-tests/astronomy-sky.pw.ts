import { expect, test } from '@playwright/test'
import sharp from 'sharp'

test('progressively projects survey JPEGs, changes the center and recovers from a network error', async ({
  page,
}) => {
  // No third-party requests in CI. Each order gets a distinct solid color.
  const red = await sharp({
    create: { width: 512, height: 512, channels: 3, background: '#fc1010' },
  })
    .jpeg()
    .toBuffer()
  const blue = await sharp({
    create: { width: 512, height: 512, channels: 3, background: '#1020fc' },
  })
    .jpeg()
    .toBuffer()
  const properties =
    'hips_version=1.4\nhips_order=9\nhips_frame=equatorial\nhips_tile_width=512\nhips_tile_format=jpeg\ndataproduct_type=image'
  const orders = new Set<number>()
  let offline = false
  await page.route('https://alasky.cds.unistra.fr/DSS/DSSColor/**', async (route) => {
    const url = route.request().url()
    const headers = { 'Access-Control-Allow-Origin': '*' }
    if (offline) return route.fulfill({ status: 503, headers })
    if (url.endsWith('/properties')) return route.fulfill({ body: properties, headers })
    const match = /Norder(\d+)\/Dir\d+\/Npix\d+\.jpg$/u.exec(url)
    if (!match) return route.abort()
    const order = Number(match[1])
    orders.add(order)
    await route.fulfill({ contentType: 'image/jpeg', headers, body: order === 6 ? blue : red })
  })
  await page.goto('/astronomy/sky/')
  const canvas = page.locator('#survey-canvas')
  const status = page.locator('#survey-status')
  await expect(status).toContainText('Ready · HiPS order 6', { timeout: 60_000 })
  expect([...orders]).toEqual([4, 5, 6])
  expect(
    await canvas.evaluate(
      (node: HTMLCanvasElement) => node.getContext('2d')?.getImageData(100, 100, 1, 1).data[2],
    ),
  ).toBeGreaterThan(240)
  const center = page.locator('#survey-position')
  const initial = await center.textContent()
  await canvas.press('ArrowLeft')
  await expect(center).not.toHaveText(initial ?? '')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(page.locator('#survey-scale')).toHaveText('0.75° across')
  offline = true
  await page.getByRole('button', { name: /Whirlpool Galaxy/ }).click()
  await expect(status).toContainText('Survey unavailable', { timeout: 20_000 })
  offline = false
  await page.setViewportSize({ width: 360, height: 750 })
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(status).toContainText('Ready · HiPS order 8', { timeout: 45_000 })
  await expect(center).toContainText('202.46957')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})
