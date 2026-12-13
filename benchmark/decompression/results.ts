import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const folder = resolve(process.argv[2] ?? 'benchmark/decompression/data')
export const out = resolve(process.argv[3] ?? 'benchmark/decompression')
mkdirSync(out, { recursive: true })
const json = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(folder, `${name}.json`), 'utf8'))
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}
function median(values: number[]) {
  const a = values.toSorted((x, y) => x - y)
  const l = a[(a.length - 1) >> 1],
    h = a[a.length >> 1]
  assert(l !== undefined && h !== undefined)
  return (l + h) / 2
}
const host = json('study')
const chrome = json('chromium')
assert(record(host) && typeof host.cpu === 'string' && typeof host.node === 'string')
assert(record(chrome) && typeof chrome.browser === 'string')
assert(/^v[0-9.]+$/.test(host.node) && /^[0-9.]+$/.test(chrome.browser))
const runtime = host.node,
  processor = host.cpu
export const node = `Node ${runtime.slice(1)}`
export const engine = `Chromium ${chrome.browser.split('.')[0]}`
export const cpu =
  host.cpu === 'INTEL(R) XEON(R) PLATINUM 8573C'
    ? 'Xeon Platinum 8573C'
    : host.cpu.replace(/[^a-zA-Z0-9() .-]/g, '').slice(0, 30)

function parse(file: string, kernel = false) {
  const input = json(file)
  assert(record(input) && Array.isArray(input.rows))
  assert.equal(input.node, runtime)
  assert.equal(input.cpu, processor)
  const rounds = kernel ? 9 : file.startsWith('noise-') ? 48 : 8
  if (!kernel) {
    assert.equal(input.rounds, rounds)
    assert.equal(input.warmups, 3)
    assert(
      record(input.identity) && record(input.identity.base) && record(input.identity.candidate),
    )
    assert.equal(input.identity.base.src, '9659ca95c62c1a1ccb88fedb4372c3b85cd45ca9')
    assert.equal(input.identity.candidate.src, '4afedf430a940d85e7e81930bed83e6cd815db15')
  }
  return input.rows.map((row: unknown) => {
    assert(record(row) && record(row.times))
    const series = new Map<string, { ms: number; mad: number }>()
    for (const [label, times] of Object.entries(row.times)) {
      assert(
        Array.isArray(times) &&
          times.length === rounds &&
          times.every((t) => typeof t === 'number' && Number.isFinite(t) && t > 0),
      )
      const ms = median(times)
      series.set(label, { ms, mad: median(times.map((t) => Math.abs(t - ms))) })
    }
    if (!kernel)
      assert(
        typeof row.raw === 'number' &&
          typeof row.bytes === 'number' &&
          typeof row.name === 'string',
      )
    return {
      kind: String(row.kind),
      name: String(row.name),
      length: Number(row.length),
      raw: Number(row.raw),
      bytes: Number(row.bytes),
      input: kernel ? row.sha256 : row.input,
      output: row.output,
      series,
    }
  })
}
type Row = ReturnType<typeof parse>[number]
function sample(r: Row, k: string) {
  const v = r.series.get(k)
  assert(v, `Missing ${k}`)
  return v
}
const numeric = ['camera16', 'float32', 'segments16', 'spots16', 'height64']
const images = ['workbench', 'viewer', 'art', 'tissue', 'plot', 'china', 'flower']
const first = parse('study'),
  again = parse('repeat')
assert.equal(first.length, 95)
assert.deepEqual(
  first.map(({ series, ...row }) => row),
  again.map(({ series, ...row }) => row),
)
function group(title: string, kind: string, n: number, names?: string[]) {
  const select = (rows: Row[]) =>
    rows.filter((r) => r.kind === kind && (!names || names.includes(r.name)))
  const rows = select(first),
    repeat = select(again)
  assert.equal(new Set(rows.map((r) => r.name)).size, n)
  assert.equal(rows.length, n)
  const sum = (label: string, run = rows) => run.reduce((s, r) => s + sample(r, label).ms, 0)
  const raw = rows.reduce((s, r) => s + r.raw, 0)
  return { title, n, rows, repeat, raw, sum, base: sum('base'), after: sum('candidate') }
}
export const tiff = group('Independent libtiff', 'libtiff', 14)
for (const predictor of ['1', '2'])
  assert.equal(tiff.rows.filter((r) => r.name.endsWith(`p${predictor}`)).length, 7)
export const off = group('Lab TIFF · checksum off', 'tiff-off', 7, images)
export const on = group('Lab TIFF · checksum on', 'tiff-on', 7, images)
export const lz = group('LZ4 · numeric', 'lz4', 5, numeric)
export const rgb = group('LZ4 · RGB', 'lz4', 7, images)
export const blosc = group('Blosc LZ4 · numeric', 'blosc', 5, numeric)
const groups = [
  tiff,
  group('Extra libtiff', 'extra', 4),
  off,
  on,
  group('Zstd frame · off', 'zstd-off', 7, images),
  group('Zstd frame · on', 'zstd-on', 7, images),
  lz,
  rgb,
  blosc,
  group('Blosc LZ4 · RGB', 'blosc', 7, images),
  group('Blosc Zstd · numeric', 'blosc-zstd', 5),
  group('Zarr V2 region', 'zarr', 2),
  group('XISF plane', 'xisf', 2),
]
export const hashes = parse('node', true),
  browser = parse('chromium', true)
assert.deepEqual(
  hashes.map((r) => r.input),
  browser.map((r) => r.input),
)
export const digest = (row: Row, key: string) => sample(row, key).ms
export const ratio = (a: number, b: number) => `${(a / b).toFixed(2)}×`
const text = [
  '# Decode timings',
  '',
  'Each total sums per-input median milliseconds. Rates use decoded decimal MB. The repeat used a fresh process. Each run had three warmups and eight timed rounds. See [method and input definitions](README.md).',
  '',
  '| Workload | Inputs | Base ms | Final ms | Speedup | Base → final MB/s | Repeat ms | Repeat speedup |',
  '|---|---:|---:|---:|---:|---:|---:|---:|',
]
for (const g of groups) {
  const a = g.sum('base', g.repeat),
    b = g.sum('candidate', g.repeat)
  text.push(
    `| ${g.title} | ${g.n} | ${g.base.toFixed(2)} | ${g.after.toFixed(2)} | ${ratio(g.base, g.after)} | ${(g.raw / g.base / 1000).toFixed(1)} → ${(g.raw / g.after / 1000).toFixed(1)} | ${a.toFixed(2)} → ${b.toFixed(2)} | ${ratio(a, b)} |`,
  )
}
text.push(
  '',
  '## Controls',
  '',
  'Compare within a single workload. The [control builder](controls.ts) assembles each variant from source snapshots. The candidate includes all four changes.',
  '',
  '| Workload | Variant | First ms | Speedup | Repeat ms | Speedup |',
  '|---|---|---:|---:|---:|---:|',
)
for (const g of groups) {
  const labels = [...(g.rows[0]?.series.keys() ?? [])].reverse()
  if (labels.length <= 2) continue
  for (const k of labels) {
    const a = g.sum(k),
      b = g.sum(k, g.repeat)
    text.push(
      `| ${g.title} | ${k} | ${a.toFixed(2)} | ${ratio(g.base, a)} | ${b.toFixed(2)} | ${ratio(g.sum('base', g.repeat), b)} |`,
    )
  }
}
text.push(
  '',
  '## Checksum only',
  '',
  'Median microseconds per buffer, nine timed rounds after three warmups. Bold times mark the lowest median for each size and runtime. Split is the selected implementation.',
  '',
  '| Runtime | Bytes | BigInt | DataView | Round | Split | Base / split |',
  '|---|---:|---:|---:|---:|---:|---:|',
)
for (const [name, rows] of [
  ['Node', hashes],
  ['Chromium', browser],
] as const) {
  assert.deepEqual(
    rows.map((r) => r.length),
    [64, 512, 4096, 65536, 262144, 1048576],
  )
  for (const row of rows) {
    const ms = ['base', 'view', 'round', 'split'].map((k) => digest(row, k))
    const cells = ms.map((t) => {
      const n = (1000 * t).toFixed(2)
      return t === Math.min(...ms) ? `**${n}**` : n
    })
    text.push(
      `| ${name} | ${row.length} | ${cells.join(' | ')} | ${ratio(digest(row, 'base'), digest(row, 'split'))} |`,
    )
  }
}
text.push(
  '',
  '## Per input',
  '',
  'MAD is the median absolute deviation from the median, in ms. Control rows include noise, solid color, a seven-byte repeat and a 256-byte block. The last two rows show 48-round follow-ups on the same input bytes.',
  '',
  '| Operation | Input | Encoded B | Decoded B | Base ms ± MAD | Final ms ± MAD | Speedup | Repeat speedup |',
  '|---|---|---:|---:|---:|---:|---:|---:|',
)
function line(r: Row, second: Row) {
  const stats = (key: string) => {
    const { ms, mad } = sample(r, key)
    return `${ms.toFixed(5)} ± ${mad.toFixed(5)}`
  }
  const speed = (row: Row) => ratio(sample(row, 'base').ms, sample(row, 'candidate').ms)
  text.push(
    `| ${r.kind} | ${r.name} | ${r.bytes} | ${r.raw} | ${stats('base')} | ${stats('candidate')} | ${speed(r)} | ${speed(second)} |`,
  )
}
for (const [index, r] of first.entries()) {
  const b = again[index]
  assert(b)
  line(r, b)
}
for (const kind of ['noise', 'noise-frame']) {
  const [extra] = parse(`${kind}-1`),
    [second] = parse(`${kind}-2`)
  assert(extra && second && first.some((r) => r.input === extra.input && r.input === second.input))
  line({ ...extra, name: 'noise (48 rounds)' }, second)
}
writeFileSync(resolve(out, 'results.md'), `${text.join('\n')}\n`)
