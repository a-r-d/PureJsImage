import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

const run = promisify(execFile)
const cases: { name: string; kind: 'wdf' | 'bcf'; path: string }[] = [
  { name: 'raman', kind: 'wdf', path: 'tests/fixtures/scientific-containers/raman.wdf' },
  { name: 'eds', kind: 'bcf', path: 'tests/fixtures/scientific-containers/bcf-map.bcf' },
]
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
    const request = await readFile(`examples/verified-measurements/${item.name}.json`, 'utf8')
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
      async ({ modulePath, kind, request }) => {
        const { measureSpectralFile }: typeof import('../examples/verified-measurements/index.ts') =
          await import(modulePath)
        const response = await fetch('/input')
        const file = new File([await response.blob()], `private-acquisition.${kind}`)
        const parsed: unknown = JSON.parse(request)
        const result = await measureSpectralFile(kind, file, parsed)
        const outputs = [
          'project.json',
          'values.npy',
          'mask.npy',
          'samples.npy',
          'preview.bmp',
        ].map((name) => {
          const bytes = result.files.get(name)
          if (!bytes) throw new Error('Incomplete measurement')
          return { name, bytes: Array.from(bytes) }
        })
        return { job: result.jobJson, outputs, summary: result.summary, observed: result.observed }
      },
      { modulePath: '/measurement.js', kind: item.kind, request },
    )
    expect(browser.job).not.toContain('private-acquisition')
    expect(browser.observed.kernel.liveLeases).toBe(0)
    const directory = await mkdtemp(join(tmpdir(), 'measurement-browser-'))
    const job = join(directory, 'job.json')
    const output = join(directory, 'output')
    const cli = 'dist/analysis/measurements/cli.js'
    // Playwright sets FORCE_COLOR. Avoid a Node warning when the host also
    // sets NO_COLOR so any actual CLI diagnostics still fail this check.
    const env = { ...process.env, FORCE_COLOR: undefined }
    try {
      await writeFile(job, browser.job)
      const args = ['--reader', item.kind, '--input', item.path]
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
