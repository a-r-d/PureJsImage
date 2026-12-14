import { expect, test } from '@playwright/test'
import { problemIndex, problems } from '../docs-astro/src/data/troubleshooting/index.ts'

test('follow the Vercel guide to the Linux shell checks on a phone', async ({ page, request }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto('/guides/')
  await page.locator('main a[href="/guides/sharp-vercel/"]').first().click()
  await expect(page.locator('#vercel-probe')).toContainText("runtime = 'nodejs'")
  await page.locator('#jpeg summary').click()
  await expect(page.locator('#vercel-handler')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.locator('#symptoms a[href="/troubleshooting/sharp-linux-x64/"]').click()
  await expect(page.locator('#example pre')).toContainText('npm ls sharp')
  const markdown = await (await request.get('/troubleshooting/sharp-linux-x64.md')).text()
  expect(markdown).toContain('```bash\nnode -p')
  const search = await (await request.get('/search.json')).text()
  expect(search).toContain('/guides/sharp-vercel/')
  expect(search).toContain('/guides/serverless-image-libraries/')
})

test('find a fix by symptom or error and copy the reproduction on a phone', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          document.documentElement.dataset.copied = value
        },
      },
    })
  })
  await page.goto('/troubleshooting/')
  const search = page.getByRole('searchbox', { name: 'Find a problem' })
  const visible = page.locator('[data-terms]:visible')
  await expect(visible).toHaveCount(problems.length)
  await page.getByRole('button', { name: 'LIMIT_EXCEEDED' }).click()
  await expect(visible.locator('a[href="/troubleshooting/max-pixels/"]')).toBeVisible()
  await search.fill('unknown-code-9999')
  await expect(visible).toHaveCount(0)
  await expect(page.locator('#no-match')).toBeVisible()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(visible).toHaveCount(problems.length)
  await search.fill('HTTP 413')
  await visible.locator('a[href="/troubleshooting/http-413/"]').click()
  await expect(page.locator('h1')).toContainText('413')
  await expect(page.locator('#answer')).toBeVisible()
  await page.locator('[data-copy="reproduction"]').click()
  const code = problems.find((item) => item.id === 'http-413')?.code
  if (!code) throw new Error('Missing HTTP 413 example')
  await expect(page.locator('html')).toHaveAttribute('data-copied', code.trim())
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await expect(page.locator('link[rel="alternate"][type="text/markdown"]')).toHaveAttribute(
    'href',
    /\/troubleshooting\/http-413\.md$/u,
  )
  const searchData = await (await request.get('/search.json')).text()
  const index = await (await request.get('/troubleshooting/index.json')).json()
  expect(index).toEqual(expect.objectContaining({ problems: problemIndex }))
  for (const item of problemIndex) {
    expect(searchData).toContain(item.markdown)
    const markdown = await (await request.get(item.markdown)).text()
    expect(markdown).toContain(item.answer)
  }
})

test('shows all remedies and navigation without scripts', async ({ browser }) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 800 },
  })
  try {
    await page.goto('/docs/errors/')
    await page.locator('main a[href="/troubleshooting/"]').click()
    await expect(page.locator('[data-terms]:visible')).toHaveCount(problems.length)
    await expect(page.locator('.lookup')).toBeHidden()
    await page.locator('[data-topic] a[href="/troubleshooting/mirrored-canvas-crop/"]').click()
    await expect(page.locator('#example pre')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await page.locator('label[for="doc-toggle"]').click()
    await page.locator('#doc-tree summary').filter({ hasText: 'Node.js and deployment' }).click()
    await page.locator('#doc-tree a[href="/troubleshooting/jimp-webp/"]').click()
    await expect(page.locator('h1')).toContainText('WebP')
  } finally {
    await page.close()
  }
})
