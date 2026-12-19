import { expect, type Page, test } from '@playwright/test'
import { PNG } from 'pngjs'
import sharp from 'sharp'

const openPng = async (page: Page, width: number, bytes: number[]) => {
  const image = new PNG({ width, height: 1 })
  image.data.set(bytes)
  await page.locator('#alpha-file').setInputFiles({
    name: 'edge.png',
    mimeType: 'image/png',
    buffer: PNG.sync.write(image),
  })
}

test('alpha debugger compares straight and premultiplied colors without losing hidden RGB', async ({
  page,
}) => {
  await page.goto('/tools/alpha-debugger/')
  await expect(page.locator('#alpha-source')).toContainText('Example flower')
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(request.url())
  })
  await openPng(page, 3, [42, 92, 3, 0, 128, 64, 0, 128, 255, 12, 34, 255])
  await expect(page.locator('#alpha-source')).toContainText('edge.png · 3 × 1')
  await expect(page.locator('.debugger .counts dd')).toHaveText(['1', '1', '1'])
  const rgba = page.locator('.debugger .rgba dd')
  const results = page.locator('.debugger .result')
  const view = page.locator('#alpha-mode')
  await expect(rgba).toHaveText(['128', '64', '0', '128'])
  await expect(results).toHaveText(['→ #BF9F7F', '→ #402000'])
  const pixels = await page.locator('.debugger .picker canvas').evaluateAll((previews) =>
    previews.map((canvas) => {
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing preview')
      return [...(canvas.getContext('2d')?.getImageData(1, 0, 1, 1).data ?? [])]
    }),
  )
  expect(pixels).toEqual([
    [191, 159, 127, 255],
    [64, 32, 0, 255],
  ])
  await view.selectOption('premultiplied')
  await expect(results).toHaveText(['→ #FFBF7F', '→ #804000'])
  await view.selectOption('mask')
  await expect(results).toHaveText(['→ #808080', '→ #808080'])
  const preview = page.getByRole('button', { name: 'Pick a pixel on background A' })
  await preview.press('ArrowLeft')
  await expect(rgba).toHaveText(['42', '92', '3', '0'])
  await view.selectOption('rgb')
  await expect(results).toHaveText(['→ #2A5C03', '→ #2A5C03'])
  await page.getByRole('button', { name: 'Find edge' }).click()
  await expect(page.locator('#alpha-x')).toHaveValue('1')
  await view.selectOption('straight')
  await page.getByLabel('Background A', { exact: true }).fill('#ff0000')
  await expect(results.first()).toHaveText('→ #BF2000')
  expect(writes).toEqual([])
})

test('alpha debugger handles flat images, invalid inputs and small screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/tools/alpha-debugger/')
  await page.locator('#alpha-example').selectOption('light')
  await expect(page.locator('#alpha-report')).toContainText('above alpha')
  await openPng(page, 1, [0, 0, 0, 255])
  await expect(page.locator('#alpha-report')).toContainText('Every pixel is opaque')
  await expect(page.getByRole('button', { name: 'Find edge' })).toBeDisabled()
  await openPng(page, 4097, [])
  await expect(page.locator('#alpha-error')).toContainText('exceeds a limit')
  await page.locator('#alpha-file').setInputFiles({
    name: 'bad.png',
    mimeType: 'image/png',
    buffer: Buffer.from('not a PNG'),
  })
  await expect(page.locator('#alpha-error')).toContainText('Could not decode')
  await expect(page.locator('#alpha-source')).toContainText('edge.png · 1 × 1')
  await openPng(page, 4096, [])
  await expect(page.locator('#alpha-source')).toContainText('edge.png · 4096 × 1')
  await expect(page.locator('#alpha-error')).toBeEmpty()
  await page.locator('#alpha-example').selectOption('clean')
  await expect(page.locator('#alpha-error')).toBeEmpty()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('alpha debugger reads WebP opacity and JPEG backgrounds locally', async ({ page }) => {
  const image = sharp(Buffer.from([64, 16, 32, 128]), { raw: { width: 1, height: 1, channels: 4 } })
  await page.goto('/tools/alpha-debugger/')
  await page.locator('#alpha-file').setInputFiles({
    name: 'logo.webp',
    mimeType: 'image/webp',
    buffer: await image.clone().webp({ lossless: true }).toBuffer(),
  })
  await expect(page.locator('#alpha-source')).toContainText('logo.webp')
  await expect(page.locator('.debugger .rgba dd')).toHaveText(['64', '16', '32', '128'])
  await page.locator('#alpha-file').setInputFiles({
    name: 'background.jpg',
    mimeType: 'image/jpeg',
    buffer: await image.clone().jpeg().toBuffer(),
  })
  await expect(page.locator('#alpha-source')).toContainText('background.jpg')
  await expect(page.locator('#alpha-report')).toContainText('Every pixel is opaque')
})
