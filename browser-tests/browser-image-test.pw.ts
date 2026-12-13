import { expect, test } from '@playwright/test'

const path = '/tools/browser-image-test/'

test('shows native image loads and exports, with a local copy of the results', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(path)
  const rows = page.locator('#image-results tbody tr')
  const copy = page.getByRole('button', { name: 'Copy results' })
  await expect(copy).toBeEnabled()
  await expect(rows).toHaveCount(8)
  for (const format of ['jpeg', 'png', 'webp', 'avif']) {
    const row = page.locator(`tr[data-mime="image/${format}"]`)
    await expect(row.locator('[data-decode]')).toHaveText('Decoded')
    await expect(row.locator('img')).toBeVisible()
    const output = await row.locator('a').evaluate(async (link) => {
      if (!(link instanceof HTMLAnchorElement)) throw new Error('Missing download')
      const file = await (await fetch(link.href)).blob()
      return { type: file.type, size: file.size, name: link.download }
    })
    expect(output.size).toBeGreaterThan(0)
    const fallback = output.type === 'image/png' && format !== 'png'
    expect(output.type).toBe(fallback ? 'image/png' : `image/${format}`)
    expect(output.name).toBe(`canvas-${format}.${output.type.slice(6)}`)
    await expect(row.locator('[data-export]')).toHaveText(fallback ? 'PNG fallback' : 'Encoded')
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text
        },
      },
    })
  })
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith('http')) requests.push(request.url())
  })
  await page.getByRole('button', { name: 'Run again' }).click()
  await copy.click()
  await expect(page.locator('#copy-status')).toHaveText('Results copied.')
  const text = await page.locator('body').getAttribute('data-copied')
  expect(text).toContain('image/png\tDecoded\tEncoded\timage/png')
  expect(text).toContain('image/avif\tDecoded')
  expect(requests).toEqual([])
})

test('detects mislabeled PNG bytes and isolates a failed export or clipboard', async ({ page }) => {
  await page.addInitScript(() => {
    const native = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, type) {
      if (type === 'image/gif') return callback(null)
      if (type === 'image/webp') {
        return native.call(this, (png) => callback(png && new Blob([png], { type })), 'image/png')
      }
      return native.call(this, callback, type)
    }
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
  })
  await page.goto(path)
  await page.getByRole('button', { name: 'Copy results' }).click()
  const results = page.getByRole('textbox', { name: 'Test results to copy' })
  await expect(results).toBeVisible()
  await expect(results).toHaveValue(/image\/webp\tDecoded\tPNG fallback/)
  await expect(results).toHaveValue(/image\/gif\tDecoded\tNo file/)
  await expect(results).toHaveValue(/image\/png\tDecoded\tEncoded/)
  await expect(page.locator('tr[data-mime="image/gif"] a')).toBeHidden()
  await page.getByRole('button', { name: 'Run again' }).click()
  await expect(results).toBeHidden()
})
