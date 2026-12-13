/** Regenerate the figures and the accessible tables from the same samples. */
import { resolve } from 'node:path'
import sharp from 'sharp'
import {
  blosc,
  browser,
  cpu,
  digest,
  engine,
  hashes,
  lz,
  node,
  off,
  on,
  out,
  ratio,
  rgb,
  tiff,
} from './results.ts'

const white = '#f4f8fc',
  slate = '#b3c9dc',
  rule = '#33465c',
  blue = '#80bfff',
  mint = '#59e2bd',
  gold = '#ffcf7e',
  bg = '#101d30'
const box = (x: number, y: number, w: number, h: number, color: string, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${color}"/>`
const label = (
  x: number,
  y: number,
  t: string,
  size = 24,
  c = white,
  weight = 400,
  align = 'start',
) =>
  `<text font-family="Liberation Sans" font-size="${size}" text-anchor="${align}" font-weight="${weight}" fill="${c}" x="${x}" y="${y}">${t}</text>`
const right = (x: number, y: number, t: string, size = 24, c = white) =>
  label(x, y, t, size, c, 700, 'end')
const line = (y: number) => box(44, y, 1112, 1, rule)
const bar = (x: number, y: number, value: number, scale: number, color: string) =>
  box(x, y, value * scale, 19, color, 3) +
  label(x + value * scale + 12, y + 17, `${value.toFixed(2)} ms`, 22, color, 700)
function head(id: string, title: string, sub: string) {
  let s = ''
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) s += box(45 + 12 * i, 31 + j * 12, 9, 9, i <= j ? mint : rule, 1)
  return (
    s +
    label(96, 58, 'PureJsImage', 28, white, 700) +
    label(285, 57, `/    DECODE STUDY     ${id}`, 20, slate, 700) +
    right(1156, 57, 'BASE   a2f3d592     →     4d011ef8', 21, slate) +
    label(43, 129, title, 45, white, 700) +
    label(45, 175, sub, 25, slate)
  )
}
async function save(name: string, title: string, h: number, body: string, kernel = false) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${h}" viewBox="0 0 1200 ${h}"><title>${title}</title>${box(0, 0, 1200, h, bg)}${body}${line(h - 71)}${label(44, h - 27, `${node}   /   ${cpu}`, 21, slate)}${right(1156, h - 27, kernel ? `${engine}   /   9 timed rounds` : '8 timed rounds   /   Sum of per-input medians', 21, slate)}</svg>`
  await sharp(Buffer.from(svg), { density: 144 })
    .png({ palette: true, colors: 256 })
    .toFile(resolve(out, `${name}.png`))
}
function maxTime(group: typeof tiff) {
  return Math.max(...Array.from(group.rows[0]?.series.keys() ?? [], (key) => group.sum(key)))
}
const fullScale = Math.ceil(Math.max(...[tiff, off, on].map(maxTime)) / 50) * 50
const blocksScale = Math.ceil(Math.max(maxTime(blosc), maxTime(rgb)) / 10) * 10
let figure = head(
  '01',
  'How long did the same bytes take to decode?',
  'In-memory TIFF decoding includes opening the file, reversing prediction and assembling RGB.',
)
figure +=
  label(45, 233, `FULL TIFF   /   0–${fullScale} ms`, 21, slate, 700) +
  box(462, 218, 23, 14, blue, 2) +
  label(498, 233, 'Baseline', 22, blue, 700) +
  box(640, 218, 23, 14, mint, 2) +
  label(676, 233, 'Optimized', 22, mint, 700) +
  right(1156, 233, 'Speedup', 22, slate)
for (const [i, [group, title, note]] of (
  [
    [tiff, 'Independent libtiff', '7 images × 2 predictors · no checksum'],
    [off, 'Lab TIFF · checksum off', '7 RGB images · horizontal predictor'],
    [on, 'Lab TIFF · checksum on', 'Same 7 images · verified per strip'],
    [blosc, 'Blosc · bitshuffle + LZ4', '5 generated numeric arrays'],
    [rgb, 'LZ4 · raw blocks', '7 RGB buffers'],
  ] as const
).entries()) {
  const y = 253 + 103 * i + (i >= 3 ? 64 : 0)
  if (i === 3) figure += label(45, y - 20, `BLOCKS   /   0–${blocksScale} ms`, 21, slate, 700)
  const scale = 430 / (i < 3 ? fullScale : blocksScale)
  figure += line(y) + label(45, y + 42, title, 27, white, 700) + label(45, y + 75, note, 22, slate)
  figure +=
    bar(462, y + 24, group.base, scale, blue) +
    bar(462, y + 60, group.after, scale, mint) +
    right(1156, y + 65, ratio(group.base, group.after), 37, mint)
}
await save('decode', 'Full TIFF and separate block timings', 914, figure)

figure = head(
  '02',
  'Where does periodic copying help?',
  'LZ4 decoding in milliseconds. Each row adds one change. The two columns use separate scales.',
)
figure +=
  label(413, 238, '5 numeric arrays', 26, white, 700) +
  label(814, 238, '7 RGB buffers', 26, white, 700)
for (const [i, [k, name]] of (
  [
    ['base', 'Baseline'],
    ['reserve', 'Reserve runs + bulk literals'],
    ['period', 'Add periodic copies'],
    ['candidate', 'Bulk-copy other matches'],
  ] as const
).entries()) {
  const y = 266 + 77 * i
  const c = [blue, slate, gold, mint][i] ?? white
  figure +=
    line(y) +
    label(45, y + 48, name, 24, c, 700) +
    bar(413, y + 28, lz.sum(k), 240 / maxTime(lz), c) +
    bar(814, y + 28, rgb.sum(k), 212 / maxTime(rgb), c)
}
figure +=
  box(44, 599, 1112, 143, '#1b3048', 12) +
  label(70, 644, 'Distance 3', 25, gold, 700) +
  label(70, 689, 'Seed', 23, slate)
for (let i = 0; i < 12; i++) {
  const x = 274 + 57 * i + (i >= 3 ? 19 : 0) + (i >= 6 ? 19 : 0)
  figure +=
    box(x, 625, 49, 49, i < 3 ? blue : i < 6 ? gold : mint, 6) +
    label(x + 24, 659, 'ABC'[i % 3] ?? '', 28, bg, 700, 'middle')
}
figure +=
  label(274, 716, '3 ready', 22, blue, 700) +
  label(464, 716, 'Copy 3', 22, gold, 700) +
  label(654, 716, 'Copy 6 initialized bytes', 22, mint, 700)
await save('period', 'Incremental LZ4 changes with a distance-three example', 841, figure)
figure = head(
  '03',
  'Two ways to speed up a Blosc read',
  'Five bitshuffled numeric arrays. Each row starts from the same compressed blocks.',
)
figure +=
  label(45, 238, 'IMPLEMENTATION', 21, slate, 700) +
  label(456, 238, 'DECODE TIME', 21, slate, 700) +
  right(1156, 238, 'Speedup', 22, slate)
for (const [i, [key, name]] of (
  [
    ['base', 'Baseline'],
    ['bulk', 'LZ4 changes alone'],
    ['shuffle', 'Transpose alone'],
    ['candidate', 'Both changes'],
  ] as const
).entries()) {
  const y = 261 + 88 * i,
    c = i === 0 ? blue : i === 3 ? mint : slate
  figure +=
    line(y) +
    label(45, y + 52, name, 28, white, 700) +
    bar(456, y + 34, blosc.sum(key), 425 / maxTime(blosc), c) +
    right(1156, y + 56, ratio(blosc.base, blosc.sum(key)), 34, c)
}
figure += label(
  45,
  660,
  'The transpose alone uses the original LZ4 decoder. The two speedups do not add.',
  24,
  slate,
)
await save('blosc', 'Isolating LZ4 and bit unshuffle', 766, figure)

figure = head(
  '04',
  'The cost of checking a Zstd frame',
  'Checksum kernel only. Bars show baseline time divided by the selected split implementation.',
)
figure +=
  label(45, 239, 'BUFFER', 21, slate, 700) +
  label(283, 239, node.split('.')[0] ?? node, 25, blue, 700) +
  label(753, 239, engine, 25, mint, 700)
const kernelScale =
  297 / Math.max(...[...hashes, ...browser].map((r) => digest(r, 'base') / digest(r, 'split')))
for (const [i, r] of hashes.entries()) {
  const y = 260 + 67 * i
  figure +=
    line(y) +
    label(
      45,
      y + 43,
      r.length === 1048576
        ? '1 MiB'
        : r.length < 1024
          ? ` ${r.length} B`
          : `${r.length / 1024} KiB`,
      24,
      white,
      700,
    )
  for (const [x, row, c] of [
    [283, r, blue],
    [753, browser[i], mint],
  ] as const) {
    if (!row || row.length !== r.length) throw new Error('Size mismatch')
    const v = digest(row, 'base') / digest(row, 'split')
    figure +=
      box(x, y + 24, kernelScale * v, 19, c, 3) +
      label(x + kernelScale * v + 12, y + 41, `${v.toFixed(2)}×`, 22, c, 700)
  }
}
figure +=
  box(44, 693, 1112, 84, '#1b3048', 12) +
  label(67, 745, 'Full checked TIFFs in Node  ·  7 images', 25, white, 700) +
  right(
    1129,
    745,
    `${on.base.toFixed(2)} → ${on.after.toFixed(2)} ms     /     ${ratio(on.base, on.after)}`,
    26,
    gold,
  )
await save('checksum', 'xxHash64 speedups by buffer size', 874, figure, true)
