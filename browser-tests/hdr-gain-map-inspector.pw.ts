import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const path = '/tools/hdr-gain-map-inspector/'
const original = 'docs-astro/public/demo-data/hdr-surgery-synthetic-dual.jpg'
const samples = 'docs-astro/public/research/hdr-gain-maps'

test('compares paired and base-only JPEG exports, then clears both files', async ({ page }) => {
  await page.goto(path)
  const result = page.locator('#comparison')
  await page.getByRole('button', { name: 'With gain map' }).click()
  await expect(result).toContainText('Both JPEGs contain a gain map')
  await expect(page.locator('#original .map')).toHaveText('80 × 45 · 1,195 bytes')
  await expect(page.locator('#export .map')).toHaveText('40 × 22 · 914 bytes')
  await expect(page.locator('#export .metadata')).toHaveText('ISO 21496-1 + Ultra HDR XMP')
  await page.getByRole('button', { name: 'Without gain map' }).click()
  await expect(result).toContainText('The export is missing the gain map')
  await expect(page.locator('#export .map')).toBeHidden()
  await expect(page.locator('#export .base')).toHaveText('160 × 90')
  await page.locator('#export input').setInputFiles(`${samples}/paired.jpg`)
  await expect(result).toContainText('Gain map found in the export')
  await expect(page.locator('#original .result')).toBeHidden()
  await expect(page.getByRole('button', { name: 'Without gain map' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await page.getByRole('button', { name: 'Clear files' }).click()
  await expect(page.locator('.result:visible')).toHaveCount(0)
  await expect(result).toContainText('Check one JPEG')
})

test('inspects local files without uploading and keeps ambiguous results separate from missing maps', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 780 })
  await page.goto(path)
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' || request.url().includes('private-photo'))
      requests.push(request.url())
  })

  const exported = page.locator('#export input')
  const result = page.locator('#comparison')
  await exported.setInputFiles(`${samples}/paired.jpg`)
  await expect(result).toContainText('Gain map found in the export')
  await page.locator('#original input').setInputFiles(original)
  await expect(result).toContainText('Both JPEGs contain a gain map')

  await exported.setInputFiles(`${samples}/paired-base.jpg`)
  await expect(result).toContainText('Could not verify')
  await expect(page.locator('#export .warning')).toContainText('MPF image range')
  await expect(page.locator('#export .map')).toBeHidden()

  const file = { name: 'private-photo.jpg', mimeType: 'image/jpeg' }
  await exported.setInputFiles({ ...file, buffer: Buffer.from('not a JPEG') })
  await expect(page.locator('#export .warning')).toContainText('no JPEG signature')
  const base = await readFile(`${samples}/base-only.jpg`)
  await exported.setInputFiles({ ...file, buffer: Buffer.concat([base, base]) })
  await expect(page.locator('#export .warning')).toContainText('Extra data')
  await exported.setInputFiles({ ...file, buffer: base })
  await expect(result).toContainText('The export is missing the gain map')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  expect(requests).toEqual([])
})
