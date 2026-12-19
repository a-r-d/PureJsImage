import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { expect, type Page, type TestInfo, test } from '@playwright/test'
import { readZip, storeZip } from '../../docs-astro/src/scripts/measurements/archive.ts'

const route = '/scientific/reproducibility/'
const golden = resolve('tests/fixtures/measurement-v1')
const acquisitions = resolve('tests/fixtures/scientific-containers')

async function upload(page: Page, folder: string, except?: string) {
  const path = resolve(golden, folder)
  const files = (await readdir(path)).filter((name) => name !== except)
  await page.locator('#mv-input').setInputFiles(files.map((name) => join(path, name)))
}

async function verified(page: Page, mode: 'integrity' | 'subset' | 'original') {
  await expect(page.locator(`#mv-${mode}`)).toHaveText('Verified')
}

async function openCliResult(
  page: Page,
  info: TestInfo,
  reader: 'wdf' | 'envi',
  input: string,
  recipe: string,
) {
  const name = basename(recipe, '.json')
  const plan = info.outputPath(`${name}-plan.json`)
  const result = info.outputPath(`${name} result`)
  const cli = resolve('dist/analysis/measurements/cli.js')
  const source = ['--reader', reader, '--input', input]
  await writeFile(
    plan,
    execFileSync(process.execPath, [cli, 'plan', ...source, '--request', recipe], {
      stdio: 'pipe',
    }),
  )
  execFileSync(
    process.execPath,
    [cli, 'run', ...source, '--plan', plan, '--output', result, '--embed-subset'],
    { stdio: 'pipe' },
  )
  await upload(page, result)
  await verified(page, 'integrity')
}

async function choose(page: Page, name: string) {
  const control = page.getByRole('button', { name, exact: true })
  await control.click()
  await expect(control).toHaveAttribute('aria-pressed', 'true')
  await verified(page, 'integrity')
}

test.beforeEach(async ({ page }) => {
  await page.goto(route)
  await verified(page, 'integrity')
})

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([])
  const errors = (await page.consoleMessages()).filter((entry) => entry.type() === 'error')
  expect(errors.map((entry) => entry.text())).toEqual([])
})

test('switch examples offline and verify a local result without sending a request', async ({
  page,
  context,
}) => {
  await page.locator('#mv-original-sample').click()
  await verified(page, 'original')
  await page.waitForLoadState('networkidle')
  const activity: string[] = []
  const earlier = await page.requests()
  const loaded = new Set<string>()
  const cancelled: string[] = []
  for (const req of earlier) {
    if (!/^https?:/u.test(req.url())) continue
    expect(new URL(req.url()).origin).toBe(new URL(page.url()).origin)
    const response = await req.response()
    if (req.failure()) cancelled.push(req.url())
    else if (response) {
      expect(response.status(), req.url()).toBeLessThan(400)
      loaded.add(req.url())
    }
  }
  // A speculative picture fallback may be cancelled and fetched again by the footer.
  expect(cancelled.filter((url) => !loaded.has(url))).toEqual([])
  page.on('request', (req) => {
    if (/^https?:/u.test(req.url())) activity.push(req.url())
  })
  await context.setOffline(true)
  await choose(page, 'Reference only')
  await expect(page.locator('#mv-subset')).toHaveText('Unavailable')
  await page.locator('#mv-original-sample').click()
  await verified(page, 'original')
  await choose(page, 'Changed sample')
  await page.locator('#mv-replay').click()
  await expect(page.locator('#mv-subset')).toHaveText('Failed')
  await upload(page, 'raman-embedded')
  await verified(page, 'integrity')
  await page.locator('#mv-replay').click()
  await verified(page, 'subset')
  expect(activity).toEqual([])
})

test('cancel a pending example, then reopen without accepting a stale result', async ({ page }) => {
  await page.route('**/measurements/v1/raman-embedded.zip', async (route) => {
    await page.locator('#mv-cancel').click()
    await route.continue()
  })
  await page.reload()
  await expect(page.locator('#mv-message')).toContainText('Cancelled')
  await expect(page.locator('#mv-result')).toBeHidden()
  await expect(page.locator('#mv-integrity')).toHaveText('Unchecked')
  await page.locator('#mv-retry').click()
  await verified(page, 'integrity')
  await expect(page.locator('#mv-roi')).toHaveText('ROI 2 × 2 from (1, 0)')
  await page.locator('#mv-replay').click()
  await verified(page, 'subset')
})

test('inspect a saved pixel and run only the requested checks', async ({ page }) => {
  await expect(page.locator('#mv-subset')).toHaveText('Unchecked')
  await expect(page.locator('#mv-original')).toHaveText('Unchecked')
  await expect(page.locator('#mv-roi')).toHaveText('ROI 2 × 2 from (1, 0)')
  await expect(page.locator('#mv-products tr:last-child td')).toHaveText(['Ratio', '3', '1'])
  await expect(page.locator('#mv-samples')).toContainText('2, 12, 22, 32')
  await expect(page.locator('#mv-math')).toContainText('34 − 2 × 2 = 30')
  await expect(page.locator('#mv-math')).toContainText('30 ÷ 10 = 3')
  await expect
    .poll(() =>
      page
        .locator('#mv-image')
        .evaluate((node) => node instanceof HTMLImageElement && node.naturalWidth),
    )
    .toBe(2)
  await page.locator('#mv-map').click({ position: { x: 10, y: 10 } })
  await page.locator('#mv-map').press('Enter')
  await expect(page.locator('#mv-x')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Tab')
  await expect(page.locator('#mv-point-label')).toContainText('(2, 0)')
  await page.locator('#mv-y').fill('1')
  await page.locator('#mv-y').press('Tab')
  await expect(page.locator('#mv-point-label')).toContainText('(2, 1)')
  await page.locator('#mv-evidence summary').filter({ hasText: 'Recipe' }).click()
  await expect(page.locator('#mv-centers')).toContainText('cm⁻¹')
  await expect(page.locator('#mv-recipe')).toContainText('525 to 575')
  await page.locator('#mv-evidence summary').filter({ hasText: 'Source identity' }).click()
  await expect(page.locator('#mv-provenance')).toContainText('920 bytes')
  await expect(page.locator('#mv-provenance')).toContainText('Provider')
  await expect(page.locator('#mv-cost')).toContainText('logical source bytes')
  await page.locator('#mv-files-label').click()
  await expect(page.locator('#mv-manifest')).toContainText('mask.npy')
  await expect(page.locator('#mv-manifest')).toContainText('SHA-256')
  await page.locator('#mv-replay').click()
  await verified(page, 'subset')
  await expect(page.locator('#mv-original')).toHaveText('Unchecked')
  await page.locator('#mv-original-sample').click()
  await verified(page, 'original')
  await page.locator('#mv-again').click()
  await verified(page, 'integrity')
  await expect(page.locator('#mv-original')).toHaveText('Unchecked')
  await expect(page.locator('#mv-subset')).toHaveText('Unchecked')
})

test('download, reopen, drop and diagnose a changed count on a narrow screen', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page
    .locator('#measurement-verifier summary')
    .filter({ hasText: 'Download the examples' })
    .click()
  for (const file of [
    'raman-embedded.zip',
    'raman-reference.zip',
    'raman-mismatch.zip',
    'raman.wdf',
    'verify-raman.py',
  ]) {
    const pending = page.waitForEvent('download')
    await page.locator(`#measurement-verifier a[download][href$="${file}"]`).click()
    const result = await pending
    expect(result.suggestedFilename()).toBe(file)
    await result.saveAs(info.outputPath(file))
  }
  await page.reload()
  await verified(page, 'integrity')
  const chooseFiles = page.waitForEvent('filechooser')
  await page.locator('#mv-choose').click()
  await (await chooseFiles).setFiles(info.outputPath('raman-reference.zip'))
  await expect(page.locator('#mv-subset')).toHaveText('Unavailable')
  await expect(page.locator('#mv-replay')).toBeDisabled()
  await expect(page.locator('#mv-subset-hint')).toContainText('No samples')
  await page.locator('#mv-original-input').setInputFiles(info.outputPath('raman.wdf'))
  await verified(page, 'original')
  const archive = await readFile(info.outputPath('raman-mismatch.zip'))
  const drag = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)], 'private.zip'))
    return transfer
  }, Array.from(archive))
  await page.locator('#mv-drop').dispatchEvent('drop', { dataTransfer: drag })
  await drag.dispose()
  await expect(page.locator('#mv-replay')).toBeEnabled()
  await verified(page, 'integrity')
  await page.locator('#mv-replay').click()
  await expect(page.locator('#mv-subset')).toHaveText('Failed')
  await expect(page.locator('#mv-message')).toContainText('First difference at (1, 0) in meanA')
  await expect(page.locator('#mv-message')).toContainText('Saved 2, recomputed 3')
  await page.locator('#mv-original-sample').click()
  await expect(page.locator('#mv-original')).toHaveText('Failed')
  await expect(page.locator('#mv-message')).toContainText('channel 0')
  await expect(page.locator('#mv-message')).toContainText('Saved 3, recomputed 2')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.locator('#mv-input').setInputFiles(info.outputPath('raman-embedded.zip'))
  await verified(page, 'integrity')
  await page.locator('#mv-replay').click()
  await verified(page, 'subset')
})

test('missing mask, unsupported version and changed calibration keep distinct outcomes', async ({
  page,
}) => {
  await upload(page, 'raman-embedded', 'mask.npy')
  await expect(page.locator('#mv-integrity')).toHaveText('Incomplete')
  await expect(page.locator('#mv-message')).toContainText('mask.npy')
  await expect(page.locator('#mv-result')).toBeHidden()
  await expect(page.locator('#mv-replay')).toBeDisabled()
  const sample = await page.request.get('/measurements/v1/raman-embedded.zip')
  const files = readZip(await sample.body())
  const manifest = Buffer.from(files.get('measurement.json') ?? [])
  const receipt = Buffer.from(files.get('complete.json') ?? [])
  const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const updated = Buffer.from(
    manifest.toString().replace(/"schemaVersion":1\}$/u, '"schemaVersion":2}'),
  )
  expect(digest(updated)).not.toBe(digest(manifest))
  files.set('measurement.json', updated)
  files.set(
    'complete.json',
    Buffer.from(receipt.toString().replace(digest(manifest), digest(updated))),
  )
  await page.locator('#mv-input').setInputFiles({
    name: 'private.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(storeZip(files)),
  })
  await expect(page.locator('#mv-integrity')).toHaveText('Unsupported version')
  await choose(page, 'Embedded samples')
  for (const [block, relativeOffset, value, detail] of [
    ['DATA', 16, 87, 'identity mismatch'],
    ['XLST', 28, 526, 'calibration'],
  ] as const) {
    const source = await readFile(join(acquisitions, 'raman.wdf'))
    const offset = source.indexOf(block)
    expect(offset).toBeGreaterThan(0)
    source.writeFloatLE(value, offset + relativeOffset)
    await page
      .locator('#mv-original-input')
      .setInputFiles({ name: 'private.wdf', mimeType: 'application/octet-stream', buffer: source })
    await expect(page.locator('#mv-original')).toHaveText('Failed')
    await expect(page.locator('#mv-message')).toContainText(detail)
    await expect(page.locator('#measurement-verifier')).not.toContainText('private.')
    await verified(page, 'integrity')
  }
  await page.locator('#mv-original-sample').click()
  await verified(page, 'original')
})

test('open historical CLI files for EDS, NDVI and a reference-only Raman result', async ({
  page,
}) => {
  await upload(page, 'eds-embedded')
  await expect(page.locator('#mv-result-name')).toContainText('6 valid')
  await page.locator('#mv-replay').click()
  await verified(page, 'subset')
  await page.getByRole('button', { name: 'Use example BCF' }).click()
  await verified(page, 'original')
  await page.locator('#mv-original-input').setInputFiles(join(acquisitions, 'bcf-map.bcf'))
  await verified(page, 'original')
  await upload(page, 'ndvi-embedded')
  await expect(page.locator('#mv-result-name')).toContainText('NDVI · 4 valid · 11 invalid')
  await page.locator('#mv-replay').click()
  await verified(page, 'subset')
  const folder = page.locator('#mv-folder')
  if (await folder.isVisible()) {
    await page.locator('#mv-original-input').setInputFiles(resolve('tests/fixtures/optical'))
    await verified(page, 'original')
    await page.locator('#mv-directory').setInputFiles(join(golden, 'raman-reference'))
  } else await upload(page, 'raman-reference')
  await expect(page.locator('#mv-subset')).toHaveText('Unavailable')
  await expect(page.locator('#mv-original')).toHaveText('Unchecked')
  await expect(page.locator('#mv-samples')).toContainText('no native samples')
  await page.locator('#mv-original-sample').click()
  await verified(page, 'original')
})

test('inspect all wood channels and offer an example original only for matching content', async ({
  page,
}, info) => {
  // Use a fresh CLI directory each time. A name alone never identifies an original.
  async function openWdf(input: string, example: 'wood' | 'raman') {
    const recipe = resolve('examples/verified-measurements', `${example}.json`)
    await openCliResult(page, info, 'wdf', input, recipe)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await openWdf(resolve('docs-astro/public/measurements/v1/wood.wdf'), 'wood')
  await expect(page.locator('#mv-result-name')).toContainText('4,200 valid')
  await page.locator('#mv-evidence summary').filter({ hasText: 'Recipe' }).click()
  await expect(page.locator('#mv-native tr')).toHaveCount(16)
  await page.getByRole('button', { name: 'Next channels' }).click()
  await expect(page.locator('#mv-centers')).toContainText('17 to 20 of 20')
  await expect(page.locator('#mv-native tr')).toHaveCount(4)
  await expect(page.locator('#mv-next')).toBeDisabled()
  await page.locator('#mv-map').click({ position: { x: 100, y: 100 } })
  await expect(page.locator('#mv-centers')).not.toContainText('at (0, 0)')
  await expect(page.locator('#mv-native tr')).toHaveCount(4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('button', { name: 'Previous channels' }).click()
  await expect(page.locator('#mv-previous')).toBeDisabled()
  await page.getByRole('button', { name: 'Use wood WDF' }).click()
  await verified(page, 'original')
  const local = info.outputPath('raman.wdf')
  const changed = await readFile(join(acquisitions, 'raman.wdf'))
  changed.writeFloatLE(87, changed.indexOf('DATA') + 16)
  await writeFile(local, changed)
  await openWdf(local, 'raman')
  await expect(page.locator('#mv-original-sample')).toBeHidden()
  await page.locator('#mv-original-input').setInputFiles(local)
  await verified(page, 'original')
})

test('replay a calibrated ENVI CLI result from its original pair or nested folder', async ({
  page,
  context,
}, info) => {
  const source = info.outputPath('private source')
  const pair = join(source, 'nested scan')
  const header = join(pair, 'signal.hdr')
  const binary = join(pair, 'signal.bin')
  const recipe = info.outputPath('envi.json')
  const archive = await page.request.get('/measurements/v1/envi.zip')
  const request = await page.request.get('/measurements/v1/envi.json')
  expect(archive.ok() && request.ok()).toBe(true)
  const files = readZip(await archive.body())
  expect([...files.keys()].sort()).toEqual(['signal.bin', 'signal.hdr'])
  await mkdir(pair, { recursive: true })
  for (const [name, bytes] of files) await writeFile(join(pair, name), bytes)
  await writeFile(recipe, await request.body())
  await openCliResult(page, info, 'envi', header, recipe)
  await expect(page.locator('#mv-result-name')).toHaveText('Ratio · 33 valid · 2 invalid')
  await expect(page.locator('#mv-mask-note')).toContainText('-32768')
  await expect(page.locator('#mv-math')).toContainText('-858 − 3 × (-300) = 42')
  await expect(page.locator('#mv-math')).toContainText('42 ÷ 9')
  await expect(page.locator('#mv-original-sample')).toBeHidden()
  for (const bytes of files.values())
    await expect(page.locator('#mv-provenance')).toContainText(
      createHash('sha256').update(bytes).digest('hex'),
    )
  await page.locator('#mv-replay').click()
  await verified(page, 'subset')
  await page.locator('#mv-evidence summary').filter({ hasText: 'Recipe' }).click()
  await expect(page.locator('#mv-centers')).toContainText('centers in nm')
  await expect(page.locator('#mv-native tr')).toHaveCount(8)
  await page.locator('#mv-x').fill('5')
  await page.locator('#mv-x').press('Tab')
  await expect(page.locator('#mv-point-label')).toContainText('(5, 0)')
  await page.locator('#mv-y').fill('2')
  await page.locator('#mv-y').press('Tab')
  await expect(page.locator('#mv-native')).toContainText('-32768 (missing)')
  await expect(page.locator('#mv-products tr:last-child td')).toHaveText(['Ratio', 'Invalid', '0'])

  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Choose ENVI pair' }).click()
  await (await picker).setFiles([binary, header])
  await verified(page, 'original')
  // The reader is loaded. All remaining checks must be local to this tab.
  await context.setOffline(true)
  const original = page.locator('#mv-original-input')
  await original.setInputFiles(header)
  await expect(page.locator('#mv-original')).toHaveText('Incomplete')
  await expect(page.locator('#mv-message')).toContainText('Missing binary companion')
  await original.setInputFiles(binary)
  await expect(page.locator('#mv-message')).toContainText('exactly one ENVI .hdr')
  const second = join(source, 'signal.raw')
  await writeFile(second, await readFile(binary))
  await original.setInputFiles([header, binary, second])
  await expect(page.locator('#mv-message')).toContainText('Multiple ENVI companions')
  const changed = await readFile(binary)
  changed.writeInt16LE(15, 3)
  const other = join(source, 'signal.bin')
  await writeFile(other, changed)
  await original.setInputFiles([header, other])
  await expect(page.locator('#mv-original')).toHaveText('Failed')
  await expect(page.locator('#mv-message')).toContainText('identity mismatch')
  const calibration = await readFile(header, 'utf8')
  const otherHeader = info.outputPath('signal.hdr')
  await writeFile(otherHeader, calibration.replace('410.25', '410.50'))
  await original.setInputFiles([otherHeader, binary])
  await expect(page.locator('#mv-message')).toContainText('Check the calibration')
  await writeFile(otherHeader, calibration.replace('wavelength units = nm', ''))
  await original.setInputFiles([otherHeader, binary])
  await expect(page.locator('#mv-original')).toHaveText('Unavailable')
  await expect(page.locator('#mv-message')).toContainText('explicit nm units')
  await expect(page.locator('#measurement-verifier')).not.toContainText('private source')
  await verified(page, 'integrity')
  await verified(page, 'subset')
  // Only the matching sibling in the nested directory is the original.
  if (await page.locator('#mv-envi-folder').isVisible()) {
    const folder = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Choose ENVI folder' }).click()
    await (await folder).setFiles(source)
  } else await original.setInputFiles([header, binary])
  await verified(page, 'original')
})
