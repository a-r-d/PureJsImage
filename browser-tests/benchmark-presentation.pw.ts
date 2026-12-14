import { expect, type Page, test } from '@playwright/test'
import documentation from '../docs-astro/src/data/documentation-data.json' with { type: 'json' }

const overflowViewports = [390, 768, 1024, 1280, 1440] as const

const noHorizontalOverflow = async (page: Page) => {
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1)
}

const boxInside = async (inner: string, outer: string, page: Page) => {
  const boxes = await page.evaluate(
    ({ innerSelector, outerSelector }) => {
      const card = document.querySelector(innerSelector)
      const container = document.querySelector(outerSelector)
      if (!(card instanceof HTMLElement) || !(container instanceof HTMLElement)) {
        throw new Error(`Missing ${innerSelector} or ${outerSelector}`)
      }
      return {
        card: card.getBoundingClientRect().toJSON(),
        container: container.getBoundingClientRect().toJSON(),
        viewport: window.innerWidth,
      }
    },
    { innerSelector: inner, outerSelector: outer },
  )
  expect(boxes.card.x).toBeGreaterThanOrEqual(-1)
  expect(boxes.card.x + boxes.card.width).toBeLessThanOrEqual(boxes.viewport + 1)
  expect(boxes.card.x).toBeGreaterThanOrEqual(boxes.container.x - 1)
  expect(boxes.card.x + boxes.card.width).toBeLessThanOrEqual(
    boxes.container.x + boxes.container.width + 1,
  )
}

const checkChartTabs = async (page: Page, galleryId: string, order: readonly string[]) => {
  const gallery = page.locator(`[data-benchmark-gallery="${galleryId}"]`)
  const tabs = gallery.locator('label')
  await expect(tabs).toHaveCount(order.length)
  for (const [index, id] of order.entries()) {
    const tab = tabs.nth(index)
    const input = tab.locator('input')
    await expect(input).toHaveValue(id)
    if (index > 0) await tab.click()
    await expect(input).toBeChecked()
    await expect(gallery.locator('figure:visible')).toHaveAttribute('data-chart', id)
  }
}

const assertGalleryReadable = async (page: Page, gallery: string) => {
  const card = page.locator(gallery)
  await expect(card).toBeVisible()
  const title = card.locator('.benchmark-chart-panel:visible h3')
  await expect(title).toBeVisible()
  await expect(title).not.toHaveCSS('overflow', 'hidden')
  await expect(
    card
      .locator('.benchmark-chart-panel:visible')
      .getByRole('link', { name: 'Open full-size chart' }),
  ).toBeVisible()
  const cardWiderThanPage = await card.evaluate(
    (node) => node.getBoundingClientRect().width > document.documentElement.clientWidth + 1,
  )
  expect(cardWiderThanPage).toBe(false)
}

test('presents full-width web codec and scientific galleries without page overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto('/performance/')

  await expect(page.locator('#common-web-codecs')).toBeVisible()
  await expect(page.locator('#codec-changes')).toContainText('Lossless WebP')
  await expect(page.locator('#codec-changes .comparison')).toHaveCount(3)
  await expect(page.locator('#web-codec-benchmarks')).toBeVisible()
  await expect(page.locator('#common-web-codecs .section-label')).toHaveText('Web codec benchmarks')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Web codec and scientific reader benchmarks.',
  )
  await expect(page.locator('#common-web-codecs .benchmark-scope')).toContainText('AVIF')
  await expect(page.locator('#common-web-codecs')).toContainText(
    'does not represent every stable PureJsImage codec',
  )
  await expect(page.getByRole('link', { name: 'Current web codec benchmark report' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Benchmark evidence' })).toBeVisible()
  await expect(
    page.getByRole('navigation', { name: 'Benchmark evidence' }).getByRole('link', {
      name: 'Scientific reader tables',
    }),
  ).toHaveAttribute('href', /\/scientific\/benchmarks\/$/u)

  await expect(page.locator('#common-web-codecs .codec-grid')).toHaveCount(0)
  await expect(page.locator('#scientific-readers .codec-grid')).toHaveCount(0)
  await checkChartTabs(page, 'web-codec', ['memory', 'speed', 'quality'])
  await checkChartTabs(page, 'gif', ['memory', 'speed'])
  await checkChartTabs(page, 'scientific-reader', [
    'peak-rss',
    'first-block',
    'selected-operation',
    'source-io',
    'footprint',
  ])

  const webBackground = await page
    .locator('#common-web-codecs')
    .evaluate((node) => getComputedStyle(node).backgroundColor)
  const scientificBackground = await page
    .locator('#scientific-readers')
    .evaluate((node) => getComputedStyle(node).backgroundColor)
  expect(webBackground).not.toBe(scientificBackground)

  const factColumns = await page
    .locator('#common-web-codecs .benchmark-facts')
    .evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length)
  expect(factColumns).toBe(4)

  await assertGalleryReadable(page, '[data-benchmark-gallery="web-codec"]')
  await assertGalleryReadable(page, '[data-benchmark-gallery="scientific-reader"]')
  await boxInside('[data-benchmark-gallery="web-codec"]', '#common-web-codecs .container', page)
  await boxInside(
    '[data-benchmark-gallery="scientific-reader"]',
    '#scientific-readers .container',
    page,
  )
  await noHorizontalOverflow(page)
})

test('uses the shared gallery contract on the homepage', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/homepage.html')

  await expect(page.locator('#benchmark .section-label')).toHaveText('Web codec benchmarks')
  await expect(page.locator('[data-benchmark-gallery="home-web-codec"]')).toBeVisible()
  await expect(page.locator('#benchmark .benchmark-scope')).toContainText('JPEG')
  await expect(page.locator('#benchmark .benchmark-scope')).toContainText('AVIF')
  const { headline } = documentation.ordinary
  const hero = page.locator('.hero-comparison')
  await expect(hero).toContainText(
    `used ${headline.memoryReductionPercent.toFixed(1)}% less peak memory`,
  )
  await expect(hero).toContainText(
    `in JavaScript, ${Math.round(headline.wasmWallMilliseconds)} ms with optional WASM and ${Math.round(headline.sharpWallMilliseconds)} ms with Sharp`,
  )
  const comparison = page.locator('#benchmark .proof-heading')
  await expect(comparison).toContainText('24 MP JPEG')
  await expect(comparison).toContainText(
    `took ${Math.round(headline.pureJsImageWallMilliseconds)} ms and peaked at ${(headline.pureJsImagePeakRssBytes / 1048576).toFixed(1)} MiB. With optional WASM, the same job took ${Math.round(headline.wasmWallMilliseconds)} ms and peaked at ${(headline.wasmPeakRssBytes / 1048576).toFixed(1)} MiB. See how we measured it.`,
  )
  await expect(comparison.getByRole('link')).toHaveAttribute(
    'href',
    '/performance/#common-web-codecs',
  )
  await checkChartTabs(page, 'home-web-codec', ['memory', 'speed', 'quality'])
  await expect(page.getByRole('link', { name: 'Open full-size chart' }).first()).toBeVisible()
})

test('shows a chart scroll cue only when the viewport overflows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/performance/')
  const image = page.locator(
    '[data-benchmark-gallery="web-codec"] [data-chart="memory"] [data-chart-viewport] img',
  )
  await expect(image).toBeVisible()
  await image.evaluate((node) => {
    if (!(node instanceof HTMLImageElement)) throw new Error('Chart image is missing')
    if (node.complete) return
    return new Promise<void>((resolve, reject) => {
      node.addEventListener('load', () => resolve(), { once: true })
      node.addEventListener('error', () => reject(new Error('Chart image failed')), { once: true })
    })
  })

  const cue = page.locator(
    '[data-benchmark-gallery="web-codec"] [data-chart="memory"] [data-chart-scroll-cue]',
  )
  await expect(cue).toBeVisible()
  await expect(cue).toHaveText('Scroll chart horizontally')

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(cue).toBeHidden()
})

test('keeps chart values and input copy sizes inside each SVG', async ({ page }) => {
  await page.goto('/performance/')
  const charts = await page
    .locator('[data-benchmark-gallery] img')
    .evaluateAll((images) => images.map((image) => image.getAttribute('src')))
  expect(charts.length).toBeGreaterThan(0)
  for (const src of charts) {
    if (!src) throw new Error('Missing benchmark chart URL')
    await page.goto(src)
    const clipped = await page.evaluate(async () => {
      await document.fonts.ready
      const svg = document.querySelector('svg')
      if (!svg) throw new Error('Expected a benchmark SVG')
      const { width, height } = svg.viewBox.baseVal
      return Array.from(svg.querySelectorAll('text'))
        .filter((label) => {
          const box = label.getBBox()
          return box.x < 0 || box.y < 0 || box.x + box.width > width || box.y + box.height > height
        })
        .map((label) => label.textContent)
    })
    expect(clipped, src).toEqual([])
  }
})

for (const width of overflowViewports) {
  test(`keeps the performance page inside ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1100 })
    await page.goto('/performance/#common-web-codecs')
    const heading = page.locator('#web-codec-benchmarks')
    await expect(heading).toBeInViewport({ ratio: 1 })
    const navigation = page.getByRole('navigation', { name: 'Benchmark evidence' })
    const navBottom = await navigation.evaluate((node) => node.getBoundingClientRect().bottom)
    expect(await heading.evaluate((node) => node.getBoundingClientRect().top)).toBeGreaterThan(
      navBottom,
    )
    await noHorizontalOverflow(page)
    await boxInside('[data-benchmark-gallery="web-codec"]', '#common-web-codecs .container', page)
    await boxInside(
      '[data-benchmark-gallery="scientific-reader"]',
      '#scientific-readers .container',
      page,
    )
    await assertGalleryReadable(page, '[data-benchmark-gallery="web-codec"]')
    await assertGalleryReadable(page, '[data-benchmark-gallery="scientific-reader"]')
  })
}
