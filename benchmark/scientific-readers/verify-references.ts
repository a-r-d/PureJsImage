// Run with Node 24 and local files. No reference input is downloaded or uploaded.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { ScientificReaderRegistry, reduceSpectralRange } from '../../src/scientific/index.ts'
import { createScientificPathContext } from '../../src/scientific/node.ts'
import { compareReference } from './references/compare.ts'
import { references } from './reference-catalog.ts'

const launchBrowser = async () => {
  const { chromium } = await import('@playwright/test')
  const { build } = await import('esbuild')
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, 'browser-reference.ts')],
    bundle: true,
    write: false,
    platform: 'browser',
    target: 'es2022',
  })
  const script = bundle.outputFiles[0]
  assert(script)
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  })
  try {
    const page = await browser.newPage()
    // An intercepted loopback origin enables Web Crypto. The page has no
    // access to the network or files outside the current file selection.
    const origin = 'http://127.0.0.1/'
    await page.route('**/*', (route) =>
      route.request().url() === origin
        ? route.fulfill({ contentType: 'text/html', body: '<input type="file" multiple>' })
        : route.abort(),
    )
    await page.goto(origin)
    await page.addScriptTag({ content: script.text })
    return page
  } catch (error) {
    await browser.close()
    throw error
  }
}

const inBrowser = process.argv[2] === '--browser'
const [directory, ...folders] = process.argv.slice(inBrowser ? 3 : 2)
const selected = references.filter(({ folder }) => !folders.length || folders.includes(folder))
for (const name of folders)
  assert(
    selected.some(({ folder }) => folder === name),
    `No reference for ${name}`,
  )
if (!directory || directory === '--list') {
  for (const { folder, files, oracle } of selected) {
    console.log(folder, oracle)
    for (const { name, url, sha256 } of files) console.log(' ', join(folder, name), sha256, url)
  }
  console.log(
    'Pass the local corpus directory followed by optional folder names to verify the files.',
  )
} else {
  const digests = new Map<string, string>()
  let passed = 0
  let samples = 0
  const page = inBrowser ? await launchBrowser() : undefined
  try {
    for (const item of selected) {
      try {
        const { reader, files, folder, dataset, reduction } = item
        const [primary] = files
        assert(primary)
        for (const file of files) {
          const path = join(directory, folder, file.name)
          if (!digests.has(path)) {
            const sha = createHash('sha256')
            for await (const chunk of createReadStream(path)) {
              assert(chunk instanceof Uint8Array)
              sha.update(chunk)
            }
            digests.set(path, sha.digest('hex'))
          }
          assert.equal(digests.get(path), file.sha256, `Check the local input ${path}`)
        }
        if (page) {
          await page
            .locator('input')
            .setInputFiles(files.map((file) => join(directory, folder, file.name)))
          const result = await page.evaluate(
            (index) => window.readScientificReference(index),
            references.indexOf(item),
          )
          samples += result.samples
          passed++
          console.log(
            'PASS',
            folder,
            primary.name,
            dataset,
            result.samples,
            'samples',
            result.bytes,
            'bytes in',
            result.reads,
            'file reads',
          )
          continue
        }
        const context = await createScientificPathContext(join(directory, folder, primary.name), {
          readerId: reader.descriptor.id,
        })
        const doc = await new ScientificReaderRegistry([reader]).open(context)
        try {
          const source = await doc.openDataset(dataset)
          const plane = reduction ? reduceSpectralRange(source, reduction) : source
          const count = await compareReference(plane, item)
          samples += count
          passed++
          console.log('PASS', folder, primary.name, dataset, count, 'samples')
        } finally {
          await doc.close?.()
        }
      } catch (error) {
        process.exitCode = 1
        console.error('FAIL', item.folder, item.files[0]?.name, item.dataset, error)
      }
    }
  } finally {
    await page?.context().browser()?.close()
  }
  console.log(
    `${passed}/${selected.length} checks passed on ${digests.size} files, ${samples} samples matched`,
  )
}
