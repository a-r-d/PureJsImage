import { expect, test } from '@playwright/test'
import { inspectGainMapImage } from '../src/hdr/inspect.ts'

test('the HDR comparison shows the actual JPEG components without JavaScript on a phone', async ({
  browser,
}) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 750 },
    reducedMotion: 'reduce',
  })
  try {
    await page.goto('/blog/hdr-jpeg-resize/')
    const figure = page.getByRole('group', { name: 'Compare the two JPEG exports' })
    const paired = figure.getByRole('link', { name: /Download paired.jpg/u })
    await expect(paired).toBeVisible()
    await expect(paired).toContainText('4,710 bytes')
    const read = async (path: string | null) => {
      if (!path) throw new Error('Missing sample URL')
      const response = await page.request.get(path)
      expect(response.ok()).toBe(true)
      return response.body()
    }
    const jpeg = await read(await paired.getAttribute('href'))
    const components = await figure
      .locator('img:visible')
      .evaluateAll((images) => images.map((image) => image.getAttribute('src')))
    expect(components).toHaveLength(2)
    expect(Buffer.concat(await Promise.all(components.map(read)))).toEqual(jpeg)
    expect(await inspectGainMapImage(jpeg)).toMatchObject({
      status: 'valid',
      baseDimensions: { width: 160, height: 90 },
      gainMapDimensions: { width: 40, height: 22 },
    })
    await figure.getByText('Ordinary resize', { exact: true }).click()
    await expect(paired).toBeHidden()
    await expect(figure.getByText('Missing')).toBeVisible()
    const ordinary = figure.getByRole('link', { name: /Download base-only.jpg/u })
    const bytes = await read(await ordinary.getAttribute('href'))
    expect(bytes).toHaveLength(2475)
    expect((await inspectGainMapImage(bytes)).status).toBe('not-present')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  } finally {
    await page.close()
  }
})
