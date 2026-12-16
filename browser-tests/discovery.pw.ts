import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { blogPosts } from '../docs-astro/src/data/blog.ts'
import { integrations } from '../docs-astro/src/data/integrations.ts'

test('the homepage loads the YouTube story only on request', async ({ page }) => {
  const playlist = 'https://www.youtube.com/playlist?list=PLBcQMC3bJffc'
  const requests: string[] = []
  await page.route(/https:\/\/(?:www\.youtube(?:-nocookie)?\.com|i\.ytimg\.com)\//, (route) => {
    requests.push(route.request().url())
    return route.fulfill({ contentType: 'text/html', body: '' })
  })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/homepage.html')
  const story = page.locator('#story')
  await story.scrollIntoViewIfNeeded()
  for (const area of [story, page.locator('footer')]) {
    await expect(area.getByRole('link', { name: 'YouTube explainers' })).toHaveAttribute(
      'href',
      playlist,
    )
  }
  const poster = story.getByRole('link', { name: /Play the PureJsImage story/ })
  await expect(poster).toHaveAttribute('href', 'https://www.youtube.com/watch?v=zQfWFeMSOOI')
  expect(requests).toEqual([])
  await poster.press('Enter')
  await expect(story.locator('iframe')).toBeVisible()
  await expect
    .poll(() => requests)
    .toEqual(['https://www.youtube-nocookie.com/embed/zQfWFeMSOOI?autoplay=1&playsinline=1'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('integration guides share the package README and link to published core examples', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/homepage.html')
  await page.locator('main a[href="/integrations/"]').click()
  const index = page.getByRole('navigation', { name: 'Image processing integrations' })
  await expect(index.getByRole('article')).toHaveCount(integrations.length)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const search = await (await request.get('/search.json')).text()
  const llms = await (await request.get('/llms.txt')).text()
  for (const { slug, guide, published } of integrations) {
    const href = `/integrations/${slug}/`
    const markdown = `/integrations/${slug}.md`
    await expect(index.locator(`a[href="${guide}"]`)).toBeVisible()
    await index.locator(`a[href="${href}"]`).click()
    await expect(page.locator('main')).toContainText(
      published ? 'View on npm' : `@purejsimage/${slug}`,
    )
    await expect(page.locator('h1')).toHaveCount(1)
    // The site already has its own logo and navigation.
    await expect(page.locator('article img[alt="PureJsImage"]')).toHaveCount(0)
    await expect(page.locator('article h2').first()).toHaveText('Quick Answer')
    await expect(page.locator('article h2').nth(1)).toHaveText('Installation')
    await expect(page.locator('article h2').nth(2)).toHaveText('Usage')
    await expect(page.locator('article pre').first()).toContainText(`@purejsimage/${slug}`)
    await expect(page.locator('link[type="text/markdown"]')).toHaveAttribute('href', markdown)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    expect(search).toContain(`"href":"${href}"`)
    expect(llms).toContain(`https://purejsimage.com${markdown}`)
    const source = await (await request.get(markdown)).text()
    expect(source).toBe(await readFile(`packages/${slug}/README.md`, 'utf8'))
    for (const theme of ['light', 'dark']) {
      const logo = `/assets/brand/purejsimage-accent-for-${theme}-512.png`
      expect(source).toContain(`https://purejsimage.com${logo}`)
      expect((await request.get(logo)).headers()['content-type']).toContain('image/png')
    }
    await page.locator('article a[href="/integrations/"]').first().click()
  }
})

const problems = [
  ['Why is my PNG background black?', '/blog/transparent-png-to-jpeg/'],
  ['Jimp out of memory', '/guides/migrate-from-jimp/'],
  ['sharp lambda linux-x64', '/blog/sharp-aws-lambda/'],
  ['How do I reduce jpg size?', '/compress-image-before-upload/'],
  ['sideways iPhone photos', '/blog/sideways-phone-photos/'],
  ['Jimp Unsupported MIME type: image/webp', '/guides/jimp-webp/'],
  ['resize an image in JavaScript', '/resize-image-nodejs/'],
  ['Could not load the "sharp" module using the linux-x64 runtime', '/blog/sharp-aws-lambda/'],
  ['JPEG out of memory', '/#memory-model'],
] as const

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
  await expect(results).toHaveCount(3)
  await expect(results.first()).toHaveAttribute('href', '/guides/sharp-vercel/')
  await expect(finder.locator('#tasks a[href="/guides/serverless-image-libraries/"]')).toBeVisible()
  await expect(finder.locator('#tasks a[href="/guides/image-endpoints/"]')).toBeVisible()
  await search.fill('sharp linux-x64')
  await expect(results).toHaveCount(2)
  await expect(results.first()).toHaveAttribute('href', '/blog/sharp-aws-lambda/')
  await expect(results.last()).toHaveAttribute('href', '/guides/sharp-vercel/')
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
  for (const [query, path] of [...integrationGuides, ...problems]) {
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
    'Fix Sharp on Vercel',
    'Jimp vs Sharp vs PureJsImage',
    'Read and write WebP in Jimp',
    'Upgrade a Worker',
  ])
  await results.filter({ hasText: 'Switch from Sharp' }).click()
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

test('walks through an overlapping copy on a phone without JavaScript', async ({ browser }) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 800 },
  })
  try {
    await page.goto('/blog/faster-javascript-image-codecs/')
    const demo = page.getByRole('group', { name: 'Follow the decoder through four copies' })
    for (const [index, count] of [6, 12, 24, 48].entries()) {
      await demo.getByText(`Step ${index + 1}`, { exact: true }).click()
      await expect(demo.getByRole('radio', { name: `Step ${index + 1}` })).toBeChecked()
      await expect(demo.locator('p:visible')).toContainText(`${count} of 48 bytes are ready`)
      await expect(demo.getByText('ABC', { exact: true }).filter({ visible: true })).toHaveCount(
        count / 3,
      )
    }
  } finally {
    await page.close()
  }
})

test('lets readers inspect the logo frames and pause the article animations', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/blog/animated-logo/')
  const images = page.locator('article .moving:visible')
  await expect(images).toHaveCount(5)
  await expect(page.locator('#formats a[download]')).toHaveCount(3)
  const pause = page.getByRole('checkbox', { name: 'Pause article animations' })
  await pause.check()
  await expect(images).toHaveCount(0)
  await expect(page.locator('article .still:visible')).toHaveCount(5)
  const slider = page.getByRole('slider', { name: 'Drag to change the frame' })
  const preview = page.locator('#frame-preview')
  const flat = await preview.getAttribute('src')
  await slider.press('Home')
  await expect(page.getByText('Frame 1 of 64')).toBeVisible()
  const start = await preview.getAttribute('src')
  expect(start).not.toBe(flat)
  await slider.press('End')
  await expect(page.getByText('Frame 64 of 64')).toBeVisible()
  await expect(preview).toHaveAttribute('src', start ?? '')
  await expect(preview).toHaveJSProperty('naturalWidth', 128)
  await pause.uncheck()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(images).toHaveCount(0)
  await expect(slider).toBeVisible()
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

test('finds solutions from symptoms, method names and limit options on a guide', async ({
  page,
}) => {
  await page.goto('/guides/')
  await page.getByRole('button', { name: 'Search documentation' }).click()
  const dialog = page.getByRole('dialog', { name: 'Search documentation' })
  // The task finder lists guides. Site search also finds individual fixes.
  const fixes = new Map([
    ['Jimp out of memory', '/troubleshooting/jimp-out-of-memory/'],
    ['sharp lambda linux-x64', '/troubleshooting/sharp-lambda-linux/'],
    [
      'Could not load the "sharp" module using the linux-x64 runtime',
      '/troubleshooting/sharp-linux-x64/',
    ],
  ])
  for (const [query, href] of [
    ...problems,
    ['sharp linux-x64', '/troubleshooting/sharp-linux-x64/'],
    ['Sharp Vercel', '/guides/sharp-vercel/'],
    ['Vercel 413', '/troubleshooting/vercel-413/'],
    ['serverless functions', '/guides/serverless-image-libraries/'],
    ['HTTP 413', '/troubleshooting/http-413/'],
    ['1102', '/troubleshooting/worker-memory-limit/'],
    ['maxPixels', '/api/#limits'],
    ['autoOrient()', '/docs/api/auto-orient/'],
    ['Jimp', '/guides/migrate-from-jimp/'],
    ['Sharp', '/guides/migrate-from-sharp/'],
    ['jpeg()', '/docs/api/jpeg/'],
    ['WebP to PNG', '/demo/'],
  ] as const) {
    await dialog.getByRole('searchbox').fill(query)
    await expect(dialog.getByRole('link').first(), query).toHaveAttribute(
      'href',
      fixes.get(query) ?? href,
    )
    if (fixes.has(query)) await expect(dialog.locator(`a[href="${href}"]`)).toBeVisible()
  }
})

test('each Markdown example is reachable from its guide and the agent index', async ({
  page,
  request,
}) => {
  const index = await (await request.get('/llms.txt')).text()
  const search = await (await request.get('/search.json')).text()
  for (const [task, guide, method] of [
    ['thumbnail', '/resize-image-nodejs/', 'thumbnail'],
    ['upload', '/compress-image-before-upload/', 'compressPhoto'],
    ['jimp', '/guides/migrate-from-jimp/', 'avatar'],
    ['sharp', '/guides/migrate-from-sharp/', 'preview'],
    ['lambda', '/blog/sharp-aws-lambda/', 'handler'],
  ] as const) {
    const href = `/recipes/${task}.md`
    expect(index).toContain(`https://purejsimage.com${href}`)
    expect(search).toContain(`"markdown":"${href}"`)
    await page.goto(guide)
    await expect(page.locator('link[rel="alternate"][type="text/markdown"]')).toHaveAttribute(
      'href',
      href,
    )
    await expect(page.getByRole('link', { name: 'Example in Markdown' })).toHaveAttribute(
      'href',
      href,
    )
    const response = await request.get(href)
    expect(response.ok(), href).toBe(true)
    const body = await response.text()
    expect(body).toMatch(/^# /)
    expect(body).toContain('npm install purejsimage@')
    expect(body).toContain(`export async function ${method}(`)
    expect(body).toContain('https://purejsimage.com/assets/readme/whole-slide-viewer.jpg')
    expect(body).toContain(`https://purejsimage.com${guide}`)
  }
})
