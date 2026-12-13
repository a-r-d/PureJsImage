import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

const base = '718e5b98'
const candidate = 'c14ef7ad'
const here = import.meta.dirname
const csv = (name: string) =>
  readFileSync(`${here}/data/${name}.csv`, 'utf8').trim().split('\n').slice(1)
const hashes = new Map<string, string>()
const load = (name: string) =>
  csv(name).map((line) => {
    const [group, file, order, rev, layout, pixels, sha, time, mad] = line.split(',')
    assert(group && file && order && rev && layout && pixels && sha && time && mad)
    assert.equal(hashes.get(file) ?? sha, sha, file)
    hashes.set(file, sha)
    return {
      group,
      file,
      order,
      rev: rev.slice(0, 8),
      pixels: Number(pixels),
      ms: Number(time),
    }
  })
const pair = (name: string) => [...load(`${name}-forward`), ...load(`${name}-reverse`)]
const mixed = pair('mixed')
const files = csv('inputs').map((row) => row.split(',')[1])
for (const rev of [base, candidate]) {
  for (const order of ['forward', 'reverse']) {
    assert.deepEqual(
      mixed.filter((r) => r.rev === rev && r.order === order).map((r) => r.file),
      order === 'forward' ? files : files.toReversed(),
    )
  }
}
for (const line of csv('components')) {
  const [file, , , sha] = line.split(',')
  assert(file && sha)
  assert.equal(hashes.get(file), sha, file)
}
const packing = pair('packing')
load('cold')
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const summary = (rows: typeof mixed, group: string, rev: string, label: string) => {
  const select = (key: string, order: string) =>
    rows.filter((r) => r.group === group && r.rev === key && r.order === order)
  const totals = ['forward', 'reverse'].map((order) => {
    const original = select(base, order)
    const updated = select(rev, order)
    assert(original.length > 0)
    assert.deepEqual(
      original.map((r) => r.file),
      updated.map((r) => r.file),
    )
    return [sum(original.map((r) => r.ms)), sum(updated.map((r) => r.ms))] as const
  })
  const before = sum(totals.map((t) => t[0])) / 2
  const after = sum(totals.map((t) => t[1])) / 2
  const files = select(base, 'forward')
  const mp = sum(files.map((r) => r.pixels)) / 1000000
  const runs = totals.map(([a, b]) => (a / b).toFixed(2)).join(' / ')
  console.log(
    `| ${label} | ${files.length} | ${before.toFixed(2)} | ${after.toFixed(2)} | ${(before / after).toFixed(2)}× | ${runs} | ${((1000 * mp) / before).toFixed(1)} / ${((1000 * mp) / after).toFixed(1)} |`,
  )
  return { label, count: files.length, before, after, speed: before / after, group }
}
type Measure = ReturnType<typeof summary>
const labels: Record<string, string> = {
  'png-chart': 'PNG · #79 charts',
  'png-indexed': 'PNG · 256 colors',
  'png-trns': 'PNG · indexed + alpha',
  'png-short': 'PNG · 64 colors',
  'png-rgb': 'PNG · RGB',
  'png-gray': 'PNG · gray',
  'png-alpha': 'PNG · varying alpha',
  'png-rgba': 'PNG · original RGBA',
  'png-managed': 'PNG · added sRGB',
  'png-web': 'PNG · web screenshots',
  'png-icons': 'PNG · icons',
  'jpg-hold': 'JPEG · baseline',
  'jpg-progressive': 'JPEG · progressive',
  'jpg-444': 'JPEG · 4:4:4',
  'jpg-managed': 'JPEG · added sRGB',
  'jpg-photos': 'JPEG · tagged photos',
  'jpg-nativeicc': 'JPEG · other tagged',
  'jpg-camera': 'JPEG · cameras',
}
const overview = Object.entries(labels).map(([group, label]) =>
  summary(mixed, group, candidate, label),
)
for (const group of new Set(mixed.map((r) => r.group)))
  if (!labels[group]) summary(mixed, group, candidate, group)
for (const group of ['png-chart', 'png-rgb', 'jpg-hold'])
  summary(pair(group), group, candidate, `${group} only`)
const repeat = pair('repeat')
for (const group of new Set(repeat.map((r) => r.group)))
  summary(repeat, group, candidate, `${group} repeat`)
const variants = ['097448dd', '70a75985', 'df1ae204']
const controls = ['png-chart', 'png-indexed', 'png-short'].flatMap((group) =>
  variants.map((rev, i) =>
    summary(
      packing,
      group,
      rev,
      `${labels[group]?.slice(6)} · ${['single', '12 bytes', '3 words'][i]}`,
    ),
  ),
)

const draw = (rows: Measure[], name: string, title: string, caption: string) => {
  const ink = '#172f40',
    muted = '#50667b',
    green = '#007466',
    blue = '#3459b8',
    slow = '#b44213'
  const h = 194 + rows.length * 45
  const svg = [
    `<svg width="1190" height="${h}" viewBox="0 0 1190 ${h}" xmlns="http://www.w3.org/2000/svg" font-family="DejaVu Sans, sans-serif">
 <title>${title}</title><rect width="1190" height="${h}" fill="#fafaf7"/>
 <rect width="1190" height="105" fill="${ink}"/>`,
  ]
  const text = (
    x: number,
    y: number,
    s: string,
    size = 18,
    color = ink,
    bold = false,
    anchor = 'start',
  ) =>
    svg.push(
      `<text x="${x}" y="${y}" font-size="${size}" font-weight="${bold ? 700 : 400}" text-anchor="${anchor}" fill="${color}">${s}</text>`,
    )
  text(26, 46, title, 32, 'white', true)
  text(27, 82, caption, 18, '#cce9e5')
  text(26, 137, name === 'packing' ? 'PNG input · stores' : 'Image group', 16, muted)
  text(351, 137, 'Files', 16, muted, false, 'end')
  text(470, 137, 'Before ms', 16, muted, false, 'end')
  text(587, 137, 'After ms', 16, muted, false, 'end')
  text(1160, 137, 'Speedup', 16, muted, false, 'end')
  const max = Math.max(3, Math.ceil(Math.max(...rows.map((r) => r.speed))))
  const min = Math.min(0.65, ...rows.map((r) => r.speed - 0.05))
  const scale = (v: number) => Math.round(620 + (430 * (v - min)) / (max - min))
  for (let i = 1; i <= max; i++) {
    const x = scale(i)
    text(x, 137, `${i}×`, 16, muted, false, 'middle')
    svg.push(`<path d="M${x},146V${h - 46}" stroke="${i === 1 ? muted : '#d4dfe0'}"/>`)
  }
  rows.forEach((row, i) => {
    const y = 176 + i * 45
    const { speed, group } = row
    const color = speed < 1 ? slow : group.startsWith('jpg') ? blue : green
    if (i === 0 || (name === 'packing' ? i % 3 === 0 : i === 1 || group === 'jpg-hold'))
      svg.push(`<path d="M25,${y - 28}H1160" stroke="#b8caca"/>`)
    text(26, y, row.label, 19, ink, name === 'packing' && i % 3 === 2)
    text(351, y, String(row.count), 18, muted, false, 'end')
    text(470, y, row.before.toFixed(2), 18, ink, false, 'end')
    text(587, y, row.after.toFixed(2), 18, ink, false, 'end')
    svg.push(
      `<path d="M${scale(1)},${y - 7}H${scale(speed)}" stroke="${color}" stroke-width="10"/><circle cx="${scale(speed)}" cy="${y - 7}" r="7" fill="${color}" stroke="white"/>`,
    )
    text(1160, y, `${speed.toFixed(2)}×`, 21, color, true, 'end')
  })
  text(
    26,
    h - 16,
    'Milliseconds per group  ·  Sum of file medians averaged over two runs  ·  1× = baseline  ·  Below 1× is slower',
    16,
    muted,
  )
  writeFileSync(`${here}/${name}.svg`, `${svg.join('\n')}\n</svg>\n`)
}
draw(
  overview,
  'decode',
  'Full PNG and JPEG decode',
  'open(buffer) → toRaw()   /   Node 24.22.3   /   Mixed inputs   /   Added profiles reuse sources   /   No WASM',
)
draw(
  controls,
  'packing',
  'What does packing four RGB lookups save?',
  'Palette commit only   /   Single pixel, four pixels with twelve byte stores, four pixels with three word stores',
)
