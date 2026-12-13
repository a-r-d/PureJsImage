import assert from 'node:assert/strict'
import { type Browser, chromium, firefox, type Response, webkit } from '@playwright/test'

const hosted = process.argv.includes('--hosted')
const origin = hosted ? 'http://127.0.0.1:4542' : 'http://127.0.0.1:4541'
const viewerOrigin = hosted ? 'https://purejsimage.com' : origin
const samples = [
  { id: '41028', entry: 'card', dimensions: '53,760 × 32,256', suffix: '' },
  { id: '46125', entry: 'detail', dimensions: '38,400 × 38,656', suffix: '/' },
] as const

async function verify(browser: Browser, sample: (typeof samples)[number]) {
  const root = `https://storage.googleapis.com/jax-public-ngff/public/${sample.id}.zarr/`
  const store = root.slice(0, -1) + sample.suffix
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'en-US',
  })
  const page = await context.newPage()
  const responses: Response[] = []
  const unexpected: string[] = []
  context.on('request', (request) => {
    const destination = new URL(request.url()).origin
    if (!request.url().startsWith(root) && destination !== origin && destination !== viewerOrigin)
      unexpected.push(request.url())
  })
  context.on('response', (response) => {
    if (response.url().startsWith(root)) responses.push(response)
  })
  await page.goto(`${origin}/gallery/`)
  const card = page.locator('.image-card').filter({ hasText: sample.id })
  if (sample.entry === 'detail') await card.click()
  else await card.hover()
  const container = sample.entry === 'card' ? card : page.locator('.image-detail')
  assert.equal(
    await container.getByTitle('Open in Avivator').getAttribute('href'),
    `https://janeliascicomp.github.io/viv/?image_url=${encodeURIComponent(store)}`,
  )
  assert.ok(
    (await container.getByTitle('Open in Neuroglancer').getAttribute('href'))?.includes(store),
  )
  const link = container.getByTitle('Open in PureJsImage')
  assert.equal(
    await link.getAttribute('href'),
    `${viewerOrigin}/ome-zarr/#url=${encodeURIComponent(store)}`,
  )
  assert.equal(
    await link
      .locator('img')
      .evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth > 0),
    true,
  )
  const [viewer] = await Promise.all([context.waitForEvent('page'), link.click()])
  await viewer.waitForFunction(
    () =>
      document.querySelector('#ome-zarr-status[data-error]') ||
      (document.querySelector('#ome-zarr-loading[hidden]') &&
        document.querySelector('#ome-zarr-stat-decoded')?.textContent !== '0'),
    undefined,
    { timeout: 90000 },
  )
  const status = viewer.locator('#ome-zarr-status')
  assert.equal(await status.getAttribute('data-error'), null, await status.innerText())
  const stat = (name: string) => viewer.locator(`#ome-zarr-stat-${name}`)
  assert.equal(await stat('dimensions').innerText(), sample.dimensions)
  assert.equal(await stat('failed').innerText(), '0')
  assert.equal(await stat('in-flight').innerText(), '0')
  const distinctColors = await viewer.locator('#ome-zarr-canvas').evaluate((canvas) => {
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing slide canvas')
    const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
    if (!data) throw new Error('Missing slide pixels')
    return new Set(new Uint32Array(data.buffer)).size
  })
  assert.ok(distinctColors > 1_000)
  assert.deepEqual(unexpected, [])
  assert.ok(responses.length > 0)
  assert.deepEqual(await context.cookies(), [])
  assert.deepEqual(
    await viewer.evaluate(async () => [await indexedDB.databases(), await caches.keys()]),
    [[], []],
  )
  assert.equal(new URL(viewer.url()).search, '')
  assert.equal(new URLSearchParams(new URL(viewer.url()).hash.slice(1)).get('url'), store)
  assert.deepEqual(
    await viewer.evaluate(() => [
      document.referrer,
      localStorage.length,
      sessionStorage.length,
      document.cookie,
      'gtag' in window,
    ]),
    ['', 0, 0, '', false],
  )
  let metadata = 0,
    array = 0,
    head = 0,
    missing = 0
  for (const response of responses) {
    const request = response.request()
    const headers = await request.allHeaders()
    assert.ok(!headers.referer && !headers.cookie && !headers.authorization)
    if (request.method() === 'HEAD') {
      assert.equal(response.status(), 200)
      head++
      continue
    }
    assert.equal(request.method(), 'GET')
    assert.ok(headers.range)
    if (response.status() === 404) {
      missing++
      continue
    }
    assert.equal(response.status(), 206)
    const bytes = Number(response.headers()['content-length'])
    const range = /^bytes (\d+)-(\d+)\/\d+$/u.exec(response.headers()['content-range'] ?? '')
    assert.ok(range)
    assert.equal(headers.range, `bytes=${range[1]}-${range[2]}`)
    assert.equal(Number(range[2]) - Number(range[1]) + 1, bytes)
    // WebKit's inspector decodes these text/plain shards as UTF-8, replacing binary bytes.
    if (browser.browserType() !== webkit) assert.equal((await response.body()).byteLength, bytes)
    assert.ok(Number.isSafeInteger(bytes) && bytes > 0)
    if (response.url().endsWith('/zarr.json')) metadata += bytes
    else array += bytes
  }
  assert.ok(metadata > 0 && array > 0)
  assert.equal(responses.length, Number(await stat('object-requests').innerText()))
  assert.equal(responses.length - head, Number(await stat('range-requests').innerText()))
  assert.equal(metadata, Number(await stat('metadata-bytes').getAttribute('data-bytes')))
  assert.equal(array, Number(await stat('array-bytes').getAttribute('data-bytes')))
  assert.equal(metadata + array, Number(await stat('bytes').getAttribute('data-bytes')))
  assert.ok(
    (await stat('bytes').getAttribute('title'))?.startsWith(
      (metadata + array).toLocaleString('en-US'),
    ),
  )
  console.log(
    JSON.stringify({
      browser: browser.browserType().name(),
      version: browser.version(),
      ...sample,
      distinctColors,
      requests: responses.length,
      ranges: responses.length - head,
      successfulRanges: responses.length - head - missing,
      head,
      missing,
      metadata,
      array,
      bytes: metadata + array,
    }),
  )
  await context.close()
}

for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch(
    engine === chromium ? { channel: 'chrome', chromiumSandbox: true } : {},
  )
  try {
    for (const sample of samples) await verify(browser, sample)
  } finally {
    await browser.close()
  }
}
