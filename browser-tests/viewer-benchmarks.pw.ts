import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { type Browser, expect, test } from '@playwright/test'

import type {
  ViewerBenchmarkProfile,
  ViewerBenchmarkReport,
  ViewerBenchmarkRunOptions,
  ViewerBrowser,
  ViewerCacheMode,
  ViewerFamily,
  ViewerLatencyProfile,
} from '../benchmark/viewers/types.ts'

const profileFromEnvironment = (): ViewerBenchmarkProfile => {
  const value = process.env.PUREJSIMAGE_VIEWER_PROFILE
  if (value === 'ome-tiff' || value === 'volumes' || value === 'cog') return value
  return 'smoke'
}

const latencyProfileFromEnvironment = (): ViewerLatencyProfile => {
  const value = Number(process.env.PUREJSIMAGE_VIEWER_LATENCY_MS ?? '0')
  if (value === 0 || value === 5 || value === 25 || value === 100) return value
  throw new Error(
    `PUREJSIMAGE_VIEWER_LATENCY_MS must be one of 0, 5, 25, or 100; received ${value}`,
  )
}

const cacheModeFromEnvironment = (): ViewerCacheMode => {
  const value = process.env.PUREJSIMAGE_VIEWER_CACHE_MODE ?? 'immutable'
  if (value === 'no-store' || value === 'revalidate' || value === 'immutable') return value
  throw new Error(
    `PUREJSIMAGE_VIEWER_CACHE_MODE must be no-store, revalidate, or immutable; received ${value}`,
  )
}

const throughputFromEnvironment = (): number | null => {
  const raw = process.env.PUREJSIMAGE_VIEWER_THROUGHPUT_BPS
  if (raw === undefined || raw.length === 0) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`PUREJSIMAGE_VIEWER_THROUGHPUT_BPS must be positive; received ${raw}`)
  }
  return value
}

const browserFromProject = (name: string): ViewerBrowser => {
  if (name === 'firefox') return 'firefox'
  if (name === 'webkit') return 'webkit'
  return 'chromium'
}

const markdown = (report: ViewerBenchmarkReport): string => {
  const lines = [
    `# Scientific viewer benchmark (${report.scope}, ${report.browser}, ${report.phase})`,
    '',
    `Generated: ${report.generatedAt}`,
    '',
    `Latency profile: ${report.latencyProfileMilliseconds} ms`,
    `Cache profile: ${report.cacheMode}`,
    `Throughput profile: ${report.throughputBytesPerSecond === null ? 'unlimited' : `${report.throughputBytesPerSecond} bytes/s`}`,
    '',
    report.notes.map((note) => `- ${note}`).join('\n'),
    '',
    '| Engine | Workload | Status | Requests | Returned bytes | First visible (ms) | Stable viewport (ms) |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: |',
  ]
  for (const sample of report.samples) {
    lines.push(
      `| ${sample.engine.id} | ${sample.workload.id} | ${sample.status}${sample.statusReason === null ? '' : ` (${sample.statusReason})`} | ${sample.data.requests} | ${sample.data.returnedBytes} | ${sample.latency.firstVisiblePixelsMilliseconds ?? '-'} | ${sample.latency.stableCompletedViewportMilliseconds ?? '-'} |`,
    )
  }
  return `${lines.join('\n')}\n`
}

const writeReport = async (
  report: ViewerBenchmarkReport,
  profile: ViewerBenchmarkProfile,
  browser: ViewerBrowser,
): Promise<void> => {
  const directory = resolve(process.env.PUREJSIMAGE_VIEWER_RESULTS ?? 'benchmark/viewers/results')
  await mkdir(directory, { recursive: true })
  const profileSuffix =
    report.cacheMode === 'immutable' && report.throughputBytesPerSecond === null
      ? ''
      : `-${report.cacheMode}-${report.throughputBytesPerSecond === null ? 'unlimited' : `${report.throughputBytesPerSecond}bps`}`
  const prefix = `viewer-${profile}-${report.scope}-${browser}-${report.phase}-${report.latencyProfileMilliseconds}ms${profileSuffix}`
  const stamp = report.generatedAt.replaceAll(/[:.]/gu, '-')
  await writeFile(
    resolve(directory, `${prefix}-${stamp}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
  )
  await writeFile(resolve(directory, `${prefix}-${stamp}.md`), markdown(report))
}

const familyReport = (report: ViewerBenchmarkReport, scope: ViewerFamily): ViewerBenchmarkReport =>
  Object.freeze({
    ...report,
    scope,
    engines: Object.freeze(report.engines.filter((engine) => engine.family === scope)),
    workloads: Object.freeze(report.workloads.filter((workload) => workload.family === scope)),
    samples: Object.freeze(report.samples.filter((sample) => sample.engine.family === scope)),
  })

const runInContext = async (
  browser: Browser,
  baseURL: string,
  options: ViewerBenchmarkRunOptions,
): Promise<ViewerBenchmarkReport> => {
  const context = await browser.newContext({ baseURL })
  try {
    const page = await context.newPage()
    page.on('console', (message) => console.log(`[viewer:${message.type()}] ${message.text()}`))
    page.on('pageerror', (error) => console.log(`[viewer:pageerror] ${error.message}`))
    page.on('crash', () => console.log('[viewer:crash] page crashed'))
    await page.goto('/')
    await page.waitForFunction(() => typeof window.pureJsImageViewerBenchmark?.run === 'function')
    const report = await page.evaluate(
      async (runOptions) => window.pureJsImageViewerBenchmark.run(runOptions),
      options,
    )
    return report
  } finally {
    await context.close()
  }
}

test('scientific viewer benchmark lane records cold and warm reports', async ({
  browser,
}, testInfo) => {
  const profile = profileFromEnvironment()
  const browserName = browserFromProject(testInfo.project.name)
  const latencyProfileMilliseconds = latencyProfileFromEnvironment()
  const cacheMode = cacheModeFromEnvironment()
  const throughputBytesPerSecond = throughputFromEnvironment()
  const baseURL = `http://127.0.0.1:${Number(process.env.PUREJSIMAGE_VIEWER_PORT ?? '4174')}`
  const cold = await runInContext(browser, baseURL, {
    profile,
    phase: 'cold',
    latencyProfileMilliseconds,
    cacheMode,
    throughputBytesPerSecond,
    browser: browserName,
  })
  const warm = await runInContext(browser, baseURL, {
    profile,
    phase: 'warm',
    latencyProfileMilliseconds,
    cacheMode,
    throughputBytesPerSecond,
    browser: browserName,
  })
  const scopes = new Set<ViewerFamily>()
  for (const sample of cold.samples) scopes.add(sample.engine.family)
  for (const scope of scopes) {
    await writeReport(familyReport(cold, scope), profile, browserName)
    await writeReport(familyReport(warm, scope), profile, browserName)
  }
  for (const report of [cold, warm]) {
    expect(report.schemaVersion).toBe(2)
    expect(report.fixtureManifestHash).toMatch(/^[a-f0-9]{64}$/u)
    expect(report.samples.length).toBeGreaterThan(0)
    for (const sample of report.samples) {
      if (sample.status === 'supported' && sample.workload.layer !== 'loader-only') {
        expect(
          sample.correctness?.passed,
          `${sample.engine.id}/${sample.workload.id} failed correctness`,
        ).toBe(true)
      }
      expect(sample.status).not.toBe('invalid-output')
    }
  }
})

test('Viv renders a CZI mosaic from a virtual OME-Zarr store', async ({ page, browserName }) => {
  test.skip(
    browserName !== 'chromium' || profileFromEnvironment() !== 'smoke',
    'Run the WebGL example in the Chromium smoke lane.',
  )
  await page.goto('/virtual-ome-zarr')
  await page
    .locator('input[type=file]')
    .setInputFiles('tests/fixtures/scientific-containers/mosaic.czi')
  await expect(page.locator('output')).toContainText('Zeiss CZI · 5 × 2 · first tile 1 to 10')
  const firstView = page.locator('#first-view')
  await expect(firstView).toHaveText(/^\d+ B · \d+\.\d ms$/u)
  const initial = await firstView.innerText()
  const bytes = Number.parseInt(initial, 10)
  expect(bytes).toBeGreaterThan(20)
  await expect(page.locator('output')).toContainText(`${bytes} bytes read`)
  // The edge tile has ten uint16 samples, regardless of Zarr chunk padding.
  await expect(page.locator('#peak-cache')).toHaveText('20 B')
  await page.getByRole('button', { name: 'Measure warm pan' }).click()
  await expect(page.locator('#warm-pan')).toHaveText(/^\d+\.\d ms$/u)
  await expect(firstView).toHaveText(initial)
  await expect(page.locator('output')).toContainText(`${bytes} bytes read`)
  await expect(page.locator('#cancelled')).toHaveText('0')
  const { default: sharp } = await import('sharp')
  await expect
    .poll(
      async () => {
        const screenshot = await page.locator('canvas').screenshot()
        const { data, info } = await sharp(screenshot)
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
        // Sample the center of every displayed pixel, excluding the letterbox bars.
        let previous = -1
        for (const y of [168, 312]) {
          for (const x of [72, 216, 360, 504, 648]) {
            const offset = (y * info.width + x) * 3
            const intensity = data[offset] ?? -1
            if (
              intensity <= previous ||
              data[offset + 1] !== intensity ||
              data[offset + 2] !== intensity
            )
              return false
            previous = intensity
          }
        }
        return previous > 245
      },
      { timeout: 15000 },
    )
    .toBe(true)
})

test('Viv counts cancelled source reads and reopens the same file', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium' || profileFromEnvironment() !== 'smoke',
    'Run the WebGL example in the Chromium smoke lane.',
  )
  await page.goto('/virtual-ome-zarr')
  // Hold a single local read open until after cancellation, independent of disk speed.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function () {
      Blob.prototype.arrayBuffer = read
      document.documentElement.dataset.readPending = 'true'
      await new Promise<void>((resolve) =>
        window.addEventListener('finish-test-read', () => resolve(), { once: true }),
      )
      return read.call(this)
    }
  })
  const input = page.locator('input[type=file]')
  const path = 'tests/fixtures/scientific-containers/mosaic.czi'
  await input.setInputFiles(path)
  await expect(page.locator('html')).toHaveAttribute('data-read-pending', 'true')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('finish-test-read')))
  await expect(page.locator('#cancelled')).toHaveText('1')
  await expect(page.locator('#first-view')).toHaveText('—')
  await expect(page.locator('output')).toContainText('Cancelled')
  await expect(page.locator('#pan')).toBeDisabled()
  await input.setInputFiles(path)
  await expect(page.locator('output')).toContainText('Zeiss CZI · 5 × 2')
  await expect(page.locator('#cancelled')).toHaveText('0')
  await expect(page.locator('#pan')).toBeEnabled()
})
