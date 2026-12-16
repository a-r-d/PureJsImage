import { expect, test } from '@playwright/test'
import { sampleRanking } from './docs-preview.ts'

test('ranks recompressed JPEGs and compares local photos after EXIF orientation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.addInitScript(() => {
    Object.defineProperty(window, 'gtag', {
      value: (...args: unknown[]) => {
        const event = document.createElement('meta')
        event.name = 'recorded-event'
        event.content = JSON.stringify(args)
        document.head.append(event)
      },
    })
  })
  await page.goto('/guides/find-duplicate-images/?private=ignore')
  const run = page.getByRole('button', { name: 'Compare JPEGs' })
  const output = page.locator('#compare output')
  const picker = page.getByLabel('Or choose two JPEGs')
  const events = page.locator('meta[name="recorded-event"]')
  await run.click()
  const expected = sampleRanking.map(({ name, bits }) => `${name} · ${bits} bits`).join(' ')
  await expect(output).toHaveText(expected, { timeout: 20_000 })
  await expect(events).toHaveAttribute(
    'content',
    JSON.stringify(['event', 'demo_success', { page_path: '/guides/find-duplicate-images/' }]),
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

  const upright = 'docs-astro/public/fixtures/exif/orientation-1.jpg'
  const sideways = 'docs-astro/public/fixtures/exif/orientation-6.jpg'
  await picker.setInputFiles(upright)
  await expect(run).toBeDisabled()
  await expect(output).toContainText('Choose exactly two JPEGs')
  await picker.setInputFiles([sideways, upright])
  await run.click()
  await expect(output).toContainText('Second JPEG · 0 bits')

  const bad = { name: 'private.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('bad data') }
  await picker.setInputFiles([bad, bad])
  await run.click()
  await expect(output).toContainText('Could not compare')
  await expect(events).toHaveCount(1)
  await page.getByRole('button', { name: 'Use samples' }).click()
  await expect(output).toContainText('Ready to compare the samples')
  await expect(picker).toHaveValue('')
})
