import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, type Locator, type Page, test } from '@playwright/test'
import { wdfMap } from '../../benchmark/scientific/wdf-map.ts'
import { readZip } from '../../docs-astro/src/scripts/measurements/archive.ts'

const raman = '/scientific/raman/'
const tiny = resolve('tests/fixtures/scientific-containers/raman.wdf')
const control = (page: Page, id: string) => page.locator(`#sp-${id}`)

async function ready(page: Page) {
  await expect(control(page, 'status')).toHaveText('Unverified preview')
  await expect(control(page, 'run')).toBeEnabled()
}

async function download(page: Page, id: string) {
  const clicked = page.waitForEvent('download')
  await control(page, id).click()
  const file = await clicked
  return readFile(await file.path())
}

async function drag(page: Page, target: Locator, dx: number) {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error('No interval to drag')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 10 })
  await page.mouse.up()
}

async function changeRegion(page: Page, x: number, y: number, width: number, height: number) {
  if (
    !(await control(page, 'region').getAttribute('open')) &&
    !(await control(page, 'roi').isVisible())
  )
    await control(page, 'region').locator('summary').click()
  for (const [key, v] of Object.entries({ x, y, width, height })) {
    await control(page, key).fill(String(v))
  }
  await control(page, 'roi').locator('button').click()
  await ready(page)
  await expect(control(page, 'region-size')).toHaveText(`${width} × ${height} at (${x}, ${y})`)
}

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([])
  expect(
    (await page.consoleMessages()).filter((m) => m.type() === 'error').map((m) => m.text()),
  ).toEqual([])
})

test('open from the homepage, inspect wood, change the map and replay the exported selection', async ({
  page,
}) => {
  await page.goto('/')
  expect(
    (await page.requests()).some((r) =>
      /spectral-worker|verifier-worker|\/measurements\/v1\//u.test(r.url()),
    ),
  ).toBe(false)
  await page.getByRole('link', { name: 'Raman map', exact: true }).first().click()
  await ready(page)
  expect(new URL(page.url()).pathname).toBe(raman)
  await expect(control(page, 'shape')).toHaveText('75 × 56 × 128')
  await expect(control(page, 'position')).toContainText('(16, 21) · 9.6 µm, 12.6 µm')
  for (const [i, expected] of [203.22366, 148.122583, 1.371996].entries()) {
    expect(Number(await control(page, `out-${i}`).innerText())).toBeCloseTo(
      expected,
      i === 2 ? 5 : 3,
    )
  }
  for (const [key, n] of Object.entries({ peakA: 4, peakB: 4, backgroundA: 6, backgroundB: 6 })) {
    await expect(control(page, `n-${key}`)).toHaveText(String(n))
  }
  const visible = () =>
    control(page, 'map').evaluate((c) => (c instanceof HTMLCanvasElement ? c.toDataURL() : ''))
  const first = await visible()
  expect(first.length).toBeGreaterThan(5000)
  await control(page, 'pin').click()
  await drag(page, control(page, 'handle-peakA'), 44)
  await ready(page)
  await expect(control(page, 'peakA-from')).not.toHaveValue('1084')
  expect(Number(await control(page, 'out-0').innerText())).not.toBeCloseTo(203.22366, 2)
  expect((await visible()) === first).toBe(false)
  await control(page, 'reset').click()
  await ready(page)
  const ratio = control(page, 'out-2')
  await expect(ratio).toHaveText('1.371996')
  await control(page, 'compare').click()
  await control(page, 'cursor').press('ArrowRight')
  await expect(control(page, 'position')).toContainText('(17, 21)')
  await expect(control(page, 'reference')).toContainText('(16, 21)')
  await control(page, 'compare').click()
  await control(page, 'cursor').press('ArrowLeft')
  await expect(control(page, 'reference')).toBeHidden()
  await expect(control(page, 'position')).toContainText('(16, 21)')
  const initial = await control(page, 'peakB-from').inputValue()
  await control(page, 'handle-peakB').press('ArrowLeft')
  await ready(page)
  expect(Number(await control(page, 'peakB-from').inputValue())).toBeLessThan(Number(initial))
  await control(page, 'reset').click()
  await ready(page)
  await control(page, 'run').click()
  await expect(control(page, 'verified')).toContainText('subset replay passed')
  const archive = readZip(await download(page, 'zip'))
  const raw = archive.get('values.npy')
  if (!raw) throw new Error('Missing numerical results')
  const ratioMap = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  // Independent NumPy results from the original, unbinned acquisition.
  for (const [x, y, expected] of [
    [16, 21, 1.371996],
    [38, 28, 1.527216],
    [24, 12, 1.299863],
    [74, 55, 1.306557],
  ] as const)
    expect(ratioMap.getFloat64(128 + 8 * (6 * 75 * 56 + y * 75 + x))).toBeCloseTo(expected, 5)
  expect(archive.get('mask.npy')?.length).toBe(128 + 7 * 75 * 56)
  expect((await download(page, 'png')).subarray(0, 8)).toEqual(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  )
  const json: unknown = JSON.parse((await download(page, 'request')).toString())
  expect(json).toEqual(
    JSON.parse(await readFile('examples/verified-measurements/wood.json', 'utf8')),
  )
  await control(page, 'inspect').click()
  await expect(page.locator('#mv-integrity')).toHaveText('Verified')
  await page.locator('#mv-replay').click()
  await expect(page.locator('#mv-subset')).toHaveText('Verified')
  await page.locator('#mv-original-sample').click()
  await expect(page.locator('#mv-original')).toHaveText('Verified')
  await control(page, 'peakA-from').fill('1085')
  await expect(control(page, 'saved')).toBeHidden()
  await expect(page.locator('#measurement-verifier')).toBeHidden()
})

test('edit inclusive overlapping intervals, reject empty and out-of-range bounds and cancel stale work', async ({
  page,
}) => {
  await page.goto(raman)
  await ready(page)
  await control(page, 'example').selectOption('raman.wdf')
  await ready(page)
  await expect(control(page, 'shape')).toHaveText('3 × 2 × 4')
  await expect(control(page, 'position')).toContainText('(1, 0) · 0 µm, 10 µm')
  await control(page, 'raw').locator('summary').click()
  await expect(control(page, 'raw-data').locator('tr td:last-child')).toHaveText([
    '2',
    '12',
    '22',
    '32',
  ])
  await expect(control(page, 'out-0')).toHaveText('30')
  await expect(control(page, 'out-1')).toHaveText('10')
  await expect(control(page, 'out-2')).toHaveText('3')
  await expect(control(page, 'cost')).toContainText('64 B · 2 reads')
  await control(page, 'raw').locator('summary').click()
  await control(page, 'peakA-from').fill('499')
  await expect(control(page, 'message')).toContainText('between 500 and 610')
  await expect(control(page, 'run')).toBeDisabled()
  await control(page, 'peakA-from').fill('530')
  await control(page, 'peakA-to').fill('557')
  await expect(control(page, 'message')).toContainText('no channel center')
  await control(page, 'reset').click()
  await ready(page)
  await control(page, 'backgroundB-to').fill('610')
  await control(page, 'backgroundB-from').fill('610')
  await expect(control(page, 'out-2')).toHaveText('Invalid')
  await expect(control(page, 'invalid')).toHaveText('4 invalid')
  await expect(control(page, 'how-2')).toHaveText('Zero denominator')
  await control(page, 'product').selectOption('4')
  await expect(control(page, 'invalid')).toHaveText('0 invalid')
  await control(page, 'product').selectOption('6')
  await expect(control(page, 'invalid')).toHaveText('4 invalid')
  await control(page, 'run').click()
  await expect(control(page, 'saved')).toBeVisible()
  const mask = await download(page, 'mask')
  const numeric = await download(page, 'numeric')
  expect([...mask.subarray(-4)]).toEqual([0, 0, 0, 0])
  expect(numeric.readDoubleBE(numeric.length - 8)).toBeNaN()
  await control(page, 'example').selectOption('wood.wdf')
  await ready(page)
  await control(page, 'handle-peakA').evaluate((btn) => {
    for (let i = 0; i < 22; i++)
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: i % 2 ? 'ArrowLeft' : 'ArrowRight' }))
    document.getElementById('sp-stop')?.click()
  })
  await expect(control(page, 'status')).toHaveText('Cancelled')
  await expect(control(page, 'run')).toBeDisabled()
  await control(page, 'reset').click()
  await ready(page)
  await expect(control(page, 'out-2')).toHaveText('1.371996')
  await control(page, 'run').evaluate((btn) => {
    if (btn instanceof HTMLButtonElement) btn.click()
    document.getElementById('sp-stop')?.click()
  })
  await expect(control(page, 'status')).toHaveText('Cancelled')
  await expect(control(page, 'saved')).toBeHidden()
  await control(page, 'run').click()
  await expect(control(page, 'saved')).toBeVisible()
  await control(page, 'example').selectOption('raman.wdf')
  await ready(page)
  await expect(control(page, 'saved')).toBeHidden()
  await expect(control(page, 'out-2')).toHaveText('3')
})

test('stay offline while switching samples, inspecting local grids and recovering from refusal', async ({
  page,
  context,
}) => {
  await page.goto(raman)
  await ready(page)
  await page.waitForLoadState('networkidle')
  const loaded = (await page.requests()).map((r) => r.url())
  expect(loaded.some((url) => /\/(?:sentinel|bcf|conversion-worker)-[^/]+\.js$/u.test(url))).toBe(
    false,
  )
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.url().startsWith('http')) requests.push(r.url())
  })
  await context.setOffline(true)
  await control(page, 'example').evaluate((select) => {
    if (!(select instanceof HTMLSelectElement)) throw new Error('Missing example selector')
    select.add(new Option('Wrong instrument', 'bcf-map.bcf'))
    select.value = 'bcf-map.bcf'
    select.dispatchEvent(new Event('change'))
  })
  await expect(control(page, 'original')).toHaveAttribute('href', '/measurements/v1/wood.wdf')
  await control(page, 'example').selectOption('raman.wdf')
  await ready(page)
  await expect(control(page, 'original')).toHaveAttribute('href', '/measurements/v1/raman.wdf')
  const upload = async (bytes: Uint8Array) => {
    await control(page, 'file').setInputFiles({
      name: 'private experiment.wdf',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(bytes),
    })
  }
  await upload(new Uint8Array(30))
  await expect(control(page, 'message')).toContainText('supported WDF')
  await expect(control(page, 'message')).not.toContainText('private')
  await control(page, 'retry').click()
  await expect(control(page, 'message')).toBeVisible()
  await control(page, 'restore').click()
  await ready(page)
  await control(page, 'file').setInputFiles(tiny)
  await ready(page)
  await expect(control(page, 'embed')).not.toBeChecked()
  await expect(control(page, 'original')).toBeHidden()
  expect(await control(page, 'original').getAttribute('href')).toBeNull()
  await control(page, 'run').click()
  await expect(control(page, 'verified')).toHaveText('Integrity passed · reference only')
  expect(readZip(await download(page, 'zip')).has('samples.npy')).toBe(false)
  for (const fast of ['x', 'y'] as const) {
    const { bytes, shiftOffset, dataOffset } = wdfMap(5, 4, 12, fast)
    await upload(bytes)
    await ready(page)
    await changeRegion(page, 1, 1, 3, 2)
    await control(page, 'cursor').press('ArrowRight')
    await expect(control(page, 'position')).toContainText('(2, 1)')
    await control(page, 'raw').locator('summary').click()
    await expect(control(page, 'raw-data').locator('tr:first-child td:last-child')).toHaveText(
      '258',
    )
    await control(page, 'full').click()
    await ready(page)
    await changeRegion(page, 4, 3, 1, 1)
    await expect(control(page, 'raw-data').locator('tr:first-child td:last-child')).toHaveText(
      '772',
    )
    await changeRegion(page, 0, 0, 1, 1)
    await expect(control(page, 'raw-data').locator('tr:last-child td:last-child')).toHaveText('11')
    const view = new DataView(bytes.buffer)
    view.setFloat32(dataOffset, Number.NaN, true)
    await upload(bytes)
    await ready(page)
    await expect(control(page, 'out-0')).toHaveText('Invalid')
    await expect(control(page, 'invalid')).toHaveText('1 invalid')
    view.setUint32(shiftOffset - 4, 0, true)
    await upload(bytes)
    await expect(control(page, 'status')).toContainText('Raw channels only')
    await expect(control(page, 'windows')).toBeHidden()
    await expect(control(page, 'run')).toBeHidden()
    await control(page, 'raw-x').fill('4')
    await control(page, 'raw-y').fill('3')
    await control(page, 'raw-position').locator('button').click()
    await expect(control(page, 'raw-data').locator('tr:first-child td:last-child')).toHaveText(
      '772',
    )
  }
  expect(requests).toEqual([])
})

test('drag a rectangular selection, move through all products, and read the map on a phone', async ({
  page,
}) => {
  await page.goto(raman)
  await ready(page)
  const cursor = control(page, 'cursor')
  await cursor.scrollIntoViewIfNeeded()
  const box = await cursor.boundingBox()
  if (!box) throw new Error('No cursor overlay')
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.22)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.64, box.y + box.height * 0.48, { steps: 8 })
  await page.mouse.up()
  await ready(page)
  const [w, h] = await control(page, 'region-size')
    .innerText()
    .then((text) => text.split(' at ')[0]?.split(' × ').map(Number) ?? [])
  expect(w).toBeGreaterThan(15)
  expect(h).toBeGreaterThan(6)
  expect(w).not.toEqual(h)
  expect(w).toBeLessThan(75)
  await page.setViewportSize({ width: 390, height: 844 })
  for (let i = 0; i < 7; i++) {
    await control(page, 'product').selectOption(String(i))
    await expect(control(page, 'map')).toHaveAttribute('aria-label', /Range/u)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  for (const key of ['peakA', 'backgroundA', 'peakB', 'backgroundB']) {
    await control(page, `handle-${key}`).press('ArrowRight')
    await ready(page)
    const input = control(page, `${key}-from`)
    expect(await input.evaluate((field) => field.clientWidth)).toBeGreaterThan(136)
  }
  await control(page, 'peakA-from').fill('10')
  await expect(page.locator('#sp-windows + #sp-notice')).toContainText('between')
  await control(page, 'reset').click()
  await ready(page)
  await expect(control(page, 'notice')).toBeHidden()
})

test('measure spatial EDS counts and recover from a partial map and absent energy calibration', async ({
  page,
}) => {
  await page.goto('/scientific/eds/')
  await ready(page)
  await expect(control(page, 'info')).toContainText('Spatial events 70,261 · Stored total 70,261')
  await expect(control(page, 'out-2')).toHaveText('0.6')
  await control(page, 'example').selectOption('partial.bcf')
  await expect(control(page, 'notice')).toContainText('BCF maps require complete rows')
  await expect(control(page, 'origin')).toContainText('SpectrumData0')
  await expect(control(page, 'display')).toBeHidden()
  await expect(control(page, 'run')).toBeDisabled()
  await control(page, 'example').selectOption('raw.bcf')
  await expect(control(page, 'message')).toContainText('no keV calibration')
  await expect(control(page, 'raw-data').locator('tr td:last-child')).toHaveText([
    '7',
    '1',
    '10',
    '0',
  ])
  await expect(control(page, 'windows')).toBeHidden()
  await control(page, 'restore').click()
  await ready(page)
  await expect(control(page, 'out-2')).toHaveText('0.6')
  await control(page, 'run').click()
  await expect(control(page, 'saved')).toBeVisible()
  await control(page, 'inspect').click()
  await expect(page.locator('#mv-integrity')).toHaveText('Verified')
  await page.locator('#mv-replay').click()
  await expect(page.locator('#mv-subset')).toHaveText('Verified')
})
