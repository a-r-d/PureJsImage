import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, expect, firefox, type Page, test, webkit } from '@playwright/test'
import { readZip } from '../../docs-astro/src/scripts/measurements/archive.ts'

const sourceArgs = ['--reader', 'wdf', '--input', 'raman.wdf']
const fixtures = resolve('tests/fixtures')

async function install(directory: string) {
  // Pack the existing build once per producing engine. Each npm exec below
  // starts the installed CLI in this otherwise empty consumer.
  execFileSync(
    'npm',
    ['pack', '--offline', '--ignore-scripts', '--silent', '--pack-destination', directory],
    { stdio: 'pipe' },
  )
  const [archive] = await readdir(directory)
  if (!archive?.endsWith('.tgz'))
    throw new Error('Expected a local purejsimage tarball. Run npm run build first.')
  await writeFile(join(directory, 'package.json'), '{"private":true}')
  execFileSync(
    'npm',
    ['install', '--offline', '--ignore-scripts', '--no-fund', '--no-audit', `./${archive}`],
    { cwd: directory, stdio: 'pipe' },
  )
}

function cli(directory: string, ...args: string[]): string {
  return execFileSync('npm', ['exec', '--offline', '--yes=false', '--', 'purejsimage', ...args], {
    cwd: directory,
    encoding: 'utf8',
    stdio: 'pipe',
  })
}

async function download(page: Page, id: string, path: string) {
  const pending = page.waitForEvent('download')
  await page.locator(`#sp-${id}`).click()
  await (await pending).saveAs(path)
}

async function extract(files: ReadonlyMap<string, Uint8Array>, directory: string) {
  await mkdir(directory, { recursive: true })
  for (const [name, data] of files) await writeFile(join(directory, name), data, { flag: 'wx' })
}

async function verifyFiles(
  page: Page,
  embedded: boolean,
  source: string,
  files: string | string[],
) {
  await page.locator('#mv-input').setInputFiles(files)
  await expect(page.locator('#mv-message')).toContainText('Local result.')
  await expect(page.locator('#mv-integrity')).toHaveText('Verified')
  await expect(page.locator('#mv-products tr td:nth-child(2)')).toHaveText([
    '34',
    '2',
    '32',
    '22',
    '30',
    '10',
    '3',
  ])
  await expect(page.locator('#mv-products tr td:nth-child(3)')).toHaveText([
    '1',
    '1',
    '1',
    '1',
    '1',
    '1',
    '1',
  ])
  const digest = createHash('sha256')
    .update(await readFile(source))
    .digest('hex')
  await expect(page.locator('#mv-provenance')).toContainText(digest)
  if (embedded) {
    await expect(page.locator('#mv-native tr td:last-child')).toHaveText(['2', '12', '22', '32'])
    await page.locator('#mv-replay').click()
    await expect(page.locator('#mv-subset')).toHaveText('Verified')
  } else {
    await expect(page.locator('#mv-subset')).toHaveText('Unavailable')
    await expect(page.locator('#mv-replay')).toBeDisabled()
    await expect(page.locator('#mv-samples')).toContainText('no native samples')
  }
  await page.locator('#mv-original-input').setInputFiles(source)
  await expect(page.locator('#mv-original')).toHaveText('Verified')
}

function verifyCli(directory: string, bundle: string, embedded: boolean) {
  const args = ['verify', '--bundle', bundle, '--mode']
  for (const mode of ['integrity', 'subset', 'original']) {
    if (mode === 'subset' && !embedded) {
      expect(() => cli(directory, ...args, mode)).toThrow(/UNSUPPORTED_OPERATION/u)
      continue
    }
    const report: unknown = JSON.parse(
      cli(directory, ...args, mode, ...(mode === 'original' ? sourceArgs : [])),
    )
    expect(report).toMatchObject({
      mode,
      verified: true,
      firstDifference: null,
      checks: {
        integrity: true,
        subsetRecomputed: mode === 'subset',
        originalContentMatched: mode === 'original',
        numericValuesAndMaskMatched: mode === 'integrity' ? null : true,
      },
      summary: { embeddedSampleBytes: embedded ? 64 : 0, roi: { x: 1, y: 0, width: 2, height: 2 } },
    })
  }
}

test('exchange embedded and reference Raman results with the installed CLI and every browser', async ({
  page,
  browser,
  browserName,
}, info) => {
  test.setTimeout(180_000)
  const directory = await mkdtemp(join(tmpdir(), 'PureJsImage replay '))
  const path = (file: string) => join(directory, file)
  const source = path('raman.wdf')
  try {
    await install(directory)
    await page.goto('/scientific/raman/')
    await expect(page.locator('#sp-run')).toBeEnabled()
    await page.locator('#sp-example').selectOption('raman.wdf')
    await expect(page.locator('#sp-shape')).toHaveText('3 × 2 × 4')
    await expect(page.locator('#sp-run')).toBeEnabled()
    await download(page, 'original', source)
    expect(await readFile(source)).toEqual(
      await readFile(join(fixtures, 'scientific-containers/raman.wdf')),
    )
    await download(page, 'request', path('request.json'))
    const plan: unknown = JSON.parse(
      cli(directory, 'plan', ...sourceArgs, '--request', 'request.json'),
    )
    const exports = []
    for (const embedded of [true, false]) {
      const kind = embedded ? 'embedded' : 'reference'
      const zip = path(`${kind}.zip`)
      const bundle = `from browser ${kind}`
      const local = `from CLI ${kind}`
      await page.locator('#sp-embed').setChecked(embedded)
      await page.locator('#sp-run').click()
      await expect(page.locator('#sp-verified')).toContainText(
        embedded ? 'subset replay passed' : 'reference only',
      )
      await download(page, 'zip', zip)
      await download(page, 'plan', path('job.json'))
      expect(JSON.parse(await readFile(path('job.json'), 'utf8'))).toEqual(plan)
      const files = readZip(await readFile(zip))
      const expected = join(fixtures, 'measurement-v1', `raman-${kind}`)
      expect([...files.keys()].sort()).toEqual((await readdir(expected)).sort())
      for (const name of [
        'mask.npy',
        'values.npy',
        'preview.bmp',
        ...(embedded ? ['samples.npy'] : []),
      ]) {
        expect(files.get(name)).toEqual(await readFile(join(expected, name)))
      }
      await extract(files, path(bundle))
      verifyCli(directory, bundle, embedded)
      cli(
        directory,
        'run',
        ...sourceArgs,
        '--plan',
        'job.json',
        '--output',
        local,
        ...(embedded ? ['--embed-subset'] : []),
      )
      // The metadata, identity and receipt are just as significant as the arrays.
      const cliFiles = (await readdir(path(local))).sort()
      expect(cliFiles).toEqual([...files.keys()].sort())
      for (const name of cliFiles)
        expect(await readFile(join(path(local), name)), name).toEqual(files.get(name))
      exports.push({ zip, embedded, local, files: cliFiles.map((name) => join(path(local), name)) })
    }

    const endpoint = new URL('/scientific/reproducibility/', page.url()).href
    for (const result of exports) {
      await page.goto(endpoint)
      await expect(page.locator('#mv-integrity')).toHaveText('Verified')
      await verifyFiles(page, result.embedded, source, result.files)
      verifyCli(directory, result.local, result.embedded)
    }
    expect(await page.pageErrors()).toEqual([])
    for (const engine of [chromium, firefox, webkit]) {
      const name = engine.name()
      const options = info.config.projects.find((project) => project.name === name)?.use
      const target =
        name === browserName
          ? browser
          : await engine.launch({
              ...options?.launchOptions,
              // Clear the producer's browser channel when launching another engine.
              channel: options?.channel ?? '',
            })
      try {
        const receiver = await target.newPage()
        for (const result of exports) {
          await test.step(`${browserName} → ${name}${result.embedded ? ' embedded' : ' reference'}`, async () => {
            await receiver.goto(endpoint)
            await expect(receiver.locator('#mv-integrity')).toHaveText('Verified')
            await verifyFiles(receiver, result.embedded, source, result.zip)
          })
        }
        expect(await receiver.pageErrors()).toEqual([])
        await receiver.close()
      } finally {
        if (target !== browser) await target.close()
      }
    }
    const root = process.env.PUREJSIMAGE_MEASUREMENT_EXPORTS
    if (root)
      await extract(readZip(await readFile(path('embedded.zip'))), join(root, browserName, 'raman'))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
