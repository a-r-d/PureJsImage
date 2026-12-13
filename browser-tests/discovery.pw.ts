import { expect, test } from '@playwright/test'
import { blogPosts } from '../docs-astro/src/data/blog.ts'

const integrationGuides = [
  ['Astro', '/guides/astro-image-service/'],
  ['Deno Supabase', '/guides/deno-supabase/'],
  ['Node-RED', '/guides/node-red/'],
  ['perceptual hash', '/guides/find-duplicate-images/'],
  ['Jimp WebP', '/guides/jimp-webp/'],
  ['webpack', '/guides/webpack-jpeg-budget/'],
  ['Nifra', '/guides/nifra/'],
  ['Worker 0.17', '/guides/upgrade-from-0-17/'],
] as const

test('searches the full task list and opens a migration guide on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/homepage.html')
  const finder = page.locator('#features')
  const search = finder.getByRole('searchbox', { name: 'Search tasks' })
  const results = finder.locator('#tasks').getByRole('link')
  await expect(results).toHaveCount(6)
  await finder.getByRole('button', { name: 'Science' }).click()
  await expect(results).toContainText([
    'Explore a microscopy dataset',
    'Read TIFF strips and tiles',
  ])
  await search.fill('  white  PNG  ')
  await expect(results).toHaveCount(1)
  await expect(results).toHaveAttribute('href', '/blog/transparent-png-to-jpeg/')
  await search.fill('JP2')
  await expect(results).toHaveAttribute('href', '/codecs/')
  await search.fill('Vercel')
  await expect(results).toHaveAttribute('href', '/guides/image-endpoints/')
  await search.fill('React')
  await expect(results).toHaveAttribute('href', '/guides/react-image-upload/')
  await search.fill('EXIF fixtures')
  await expect(results).toHaveAttribute('href', '/exif-orientation-test/')
  for (const query of ['500 KB', '500kb', 'compress jpg 500kb']) {
    await search.fill(query)
    await expect(results).toHaveAttribute('href', '/compress-image-before-upload/')
  }
  for (const query of ['100 KB', '100KB', 'Node-RED 100kb']) {
    await search.fill(query)
    await expect(results).toHaveAttribute('href', '/guides/node-red/')
  }
  for (const [query, path] of integrationGuides) {
    await search.fill(query)
    await expect(results).toHaveAttribute('href', path)
  }
  await search.fill('unknown type')
  await expect(results).toHaveCount(0)
  await finder.getByRole('button', { name: 'show all tasks' }).click()
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await finder.getByRole('button', { name: 'Migration' }).click()
  await expect(results).toContainText([
    'Switch from Jimp',
    'Switch from Sharp',
    'Read and write WebP in Jimp',
    'Upgrade a Worker',
  ])
  await results.filter({ hasText: 'Sharp' }).click()
  await expect(page).toHaveURL(/\/guides\/migrate-from-sharp\/$/u)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Sharp')
})

test('keeps task and article links usable without scripting', async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false })
  try {
    await page.goto('/homepage.html')
    await expect(page.getByRole('searchbox')).toHaveCount(0)
    const tasks = page.locator('#tasks')
    await expect(tasks.getByRole('link', { name: 'Switch from Jimp' })).toBeVisible()
    await expect(tasks.getByRole('link', { name: 'Browse OME-Zarr volumes' })).toBeVisible()
    await page.goto('/guides/#frameworks')
    for (const [, path] of integrationGuides) {
      await expect(page.locator(`#frameworks a[href="${path}"]`)).toBeVisible()
    }
    await page.goto('/blog/')
    for (const { href, title } of blogPosts) {
      await expect(page.getByRole('link', { name: title })).toHaveAttribute('href', href)
    }
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto('/blog/javascript-image-processing-benchmarks-2026/')
    const chart = page.getByRole('group', { name: 'Compare medians from five runs' })
    await expect(chart.getByRole('group', { name: 'First resize' })).toBeVisible()
    await chart.getByRole('radio', { name: 'Warm peak RSS' }).check()
    await expect(chart.getByRole('group', { name: 'First resize' })).toHaveCount(0)
    const memory = chart.getByRole('group', { name: 'Warm peak RSS' })
    await expect(memory.getByText(/MiB/)).toHaveCount(10)
    expect(await chart.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  } finally {
    await page.close()
  }
})

test('records example copies on migration and integration guides using the path alone', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })
    Object.defineProperty(window, 'gtag', {
      value: (...args: unknown[]) => {
        document.documentElement.dataset.action = JSON.stringify(args)
      },
    })
  })
  for (const path of ['/guides/migrate-from-jimp/', ...integrationGuides.map(([, path]) => path)]) {
    await page.goto(`${path}?private=test#main`)
    await page.locator('article [data-copy]').first().click()
    await expect(page.locator('html')).toHaveAttribute(
      'data-action',
      JSON.stringify(['event', 'example_copy', { page_path: path }]),
    )
  }
})

test('new guides and posts keep code and tables inside small screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  for (const path of [
    '/blog/',
    ...blogPosts.map(({ href }) => href),
    '/guides/migrate-from-sharp/',
    '/guides/migrate-from-jimp/',
    '/guides/text-watermark/',
    '/guides/image-endpoints/',
    '/guides/react-image-upload/',
    ...integrationGuides.map(([, path]) => path),
    '/exif-orientation-test/',
  ]) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const overflow = await page.evaluate(() => {
      const root = document.documentElement
      return root.scrollWidth - root.clientWidth
    })
    expect(overflow, path).toBeLessThanOrEqual(1)
  }
})

test('compares all eight browser JPEG orientations independently of the stored preview', async ({
  page,
}) => {
  await page.goto('/exif-orientation-test/')
  await expect(page.locator('#samples a[download]')).toHaveCount(8)
  const toggle = page.getByRole('checkbox', { name: /stored pixels/ })
  if (await page.evaluate(() => CSS.supports('image-orientation', 'none'))) {
    await toggle.check()
    await expect(page.locator('#samples img').first()).toHaveCSS('image-orientation', 'none')
    await toggle.uncheck()
    await expect(page.locator('#samples img').first()).toHaveCSS('image-orientation', 'from-image')
    await toggle.check()
  }
  await page.getByRole('button', { name: 'Check this browser' }).click()
  await expect(page.getByRole('status')).toContainText('All 8 JPEGs passed')
})

test('counts starter and fixture clicks separately without recording query strings', async ({
  page,
}) => {
  await page.addInitScript(() => {
    document.addEventListener('click', (event) => event.preventDefault())
    Object.defineProperty(window, 'gtag', {
      value: (...args: unknown[]) => {
        document.documentElement.dataset.action = JSON.stringify(args)
      },
    })
  })
  for (const [path, selector, action] of [
    ['/guides/react-image-upload/', 'a[href*="stackblitz.com"]', 'starter_click'],
    ['/guides/migrate-from-sharp/', 'a[href*="stackblitz.com"]', 'starter_click'],
    ['/exif-orientation-test/', 'a[href$=".zip"]', 'fixture_click'],
  ] as const) {
    await page.goto(`${path}?private=yes#private`)
    await page.locator(selector).first().click()
    await expect(page.locator('html')).toHaveAttribute(
      'data-action',
      JSON.stringify(['event', action, { page_path: path }]),
    )
  }
})
