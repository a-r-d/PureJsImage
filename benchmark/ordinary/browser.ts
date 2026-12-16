import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import { promisify } from 'node:util'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

const engines = ['main', 'worker', 'pica', 'jsquash'] as const
const file = 'tundra-4000x3000.jpg'
const input = await readFile(`benchmark/corpus/files/${file}`)
const sha256 = createHash('sha256').update(input).digest('hex')
if (sha256 !== 'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6')
  throw new Error('Unexpected benchmark photo')
const assets = new Map<string, Uint8Array>([
  ['/input.jpg', input],
  ['/reference.rgb', await sharp(input).resize(800, 600).removeAlpha().raw().toBuffer()],
  ['/', Buffer.from('<!doctype html><title>Thumbnail</title>')],
])
for (const name of [...engines, 'entry']) {
  const result = await build({
    entryPoints: [`benchmark/ordinary/${name}.ts`],
    format: 'esm',
    platform: 'browser',
    bundle: true,
    minify: true,
    write: false,
  })
  const script = result.outputFiles[0]
  if (!script) throw new Error('Missing benchmark script')
  assets.set(`/${name}.js`, script.contents)
}
for (const path of [
  'jpeg/codec/dec/mozjpeg_dec.wasm',
  'jpeg/codec/enc/mozjpeg_enc.wasm',
  'resize/lib/resize/pkg/squoosh_resize_bg.wasm',
]) {
  assets.set(path.slice(path.lastIndexOf('/')), await readFile(`node_modules/@jsquash/${path}`))
}
const server = createServer((request, response) => {
  const path = request.url ?? ''
  const bytes = assets.get(path)
  if (!bytes) {
    response.writeHead(404).end()
    return
  }
  const mime = path.endsWith('.js')
    ? 'text/javascript'
    : path.endsWith('.wasm')
      ? 'application/wasm'
      : path === '/'
        ? 'text/html'
        : 'image/jpeg'
  response.writeHead(200, { 'content-type': mime, 'content-length': bytes.byteLength }).end(bytes)
})

// Include renderer, GPU and utility processes. RSS counts shared pages in each process.
const getRss = async (root: number) => {
  const { stdout } = await promisify(execFile)('ps', ['-e', '-o', 'pid=,ppid=,rss='])
  const rows = stdout
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
  const tree = new Set([root])
  let previous = 0
  while (previous !== tree.size) {
    previous = tree.size
    for (const [pid, parent] of rows) if (pid && parent && tree.has(parent)) tree.add(pid)
  }
  let sum = 0
  for (const [pid, , rss] of rows) if (pid && tree.has(pid)) sum += rss ?? 0
  if (!sum) throw new Error('Could not sample Chromium RSS')
  return sum * 1024
}

const measure = async (engine: (typeof engines)[number], origin: string) => {
  const channel = process.argv.includes('--chrome-for-testing') ? 'chromium' : 'chrome'
  const instance = await chromium.launchServer({ channel, chromiumSandbox: true })
  try {
    const pid = instance.process().pid
    if (!pid) throw new Error('Missing browser PID')
    const browser = await chromium.connect(instance.wsEndpoint())
    const page = await browser.newPage()
    await page.goto(origin)
    const samples = []
    for (let index = 0; index < 6; index++) {
      const before = await getRss(pid)
      let peak = before
      let done = false
      const sampler = (async () => {
        while (!done) {
          await new Promise((resolve) => setTimeout(resolve, 30))
          peak = Math.max(peak, await getRss(pid))
        }
      })()
      const result = await page
        .evaluate(async (name) => {
          const input = await (await fetch('/input.jpg')).arrayBuffer()
          const start = performance.now()
          let previous = start
          let longest = 0
          const observe = () => {
            const now = performance.now()
            longest = Math.max(longest, now - previous)
            previous = now
          }
          const timer = setInterval(observe, 4)
          let progressMs: number | null = null
          const progress = () => {
            progressMs ??= performance.now() - start
          }
          const module: unknown = await import(`/${name}.js`)
          if (
            !module ||
            typeof module !== 'object' ||
            !('thumbnail' in module) ||
            typeof module.thumbnail !== 'function'
          )
            throw new Error('Missing thumbnail function')
          const output: unknown = await module.thumbnail(input, progress)
          const totalMs = performance.now() - start
          observe()
          clearInterval(timer)
          if (!(output instanceof Uint8Array) || output[0] !== 255 || output[1] !== 216)
            throw new Error('Invalid output')
          const jpeg = output.slice()
          const hash = Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', jpeg)),
            (n) => n.toString(16).padStart(2, '0'),
          ).join('')
          const check = await createImageBitmap(new Blob([jpeg]))
          const { width, height } = check
          if (width !== 800 || height !== 600) throw new Error('Incorrect thumbnail dimensions')
          const context = new OffscreenCanvas(width, height).getContext('2d')
          if (!context) throw new Error('Missing 2D context')
          context.drawImage(check, 0, 0)
          check.close()
          const actual = context.getImageData(0, 0, width, height).data
          const reference = new Uint8Array(await (await fetch('/reference.rgb')).arrayBuffer())
          if (reference.length !== width * height * 3) throw new Error('Missing reference pixels')
          let error = 0
          for (let i = 0, j = 0; i < actual.length; i += 4, j += 3) {
            for (let c = 0; c < 3; c++)
              error += ((actual[i + c] ?? 0) - (reference[j + c] ?? 0)) ** 2
          }
          const psnr = 10 * Math.log10((255 ** 2 * reference.length) / error)
          if (!Number.isFinite(psnr) || psnr < 18) throw new Error('Bad thumbnail pixels')
          return {
            psnr,
            totalMs,
            firstProgressMs: progressMs,
            maxTimerGapMs: longest,
            bytes: jpeg.length,
            hash,
          }
        }, engine)
        .finally(async () => {
          done = true
          await sampler
        })
      samples.push({ index, ...result, rssBefore: before, peakRss: peak })
    }
    const loaded = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((entry) => new URL(entry.name).pathname),
    )
    const files = new Set(loaded.filter((path) => path.endsWith('.wasm') || path.endsWith('.js')))
    if (engine === 'worker') files.add('/entry.js')
    const bundleBytes = Array.from(files).reduce(
      (sum, path) => sum + (assets.get(path)?.length ?? 0),
      0,
    )
    return { engine, chrome: browser.version(), assets: [...files], bundleBytes, samples }
  } finally {
    await instance.close()
  }
}
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
try {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No local benchmark address')
  const measurements = []
  for (const engine of engines) {
    const row = await measure(engine, `http://127.0.0.1:${address.port}`)
    console.log(
      engine,
      row.bundleBytes,
      row.samples.map((sample) => Math.round(sample.totalMs)),
    )
    measurements.push(row)
  }
  const hashes = new Set(
    measurements.slice(0, 2).flatMap((row) => row.samples.map((sample) => sample.hash)),
  )
  if (hashes.size !== 1) throw new Error('Main and worker results differ')
  const versions: Record<string, string> = {}
  for (const name of ['pica', '@jsquash/jpeg', '@jsquash/resize', '@playwright/test', 'esbuild']) {
    const info: unknown = JSON.parse(await readFile(`node_modules/${name}/package.json`, 'utf8'))
    if (
      !info ||
      typeof info !== 'object' ||
      !('version' in info) ||
      typeof info.version !== 'string'
    )
      throw new Error('Missing package version')
    versions[name] = info.version
  }
  const report = {
    versions,
    sharp: sharp.versions.sharp,
    scriptHashes: Object.fromEntries(
      [...assets]
        .filter(([path]) => path.endsWith('.js'))
        .map(([path, bytes]) => [path, createHash('sha256').update(bytes).digest('hex')]),
    ),
    createdAt: new Date().toISOString(),
    file,
    sha256,
    node: process.version,
    os: os.release(),
    cpu: os.cpus()[0]?.model,
    measurements,
  }
  await writeFile(
    'benchmark/results/public/browser-thumbnail.json',
    `${JSON.stringify(report, null, 2)}\n`,
  )
} finally {
  server.close()
}
