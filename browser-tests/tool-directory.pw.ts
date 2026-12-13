import { expect, test } from '@playwright/test'
import { tools } from '../docs-astro/src/data/tools.ts'

test('the tools menu, directory and search agree on every tool', async ({ page, request }) => {
  await page.goto('/guides/')
  await page.locator('.nav-summary', { hasText: 'Tools' }).click()
  await page.getByRole('link', { name: 'All image tools', exact: true }).click()
  await expect(page).toHaveURL(/\/tools\/$/)
  await page.setViewportSize({ width: 320, height: 800 })
  const links = page.getByRole('navigation', { name: 'Image tools', exact: true })
  await expect(links.getByRole('link')).toHaveCount(tools.length)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const search = await (await request.get('/search.json')).text()
  for (const { slug, title } of tools) {
    const href = `/tools/${slug}/`
    await expect(links.getByRole('link', { name: title })).toHaveAttribute('href', href)
    expect(search).toContain(`"href":"${href}"`)
    const response = await request.get(href)
    expect(response.ok(), href).toBe(true)
    const html = await response.text()
    expect(html).toContain(`https://purejsimage.com${href}`)
    expect(html).not.toContain('googletagmanager.com')
  }
})

test('a TIFF reader can find the runnable image-js example from the guide list', async ({
  page,
}) => {
  await page.goto('/guides/')
  await page.locator('#frameworks a[href="/guides/image-js/"]').click()
  await expect(page.locator('h1')).toContainText('image-js')
  await expect(page.locator('main a[download]')).toHaveCount(3)
})
