import { expect, test } from '@playwright/test'
import { docsVersion, methodById, pages, versionPath } from '../docs-astro/src/data/docs/catalog.ts'
import { reference } from '../docs-astro/src/data/docs/markdown.ts'

test('a reader can follow a tutorial into the API without JavaScript on a phone', async ({
  browser,
}) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 750 },
    reducedMotion: 'reduce',
  })
  try {
    await page.goto('/docs/')
    await expect(page.locator('h1')).toHaveText('PureJsImage documentation')
    await expect(page.locator('.crop-preview img')).toHaveCount(2)
    await page.getByRole('link', { name: 'Compare five resize modes' }).click()
    await page.locator('#related a[href="/docs/api/resize/"]').click()
    await expect(page.locator('h1')).toHaveText('resize()')
    await expect(page.locator('.doc-markdown')).toHaveAttribute('href', '/docs/api/resize.md')
    await expect(page.locator('#doc-tree')).toBeHidden()
    await page.locator('label[for="doc-toggle"]').click()
    await expect(page.locator('#doc-tree [aria-current="page"]')).toHaveText('resize()')
    await page.locator('#doc-tree').getByRole('link', { name: 'crop()', exact: true }).click()
    await expect(page.locator('h1')).toHaveText('crop()')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await page.goto('/api/#resize')
    await page.locator('#resize + a').click()
    await expect(page).toHaveURL(/\/docs\/api\/resize\/$/u)
  } finally {
    await page.close()
  }
})

test('copying the example and the complete page gives reusable text', async ({ page, request }) => {
  await page.setViewportSize({ width: 1320, height: 850 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copied = text
        },
      },
    })
  })
  await page.goto('/docs/api/resize/')
  await page.locator('[data-copy="example-source"]').click()
  await expect(page.locator('html')).toHaveAttribute(
    'data-copied',
    methodById('resize').example.trim(),
  )
  const markdown = await (await request.get('/docs/api/resize.md')).text()
  expect(markdown).toContain('## Common mistake')
  await page.getByRole('button', { name: 'Copy page as Markdown' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-copied', markdown)
  await page
    .getByRole('navigation', { name: 'On this page' })
    .getByRole('link', { name: 'Parameters' })
    .click()
  await expect(page.locator('#parameters h2')).toBeInViewport()
})

test('search links to the same Markdown as the docs and links to the right package version', async ({
  page,
  request,
}) => {
  const index = await request.get('/docs/index.json')
  expect(await index.json()).toEqual(reference())
  const published = await request.get(`${versionPath}index.json`)
  expect(await published.json()).toEqual(reference(true))
  const text = await (await request.get(`${versionPath}api.md`)).text()
  expect(text).toContain('# resize()')
  expect(text).toContain('perceptualHash')
  expect(text).toContain('frameRange')
  expect(text).toContain('# keepXmp()')
  expect(text).toContain('keyFrameInterval')
  const archived = await request.get('/docs/v/0.24.0/api.md')
  const archivedText = await archived.text()
  expect(archivedText).toContain('PureJsImage 0.24.0')
  expect(archivedText).not.toContain('# keepXmp()')
  const archivedIndex = await request.get('/docs/v/0.24.0/index.json')
  expect(await archivedIndex.json()).toMatchObject({ version: '0.24.0' })
  const lastRelease = await request.get('/docs/v/0.23.0/api.md')
  const lastText = await lastRelease.text()
  expect(lastText).toContain('PureJsImage 0.23.0')
  expect(lastText).not.toContain('frameRange')
  const lastIndex = await request.get('/docs/v/0.23.0/index.json')
  expect(await lastIndex.json()).toMatchObject({ version: '0.23.0' })
  const archive = await request.get('/docs/v/0.22.0/api.md')
  expect(await archive.text()).toContain('PureJsImage 0.22.0')
  const archiveIndex = await request.get('/docs/v/0.22.0/index.json')
  expect(await archiveIndex.json()).toMatchObject({ version: '0.22.0' })
  const previous = await request.get('/docs/v/0.21.0/api.md')
  expect(previous.ok()).toBe(true)
  const oldText = await previous.text()
  expect(oldText).toContain('# resize()')
  expect(oldText).not.toContain('perceptualHash')
  const previousIndex = await request.get('/docs/v/0.21.0/index.json')
  expect(await previousIndex.json()).toMatchObject({ version: '0.21.0' })
  const search = await (await request.get('/search.json')).text()
  for (const { markdown } of pages) expect(search).toContain(`"markdown":"${markdown}"`)
  await page.goto('/docs/')
  await page.getByRole('button', { name: 'Search documentation' }).click()
  const input = page.getByRole('dialog').getByRole('searchbox')
  await input.fill('perceptualHash')
  await input.press('Enter')
  await expect(page.locator('.doc-alert')).toHaveCount(0)
  await expect(page.locator('main')).toContainText(`purejsimage@${docsVersion}`)
  await expect(page.locator('link[rel="alternate"][type="text/markdown"]')).toHaveAttribute(
    'href',
    /\/docs\/api\/perceptual-hash\.md$/u,
  )
})
