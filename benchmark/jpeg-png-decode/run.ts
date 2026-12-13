import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [inputs, selection, order, ...roots] = process.argv.slice(2)
if (!inputs || !selection || !order || !roots.length)
  throw new Error('Expected inputs, comma-separated groups, order, checkout(s)')
const cold = order === 'cold'
const reverse = order === 'reverse'
assert(cold || reverse || order === 'forward')
assert(!cold || roots.length === 1)
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const median = (values: number[]): number => {
  const sorted = values.toSorted((a, b) => a - b)
  return (
    ((sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) +
      (sorted[Math.floor(sorted.length / 2)] ?? 0)) /
    2
  )
}
const load = async (root: string) => {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  assert.equal(git('status', '--porcelain'), '', 'Expected a clean checkout')
  const rev = git('rev-parse', 'HEAD')
  const src = pathToFileURL(resolve(root, 'src')).href
  const api: typeof import('../../src/index.ts') = await import(`${src}/index.ts`)
  const png: typeof import('../../src/codecs/png.ts') = await import(`${src}/codecs/png.ts`)
  const jpeg: typeof import('../../src/codecs/jpeg.ts') = await import(`${src}/codecs/jpeg.ts`)
  const library = api.createImageLibrary([png.pngCodec, jpeg.jpegCodec])
  return {
    rev,
    async decode(bytes: Buffer) {
      const start = performance.now()
      const image = await library.open(bytes)
      const raw = await image.toRaw()
      const ms = performance.now() - start
      const digest = hash(new Uint8Array(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength))
      return {
        ms,
        digest,
        layout: `${raw.width}x${raw.height}-${raw.format}`,
        pixels: raw.width * raw.height,
      }
    },
  }
}
const implementations = await Promise.all(roots.map(load))
const selected = new Set(selection.split(','))
const files = readFileSync(new URL('./data/inputs.csv', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .slice(1)
  .filter((row) => {
    const [group, file] = row.split(',')
    return cold ? file === selection : selection === 'all' || selected.has(group ?? '')
  })
assert(files.length > 0)
if (reverse) files.reverse()
if (cold) assert.equal(files.length, 1)
const collect = async () => {
  if (!global.gc) throw new Error('Use --expose-gc')
  await new Promise<void>((done) => setImmediate(done))
  for (let i = 0; i < 4; i++) global.gc()
  return process.memoryUsage()
}
const warm = cold ? 0 : 3
const rounds = cold ? 1 : 8
console.log(
  'group,file,order,revision,layout,pixels,raw_sha256,median_ms,mad_ms,max_rss_kib,retained_buffers_b,retained_heap_b,samples_ms',
)
for (const row of files) {
  const [group, file, sha] = row.split(',')
  assert(group && file && sha)
  const bytes: Buffer = readFileSync(join(inputs, file))
  assert.equal(hash(bytes), sha, file)
  const variants = implementations.map((impl) => ({ ...impl, times: [] as number[] }))
  const before = cold ? await collect() : undefined
  let expected: Awaited<ReturnType<(typeof variants)[number]['decode']>> | undefined
  for (let i = 0; i < warm + rounds; i++) {
    // Rotate four-way controls through every position, alternate pairs.
    const start = (i + Number(reverse)) % variants.length
    for (const variant of [...variants.slice(start), ...variants.slice(0, start)]) {
      const actual = await variant.decode(bytes)
      expected ??= actual
      assert.equal(actual.layout, expected.layout, file)
      assert.equal(actual.digest, expected.digest, file)
      if (i >= warm) variant.times.push(actual.ms)
    }
  }
  const after = cold ? await collect() : undefined
  assert(expected)
  for (const { rev, times } of variants) {
    const med = median(times)
    const mad = median(times.map((t) => Math.abs(t - med)))
    console.log(
      [
        group,
        file,
        order,
        rev,
        expected.layout,
        expected.pixels,
        expected.digest,
        med.toFixed(5),
        mad.toFixed(5),
        process.resourceUsage().maxRSS,
        before && after ? after.arrayBuffers - before.arrayBuffers : '',
        before && after ? after.heapUsed - before.heapUsed : '',
        times.map((t) => t.toFixed(5)).join(' '),
      ].join(','),
    )
  }
}
