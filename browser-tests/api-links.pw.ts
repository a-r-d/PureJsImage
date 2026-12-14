import { expect, type Page, test } from '@playwright/test'

const examples = {
  resize: '/resize-image-nodejs/#buffer',
  'auto-orient': '/blog/sideways-phone-photos/#resize',
  'encode-to-size': '/compress-image-before-upload/#node',
  metadata: '/guides/migrate-from-sharp/#preview',
  composite: '/guides/text-watermark/#run',
  'to-raw': '/raw-pixels/#png-to-rgba',
}

async function expectDestination(page: Page, id: string) {
  const heading = page.locator(`#${id}`)
  await expect(heading).toHaveCount(1)
  await expect(heading.locator(`a[href="#${id}"]`)).toBeInViewport()
  const headerBottom = await page
    .locator('.site-header')
    .evaluate((el) => el.getBoundingClientRect().bottom)
  await expect
    .poll(() => heading.evaluate((el) => el.getBoundingClientRect().top))
    .toBeGreaterThanOrEqual(headerBottom)
}

test('API links reach examples below the phone header without JavaScript', async ({ browser }) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 375, height: 800 },
    reducedMotion: 'reduce',
  })
  try {
    for (const [id, path] of Object.entries(examples)) {
      await page.goto(`/api/#${id}`)
      await expectDestination(page, id)
      await expect(page.locator(`#${id} ~ p a[href="${path}"]`)).toBeVisible()
    }
    await expect(page.getByRole('searchbox')).toHaveCount(0)
    await expect(page.locator('#image .api-item h3:not([id])')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  } finally {
    await page.close()
  }
})

test('API links clear a filter only when it hides the destination', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const id of Object.keys(examples)) {
    await page.goto(`/api/#${id}`)
    await expectDestination(page, id)
  }
  await page.goto('/api/#resize')
  const search = page.getByRole('searchbox', { name: 'Filter API reference' })
  await search.fill('no-such-method')
  await expect(page.locator('#resize')).toBeHidden()
  await expect(page.getByText('No API entries match that filter.')).toBeVisible()
  await page
    .getByRole('region', { name: 'Quick Answer' })
    .getByRole('link', { name: 'resize()' })
    .click()
  await expect(search).toHaveValue('')
  await expectDestination(page, 'resize')

  await search.fill('autoOrient()')
  await page.getByRole('heading', { name: 'autoOrient()', exact: true }).getByRole('link').click()
  await expect(page).toHaveURL(/\/api\/#auto-orient$/u)
  await expect(search).toHaveValue('autoOrient()')
  await expect(page.locator('#resize')).toBeHidden()
  await page.goBack()
  await expect(search).toHaveValue('')
  await expectDestination(page, 'resize')
})

test('editing methods link to runnable examples and distinguish source-only options', async ({
  page,
}) => {
  await page.goto('/api/#editing')
  await page.getByRole('searchbox', { name: 'Filter API reference' }).fill('nodeSink')
  await expect(page.locator('#node-sink')).toBeVisible()
  await page.locator('#node-sink + a').click()
  await expect(page.locator('h1')).toHaveText('nodeSink()')
  await expect(page.locator('#example')).toContainText('npm run build')
  await page.goto('/guides/migrate-from-sharp/')
  await page.locator('#keep-sharp a[href="/docs/api/to-buffer/#unreleased"]').click()
  await expect(page.locator('#unreleased')).toContainText('resolveWithObject')
  await expect(page.locator('#example')).toContainText('npm install purejsimage@')
  await page.goto('/guides/migrate-from-jimp/')
  await page.locator('#gaps a[href="/docs/api/text/#unreleased"]').click()
  await expect(page.locator('#unreleased')).toContainText('loadBitmapFont')
})
