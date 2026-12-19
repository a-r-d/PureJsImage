import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

const run = promisify(execFile)
const cases: { name: string; kind: 'wdf' | 'bcf' | 'sentinel2'; path: string }[] = [
  { name: 'raman', kind: 'wdf', path: 'tests/fixtures/scientific-containers/raman.wdf' },
  { name: 'eds', kind: 'bcf', path: 'tests/fixtures/scientific-containers/bcf-map.bcf' },
  { name: 'ndvi', kind: 'sentinel2', path: 'tests/fixtures/optical/MTD_MSIL2A.xml' },
]
const sentinel = process.env.PUREJSIMAGE_SENTINEL_SAFE
if (sentinel) {
  cases.push({ name: 't10seg', kind: 'sentinel2', path: sentinel })
  cases.push({ name: 't10seg-water', kind: 'sentinel2', path: sentinel })
}
const streamline = process.env.PUREJSIMAGE_STREAMLINE_WDF
if (streamline) cases.push({ name: 'streamline', kind: 'wdf', path: streamline })
const bruker = process.env.PUREJSIMAGE_BRUKER_BCF
if (bruker) cases.push({ name: 'bruker', kind: 'bcf', path: bruker })

for (const item of cases) {
  test(`browser ${item.name} selection replays byte-for-byte in the Node CLI`, async ({ page }) => {
    const bundle = await build({
      entryPoints: ['examples/verified-measurements/index.ts'],
      tsconfigRaw: {},
      platform: 'browser',
      format: 'esm',
      bundle: true,
      write: false,
    })
    const body = bundle.outputFiles[0]?.text
    if (!body) throw new Error('No portable example bundle')
    const input = await readFile(item.path)
    const companions: string[] = []
    if (item.kind === 'sentinel2') {
      const dir = dirname(item.path)
      for (const name of await readdir(dir, { recursive: true })) {
        if (!/MTD_TL\.xml$|_(B04_10m|B08_10m|SCL_20m)\.jp2$/u.test(name)) continue
        await page.route(`/companion/${companions.length}`, async (route) =>
          route.fulfill({
            contentType: 'application/octet-stream',
            body: await readFile(join(dir, name)),
          }),
        )
        companions.push(name.replaceAll('\\', '/'))
      }
      expect(companions.length).toBe(4)
    }
    const requestPath = `examples/verified-measurements/${item.name}.json`
    const request = await readFile(requestPath, 'utf8')
    await page.route('/measurement.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body }),
    )
    await page.route('/input', (route) =>
      route.fulfill({ contentType: 'application/octet-stream', body: input }),
    )
    await page.route('/measurement.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '' }),
    )
    await page.goto('/measurement.html')
    const browser = await page.evaluate(
      async ({ modulePath, kind, request, companions }) => {
        const {
          measureSpectralFile,
          measureSentinelScene,
        }: typeof import('../examples/verified-measurements/index.ts') = await import(modulePath)
        const response = await fetch('/input')
        const file = new File(
          [await response.blob()],
          kind === 'sentinel2'
            ? 'private-acquisition/MTD_MSIL2A.xml'
            : `private-acquisition.${kind}`,
        )
        const inputs = [file]
        for (const [i, name] of companions.entries()) {
          const data = await (await fetch(`/companion/${i}`)).blob()
          inputs.push(new File([data], `private-acquisition/${name}`))
        }
        const parsed: unknown = JSON.parse(request)
        const result =
          kind === 'sentinel2'
            ? await measureSentinelScene(inputs, parsed)
            : await measureSpectralFile(kind, file, parsed)
        const outputs = [
          'project.json',
          'values.npy',
          'mask.npy',
          'samples.npy',
          ...(kind === 'sentinel2' ? ['classes.npy'] : []),
          'preview.bmp',
          'summary.json',
          'measurement.json',
          'complete.json',
        ].map((name) => {
          const bytes = result.files.get(name)
          if (!bytes) throw new Error('Incomplete measurement')
          return { name, bytes: Array.from(bytes) }
        })
        return { job: result.jobJson, outputs, summary: result.summary, observed: result.observed }
      },
      { modulePath: '/measurement.js', kind: item.kind, request, companions },
    )
    expect(browser.job).not.toContain('private-acquisition')
    expect(browser.observed.kernel.liveLeases).toBe(0)
    if (item.name === 't10seg-water') {
      // T10SEG tile 44. Water passes the screen, medium-probability clouds fail.
      expect(browser.summary).toMatchObject({
        products: [{ name: 'ndvi', valid: 25, invalid: 20 }],
        embeddedSampleBytes: 195,
      })
    }
    if (item.kind === 'bcf') {
      const plan: unknown = JSON.parse(browser.job)
      expect(plan).toMatchObject({
        access: { strategy: 'packed-spectra' },
        withSubset: { strategy: 'packed-spectra' },
      })
      expect(browser.observed.execution).toEqual({ reads: 0, bytes: 0, largestRead: 0 })
    }
    const directory = await mkdtemp(join(tmpdir(), 'measurement-browser-'))
    const job = join(directory, 'job.json')
    const output = join(directory, 'output')
    const cli = 'dist/analysis/measurements/cli.js'
    // Playwright sets FORCE_COLOR. Avoid a Node warning when the host also
    // sets NO_COLOR so any actual CLI diagnostics still fail this check.
    const env = { ...process.env, FORCE_COLOR: undefined }
    try {
      const args = ['--reader', item.kind, '--input', item.path]
      const plan = await run(process.execPath, [cli, 'plan', ...args, '--request', requestPath], {
        env,
      })
      expect(plan.stderr).toBe('')
      expect(browser.job).toBe(plan.stdout)
      await writeFile(job, browser.job)
      const { stdout, stderr } = await run(
        process.execPath,
        [cli, 'run', ...args, '--plan', job, '--output', output, '--embed-subset'],
        { env },
      )
      expect(stderr).toBe('')
      const summary: unknown = JSON.parse(stdout)
      expect(summary).toMatchObject({ ...browser.summary })
      for (const { name, bytes } of browser.outputs)
        expect(Array.from(await readFile(join(output, name)))).toEqual(bytes)
      const proof = await run(
        process.execPath,
        [cli, 'verify', '--bundle', output, '--mode', 'original', ...args],
        { env },
      )
      expect(proof.stderr).toBe('')
      const result: unknown = JSON.parse(proof.stdout)
      expect(result).toMatchObject({
        verified: true,
        checks: {
          originalContentMatched: true,
          embeddedSamplesMatched: true,
          numericValuesAndMaskMatched: true,
        },
        summary: browser.summary,
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
}
