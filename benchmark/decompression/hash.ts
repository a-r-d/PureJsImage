import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { constants, zstdCompressSync } from 'node:zlib'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'

const root = resolve(process.argv[2] ?? '.')
const names = ['base', 'view', 'round', 'split']
const bytes = readFileSync(resolve(root, 'inputs/art.rgb')).subarray(0, 1048583)
const inputs = [64, 512, 4096, 65536, 262144, 1048576].map((length) => {
  const data = bytes.subarray(7, 7 + length)
  const frame = zstdCompressSync(data, { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
  return {
    length,
    sha256: createHash('sha256').update(data).digest('hex'),
    expected: frame.readUInt32LE(frame.length - 4),
  }
})
const options = { inputs, names, data: bytes.toString('base64') }
function measure({ inputs, names, data }: typeof options) {
  const source = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  return inputs.map(({ length, sha256, expected }) => {
    const input = source.subarray(7, 7 + length)
    const loops = Math.max(1, Math.floor(524288 / length))
    const times: Record<string, number[]> = {}
    for (let r = -3; r < 9; r++)
      for (const name of r % 2 ? [...names].reverse() : names) {
        const hash: typeof import('../../src/compression/zstd/xxhash64.ts').xxhash64Low32 =
          Reflect.get(globalThis, `bench_${name}`).xxhash64Low32
        let sum = 0
        const start = performance.now()
        for (let k = 0; k < loops; k++) sum += hash(input)
        const ms = (performance.now() - start) / loops
        if (sum !== expected * loops) throw new Error(`Checksum mismatch ${name}`)
        times[name] ??= []
        if (r >= 0) times[name].push(ms)
      }
    return { length, sha256, expected, loops, times }
  })
}
const path = (name: string) => resolve(root, name, 'src/compression/zstd/xxhash64.ts')
const host = {
  cpu: cpus()[0]?.model,
  os: release(),
  node: process.version,
  flags: process.execArgv,
}
if (process.argv[3] === 'browser') {
  const browser = await chromium.launch({
    chromiumSandbox: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  })
  try {
    const page = await browser.newPage()
    for (const name of names) {
      const bundle = await build({
        entryPoints: [path(name)],
        target: 'es2022',
        bundle: true,
        format: 'iife',
        globalName: `bench_${name}`,
        write: false,
      })
      const file = bundle.outputFiles[0]
      if (!file) throw new Error('Missing checksum build')
      await page.addScriptTag({ content: file.text })
    }
    console.log(
      JSON.stringify({
        ...host,
        browser: browser.version(),
        rows: await page.evaluate(measure, options),
      }),
    )
  } finally {
    await browser.close()
  }
} else {
  for (const name of names)
    Reflect.set(globalThis, `bench_${name}`, await import(pathToFileURL(path(name)).href))
  console.log(
    JSON.stringify({ ...host, rows: measure(options), peakKiB: process.resourceUsage().maxRSS }),
  )
}
