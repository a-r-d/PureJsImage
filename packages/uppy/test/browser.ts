import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { startServer } from '../example/server.ts'

test('the worker sends an upright JPEG over HTTP and never posts an over-budget file', async (t) => {
  const { url, server } = await startServer()
  t.after(() => server.close())
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const requests: Buffer[] = []
  server.on('request', (request) => {
    if (request.method === 'POST') {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => requests.push(Buffer.concat(chunks)))
    }
  })
  await page.goto(url)
  await expect(page.getByRole('spinbutton')).toHaveValue('500000')
  await page
    .locator('[type=file]')
    .setInputFiles('../../docs-astro/public/fixtures/exif/orientation-6.jpg')
  await page.getByRole('spinbutton').fill('20000')
  const worker = page.waitForEvent('worker')
  await page.getByRole('button', { name: 'Compress and upload locally' }).click()
  assert.ok((await worker).url().endsWith('/worker.js'))
  await expect(page.locator('output')).toContainText('Server received')
  assert.equal(requests.length, 1)
  const [received] = requests
  assert.ok(received && received.length <= 20_000)
  await expect(page.locator('output')).toContainText(`${received.length} bytes`)
  const images = createImageLibrary([jpegCodec])
  const result = await (await images.open(received)).toRaw()
  assert.deepEqual([result.width, result.height], [384, 256])
  await page.getByRole('spinbutton').fill('1')
  await page.getByRole('button', { name: 'Compress and upload locally' }).click()
  await expect(page.locator('output')).toContainText('maxBytes=1')
  assert.equal(requests.length, 1)

  // Phone JPEGs can contain a second image for an HDR gain map.
  const paired = '../../docs-astro/public/research/hdr-gain-maps/paired.jpg'
  const source = await (await images.open(await readFile(paired))).metadata()
  assert.equal(source.frames, 2)
  await page.locator('[type=file]').setInputFiles(paired)
  await page.getByRole('spinbutton').fill('500000')
  const submit = page.getByRole('button', { name: 'Compress and upload locally' })
  await submit.click()
  await expect(page.locator('output')).toContainText('Server received')
  await page.getByRole('checkbox').uncheck()
  await expect(page.locator('output')).toHaveText('')
  await submit.click()
  await expect(page.locator('output')).toContainText('Server received')
  assert.equal(requests.length, 3)
  const primary = requests[1]
  assert.ok(primary)
  assert.deepEqual(requests[2], primary)
  const output = await (await images.open(primary)).metadata()
  assert.deepEqual([output.frames, output.width, output.height], [1, source.width, source.height])
  await page.getByRole('spinbutton').fill('1')
  await submit.click()
  await expect(page.locator('output')).toContainText('maxBytes=1')
  assert.equal(requests.length, 3)

  // Re-encoding this already compressed sample at quality 90 used to add 87 KB.
  const example = '../../docs-astro/public/assets/readme/whole-slide-viewer.jpg'
  const original = await readFile(example)
  await page.locator('[type=file]').setInputFiles(example)
  await page.getByRole('spinbutton').fill('500000')
  await submit.click()
  await expect(page.locator('output')).toContainText('Server received')
  const resized = requests[3]
  assert.ok(resized && resized.length < original.length)
  const metadata = await (await images.open(resized)).metadata()
  assert.deepEqual([metadata.width, metadata.height], [1400, 864])
  await page.getByRole('checkbox').check()
  await expect(page.locator('output')).toHaveText('')
  await submit.click()
  await expect(page.locator('output')).toContainText('Server received')
  assert.deepEqual(requests[4], resized)
})
