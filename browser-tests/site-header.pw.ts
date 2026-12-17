import { expect, type Page, test } from '@playwright/test'

const overflowViewports = [390, 768, 1024, 1280, 1440] as const
const desktopPrimaryLabels = [
  'Docs',
  'Guides',
  'API',
  'Formats',
  'Tools',
  'Benchmarks',
  'Blog',
] as const

const noHorizontalOverflow = async (page: Page) => {
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1)
}

const boxInsideViewport = async (page: Page, selector: string, width: number) => {
  const box = await page.locator(selector).boundingBox()
  expect(box, selector).not.toBeNull()
  if (!box) return
  expect(box.x, selector).toBeGreaterThanOrEqual(-1)
  expect(box.x + box.width, selector).toBeLessThanOrEqual(width + 1)
}

test('links the homepage to downloadable brand assets in both themes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/homepage.html')
  await expect(page.locator('.home-hero .field')).toBeVisible()
  await noHorizontalOverflow(page)
  await page.getByRole('contentinfo').getByRole('link', { name: 'Brand assets' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Brand assets')
  await noHorizontalOverflow(page)
  const downloads = page.locator('main a[download]')
  await expect(downloads).toHaveCount(48)
  const animated = page.getByRole('region', { name: 'Animated icons' })
  const paths = await animated
    .locator('a[download]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
  for (const name of ['brand-mark', 'height-field']) {
    for (const size of [128, 512]) {
      for (const ext of ['gif', 'webp', 'png']) {
        expect(paths).toContain(`/assets/brand/animated/purejsimage-${name}-${size}.${ext}`)
      }
    }
  }
  const pause = animated.getByRole('checkbox', { name: 'Pause previews' })
  const previews = animated.locator('.preview')
  await expect(previews).toHaveCount(2)
  for (const preview of await previews.all())
    await expect(preview).toHaveCSS('background-image', /\.gif/u)
  await pause.check()
  for (const preview of await previews.all())
    await expect(preview).toHaveCSS('background-image', 'none')
  await pause.uncheck()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(pause).toBeHidden()
  for (const preview of await previews.all())
    await expect(preview).toHaveCSS('background-image', 'none')
  for (const href of await downloads.evaluateAll((links) =>
    links.map((link) => link.getAttribute('href')),
  )) {
    if (!href) throw new Error('Missing brand asset URL')
    const response = await page.request.get(href)
    expect(response.ok(), href).toBe(true)
    if (href.endsWith('.zip')) {
      const zip = await response.body()
      expect(zip.subarray(0, 4)).toEqual(Buffer.from([80, 75, 3, 4]))
      for (const path of paths) {
        if (!path) throw new Error('Missing animation URL')
        expect(zip.includes(path.replace('/assets/brand/', '')), path).toBe(true)
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator('[data-theme-toggle]').click()
  await noHorizontalOverflow(page)
  for (const background of ['light', 'dark']) {
    const logo = page.getByRole('img', {
      name: `PureJsImage accent logo for ${background} backgrounds`,
    })
    await logo.scrollIntoViewIfNeeded()
    await expect(logo).toHaveJSProperty('naturalWidth', 1024)
  }
})

test('respects reduced motion for both homepage brand animations', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/homepage.html')
  const mark = page.locator('.site-header .brand-mark')
  const field = page.locator('.home-hero .field')
  await expect(field.locator('use')).toBeVisible()
  await expect(field).toHaveCSS('background-image', 'none')
  await expect(mark).toHaveJSProperty(
    'currentSrc',
    new URL('/assets/readme/brand-mark.svg', page.url()).href,
  )

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(field.locator('use')).toBeHidden()
  await expect(field).toHaveCSS('background-image', /purejsimage-height-field-512\.png/u)
  const animated = new URL('/assets/brand/animated/purejsimage-brand-mark-128.gif', page.url())
  await expect(mark).toHaveJSProperty('currentSrc', animated.href)
  await expect(mark).toHaveJSProperty('naturalWidth', 128)
})

test('keeps a one-line desktop header with the grouped navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/guides/')

  const marks = page.locator('a.brand img')
  await expect(marks).toHaveCount(2)
  await expect
    .poll(() =>
      marks.evaluateAll((images) =>
        images.every(
          (image) =>
            image instanceof HTMLImageElement && image.naturalWidth > 0 && image.alt === '',
        ),
      ),
    )
    .toBe(true)
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/favicon.svg')
  await expect(page.locator('[data-menu-toggle]')).toBeHidden()
  await expect(page.locator('.header-actions .github-header')).toBeVisible()
  await expect(page.locator('.header-actions .github-header')).toHaveAttribute(
    'href',
    'https://github.com/PureJsImage/PureJsImage',
  )
  await expect(page.locator('.header-actions a', { hasText: 'GitHub' })).toHaveCount(0)
  await expect(page.locator('.nav-panel-extras')).toBeHidden()

  const nav = page.locator('[data-nav]')
  await expect(nav.getByRole('link', { name: 'Guides' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Contribute' })).toHaveCount(0)
  await page.locator('.nav-summary', { hasText: 'Formats' }).click()
  await expect(nav.getByRole('link', { name: 'API' })).toHaveAttribute('href', /\/api\/$/u)
  await expect(nav.getByRole('link', { name: 'Codec support' })).toHaveAttribute(
    'href',
    /\/codecs\/$/u,
  )
  await expect(nav.getByRole('link', { name: 'Scientific formats' })).toHaveAttribute(
    'href',
    /\/scientific-formats\/$/u,
  )
  await page.locator('.nav-summary', { hasText: 'Benchmarks' }).click()
  await expect(nav.getByRole('link', { name: 'Web codec charts' })).toHaveAttribute(
    'href',
    /\/performance\/$/u,
  )
  await expect(nav.getByRole('link', { name: 'Scientific reader charts' })).toHaveAttribute(
    'href',
    /\/performance\/#scientific-readers$/u,
  )
  await expect(nav.getByRole('link', { name: 'Scientific reader tables' })).toHaveAttribute(
    'href',
    /\/scientific\/benchmarks\/$/u,
  )

  const labels = page.locator('.nav-summary, [data-nav] > a:not(.button)')
  await expect(labels).toHaveText([...desktopPrimaryLabels])
  const metrics = await labels.evaluateAll((nodes) =>
    nodes.map((node) => {
      const styles = getComputedStyle(node)
      return {
        height: node.getBoundingClientRect().height,
        whiteSpace: styles.whiteSpace,
      }
    }),
  )
  expect(metrics).toHaveLength(desktopPrimaryLabels.length)
  for (const metric of metrics) {
    expect(metric.whiteSpace).toBe('nowrap')
    expect(metric.height).toBeLessThan(40)
  }

  await page.locator('.nav-summary', { hasText: 'Tools' }).click()
  await expect(nav.getByRole('link', { name: 'Image converter' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Whole-slide viewer' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Scientific explorer' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Map viewer' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Scientific imagery' })).toHaveAttribute(
    'href',
    'https://lab.purejsimage.com/',
  )
  await expect(nav.getByRole('link', { name: 'Geospatial' })).toHaveAttribute(
    'href',
    'https://geo.purejsimage.com/',
  )

  await noHorizontalOverflow(page)
})

test('switches to compact navigation before the desktop row would be crushed', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/homepage.html')

  await expect(page.locator('[data-menu-toggle]')).toBeVisible()
  await expect(page.locator('.header-actions .github-header')).toBeVisible()
  await expect(page.locator('[data-nav]')).toBeHidden()
  await expect(page.locator('[data-nav] > a:not(.button)')).toHaveText([
    'Docs',
    'Guides',
    'API',
    'Blog',
  ])

  await noHorizontalOverflow(page)
})

test('opens and closes the compact menu as a bounded panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/homepage.html')

  const toggle = page.locator('[data-menu-toggle]')
  const navigation = page.locator('[data-nav]')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.header-actions .github-header')).toBeVisible()
  await expect(navigation).toBeHidden()

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle).toHaveAttribute('aria-label', 'Close navigation')
  await expect(navigation).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Scientific imagery' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Geospatial' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'GitHub' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Contribute' })).toBeVisible()

  const panel = await navigation.boundingBox()
  expect(panel).not.toBeNull()
  if (panel) {
    expect(panel.x).toBeGreaterThanOrEqual(0)
    expect(panel.x + panel.width).toBeLessThanOrEqual(391)
    expect(panel.y + panel.height).toBeLessThanOrEqual(845)
  }

  await navigation.locator('.nav-summary', { hasText: 'Tools' }).focus()
  await page.keyboard.press('Tab')
  const outline = await page.evaluate(() => {
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement)) return 'none'
    return getComputedStyle(focused).outlineStyle
  })
  expect(outline).not.toBe('none')

  await navigation.getByRole('link', { name: 'Guides' }).focus()
  await page.keyboard.press('Tab')
  await expect(navigation.getByRole('link', { name: 'API' })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toBeFocused()
  await expect(navigation).toBeHidden()

  await toggle.click()
  const popupPromise = page.waitForEvent('popup')
  await navigation.getByRole('link', { name: 'Scientific imagery' }).click()
  const popup = await popupPromise
  await popup.close()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(navigation).toBeHidden()
})

test('links to the blog, RSS feed and migration guides', async ({ page }) => {
  await page.setViewportSize({ width: 1141, height: 900 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/guides/')
  const navigation = page.getByRole('navigation', { name: 'Primary navigation' })
  const blog = navigation.getByRole('link', { name: 'Blog' })
  await navigation.locator('.nav-summary', { hasText: 'Benchmarks' }).focus()
  await page.keyboard.press('Tab')
  await expect(blog).toBeFocused()
  await expect(blog).not.toHaveAttribute('aria-current')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/blog\/$/u)
  await expect(blog).toHaveAttribute('aria-current', 'page')
  await noHorizontalOverflow(page)

  await page
    .getByRole('article')
    .getByRole('link', { name: /232 KB JPEG/u })
    .click()
  await expect(page).toHaveURL(/\/blog\/jpeg-file-size\/$/u)
  await expect(blog).toHaveAttribute('aria-current', 'page')
  await expect(
    page.locator('head link[rel="alternate"][type="application/rss+xml"]'),
  ).toHaveAttribute('href', '/blog/rss.xml')
  const footer = page.getByRole('contentinfo')
  await expect(footer.getByRole('link', { name: 'Blog RSS feed' })).toHaveAttribute(
    'href',
    '/blog/rss.xml',
  )
  await expect(footer.getByRole('link', { name: 'Migrate from Sharp' })).toHaveAttribute(
    'href',
    '/guides/migrate-from-sharp/',
  )
  await expect(footer.getByRole('link', { name: 'Migrate from Jimp' })).toHaveAttribute(
    'href',
    '/guides/migrate-from-jimp/',
  )
})

test('opens the Tools submenu with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/guides/')

  const demos = page.locator('.nav-summary', { hasText: 'Tools' })
  await demos.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.nav-disclosure').filter({ has: demos })).toHaveAttribute('open', '')
  await expect(page.getByRole('link', { name: 'Image converter' })).toBeVisible()

  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Image converter' })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(page.locator('.nav-disclosure').filter({ has: demos })).not.toHaveAttribute('open')
  await expect(demos).toBeFocused()
})

test('marks the current page and its containing group', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/guides/')
  const guides = page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', {
    name: 'Guides',
  })
  await expect(guides).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.nav-summary', { hasText: 'Formats' })).not.toHaveAttribute(
    'aria-current',
  )
  await expect(page.locator('.nav-summary', { hasText: 'Tools' })).not.toHaveAttribute(
    'aria-current',
  )
  await expect(page.locator('.nav-summary', { hasText: 'Benchmarks' })).not.toHaveAttribute(
    'aria-current',
  )

  await page.goto('/demo/')
  await expect(page.locator('.nav-summary', { hasText: 'Tools' })).toHaveAttribute(
    'aria-current',
    'true',
  )
  await page.locator('.nav-summary', { hasText: 'Tools' }).click()
  const converter = page.getByRole('link', { name: 'Image converter' })
  const explorer = page.getByRole('link', { name: 'Scientific explorer' })
  await expect(converter).toHaveAttribute('aria-current', 'page')
  await expect(converter).not.toHaveCSS(
    'color',
    await explorer.evaluate((node) => getComputedStyle(node).color),
  )

  await page.goto('/scientific-formats/')
  await expect(page.locator('.nav-summary', { hasText: 'Formats' })).toHaveAttribute(
    'aria-current',
    'true',
  )
  await page.locator('.nav-summary', { hasText: 'Formats' }).click()
  await expect(
    page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', {
      name: 'Scientific formats',
    }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.nav-summary', { hasText: 'Tools' })).not.toHaveAttribute(
    'aria-current',
  )

  await page.goto('/performance/')
  await expect(page.locator('.nav-summary', { hasText: 'Benchmarks' })).toHaveAttribute(
    'aria-current',
    'true',
  )
  await page.locator('.nav-summary', { hasText: 'Benchmarks' }).click()
  await expect(
    page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', {
      name: 'Web codec charts',
    }),
  ).toHaveAttribute('aria-current', 'page')

  await page.goto('/scientific/benchmarks/')
  await expect(page.locator('.nav-summary', { hasText: 'Benchmarks' })).toHaveAttribute(
    'aria-current',
    'true',
  )
  await page.locator('.nav-summary', { hasText: 'Benchmarks' }).click()
  await expect(
    page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', {
      name: 'Scientific reader tables',
    }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('navigation', { name: 'Benchmark evidence' })).toBeVisible()
  await expect(
    page.getByRole('navigation', { name: 'Benchmark evidence' }).getByRole('link', {
      name: 'Web codec charts',
    }),
  ).toHaveAttribute('href', /\/performance\/$/u)
})

test('keeps the 390px header inside the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/homepage.html')

  const brand = page.locator('.site-header .brand')
  await expect(brand).toBeVisible()
  await expect(brand).toContainText('PureJsImage')
  await expect(page.locator('.header-actions .github-header')).toBeVisible()
  await boxInsideViewport(page, '.site-header .brand', 390)
  await boxInsideViewport(page, '[data-theme-toggle]', 390)
  await boxInsideViewport(page, '.header-actions .github-header', 390)
  await boxInsideViewport(page, '[data-menu-toggle]', 390)
  await noHorizontalOverflow(page)
})

for (const width of overflowViewports) {
  test(`does not overflow horizontally at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/guides/')
    await noHorizontalOverflow(page)
  })
}

test('opens search on demand, follows an API result and restores focus on Escape', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 })
  await page.goto('/guides/')
  const trigger = page.getByRole('button', { name: 'Search documentation' })
  const dialog = page.getByRole('dialog', { name: 'Search documentation' })
  await trigger.click()
  const input = dialog.getByRole('searchbox')
  await expect(input).toBeFocused()
  await input.fill('toBlob')
  const result = dialog.getByRole('link', { name: 'toBlob(options?)' })
  await expect(result).toHaveAttribute('href', '/docs/api/to-blob/')
  await page.keyboard.press('ArrowDown')
  await expect(result).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/docs\/api\/to-blob\/$/u)
  await expect(page.getByRole('heading', { name: 'toBlob()', level: 1 })).toBeInViewport()
  await trigger.click()
  await input.fill('100kb')
  await expect(dialog.getByRole('link').first()).toHaveAttribute('href', '/guides/node-red/')
  await input.fill('zzzzzz')
  await expect(dialog.getByRole('status')).toContainText('No matches')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Control+k')
  await expect(dialog).toBeVisible()
  await noHorizontalOverflow(page)
})

test('keeps compact navigation and the fit examples usable without scripts', async ({
  browser,
}) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 640 },
  })
  try {
    await page.goto('/resize-image-nodejs/#crop')
    await expect(page.locator('[data-nav]').getByRole('link', { name: 'API' })).toBeVisible()
    await expect(page.locator('.site-header .brand span')).toBeVisible()
    await expect(page.locator('[data-nav]').getByRole('link', { name: 'Contribute' })).toBeVisible()
    await expect(page.locator('[data-open-search]')).toBeHidden()
    await page
      .locator('label')
      .filter({ has: page.locator('input[name="resize-fit"][value="outside"]') })
      .click()
    await expect(page.locator('#size-outside')).toBeVisible()
    await expect(page.locator('#size-outside')).toContainText('288 × 192')
    await noHorizontalOverflow(page)
  } finally {
    await page.close()
  }
})
