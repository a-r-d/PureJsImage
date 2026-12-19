import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { measurementGuides } from '../../docs-astro/src/data/measurement-guides.ts'

const queries = {
  WDF: 'raman',
  'Raman ratio': 'raman',
  BCF: 'eds',
  EDS: 'eds',
  NDVI: 'measurements',
  'HDF5 cache': 'hdf5',
  'verify bundle': 'reproducibility',
  'OME-Zarr writer': 'ome-zarr-writing',
}

test('find each development guide by keyboard and visit the first match', async ({ page }) => {
  await page.goto('/')
  const input = page.getByRole('searchbox', { name: 'Search documentation' })
  for (const [q, slug] of Object.entries(queries)) {
    await page.keyboard.press('Control+k')
    await input.fill(q)
    await expect(page.locator('#docs-search nav a').first()).toHaveAttribute(
      'href',
      `/scientific/${slug}/`,
    )
    await page.keyboard.press('Escape')
  }
  await page.keyboard.press('Control+k')
  await input.fill('Raman ratio')
  await input.press('Enter')
  await expect(page).toHaveURL(/\/scientific\/raman\/$/u)
  await expect(page.locator('#sp-run')).toBeEnabled()
})

test('reach the examples from existing scientific pages on a tablet', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const paths: Record<string, string> = {
    '/': 'raman',
    '/scientific/': 'eds',
    '/scientific/platform/': 'reproducibility',
    '/scientific-formats/': 'hdf5',
    '/ome-zarr/': 'ome-zarr-writing',
    '/geo/': 'measurements/#ndvi',
    '/guides/': 'ome-zarr-writing',
    '/docs/science/': 'raman',
    '/api/': 'spectral-windows',
    '/scientific/envi/': 'spectral-windows',
  }
  for (const [href, slug] of Object.entries(paths)) {
    const response = await page.goto(href)
    expect(response?.status(), href).toBe(200)
    const target = slug.includes('#') ? slug : `${slug}/`
    await expect(page.locator(`main a[href="/scientific/${target}"]`).first(), href).toBeAttached()
    if (href === '/geo/')
      expect(
        await page.locator('#satellite .geo-code-footer p').evaluate((p) => p.clientWidth),
      ).toBeGreaterThan(250)
  }
})

test('keep guides, sample links and the public npm reference distinct', async ({
  page,
  request,
}) => {
  const map = await (await request.get('/sitemap-0.xml')).text()
  const llms = await (await request.get('/llms.txt')).text()
  const current: unknown = await (await request.get('/docs/index.json')).json()
  expect(current).toMatchObject({ measurementGuides })
  const versioned = await (await request.get('/docs/v/0.27.0/index.json')).text()
  expect(versioned).not.toContain('measurementGuides')
  for (const guide of measurementGuides) {
    expect(map).toContain(`https://purejsimage.com${guide.href}`)
    expect(llms).toContain(guide.markdown)
    const md = await request.get(guide.markdown)
    expect(md.status(), guide.href).toBe(200)
    expect(await md.text()).toMatch(/^# .+\n/u)
    await page.goto(guide.href)
    await expect(page.locator('h1')).toHaveCount(1)
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute(
      'href',
      `https://purejsimage.com${guide.href}`,
    )
    await expect(page.locator('meta[name=description]')).toHaveAttribute('content', /.{25,}/u)
    await expect(page.locator('main')).toContainText(/unreleased|development build/iu)
    await expect(page.locator('link[rel=alternate][type="text/markdown"]')).toHaveAttribute(
      'href',
      guide.markdown,
    )
    const problems = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLAnchorElement>('main a[href^="#"]')]
        .filter((a) => !document.getElementById(decodeURIComponent(a.hash.slice(1))))
        .map((a) => a.hash),
    )
    expect(problems, guide.href).toEqual([])
  }
})

test('serve every sample with the published length and digest', async ({ request }) => {
  const manifest: unknown = await (await request.get('/measurements/v1/manifest.json')).json()
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('files' in manifest) ||
    !Array.isArray(manifest.files)
  )
    throw new Error('Missing public files')
  expect(manifest.files.length).toBeGreaterThan(16)
  for (const raw of manifest.files) {
    const row: unknown = raw
    if (
      !row ||
      typeof row !== 'object' ||
      !('name' in row) ||
      typeof row.name !== 'string' ||
      !/^[\w.-]+$/u.test(row.name)
    )
      throw new Error('Invalid sample name')
    const response = await request.get(`/measurements/v1/${row.name}`)
    expect(response.status(), row.name).toBe(200)
    const bytes = await response.body()
    expect(row).toMatchObject({
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
  }
})
