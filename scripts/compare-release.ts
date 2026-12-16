import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

// Run the same probes and inputs in separate processes. Only the library changes.
function sample(root: string) {
  const runner = join(root, 'scripts/release-samples.ts')
  const output = execFileSync(process.execPath, [runner, resolve('tests/fixtures')], {
    encoding: 'utf8',
  })
  const values: unknown = JSON.parse(output)
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new Error('Invalid release comparison output')
  return new Map<string, unknown>(Object.entries(values))
}

const tag =
  process.argv[2] ??
  execFileSync(
    'git',
    ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', '--exclude', '*-*', 'HEAD^'],
    { encoding: 'utf8' },
  ).trim()
if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('Expected a local release tag such as v0.24.0')

function previous() {
  const root = mkdtempSync(join(tmpdir(), 'purejsimage-compare-'))
  try {
    const archive = join(root, 'source.tar')
    execFileSync('git', ['archive', '--output', archive, `refs/tags/${tag}`, 'package.json', 'src'])
    execFileSync('tar', ['-xf', archive, '-C', root])
    mkdirSync(join(root, 'scripts'))
    const runner = 'scripts/release-samples.ts'
    copyFileSync(runner, join(root, runner))
    return sample(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const before = previous()
const after = sample(process.cwd())
// Only accept the reviewed pair of results. Reverting a correction also fails.
const gray = (width: number, height: number, ...values: number[]) => [
  width,
  height,
  ...values.flatMap((v) => [v, v, v, 255]),
]
const reviewed: Record<string, readonly [unknown, unknown]> = {}
if (tag === 'v0.24.0') {
  for (const format of ['png', 'webp', 'avif'])
    reviewed[`orientation/${format}`] = [
      [null, 4, 2],
      [6, 2, 4],
    ]
  for (const name of ['gray.png', 'gray.jxl'])
    reviewed[name] = [
      gray(7, 1, 0, 255, 255, 255, 255, 255, 255),
      gray(7, 1, 0, 0, 64, 128, 191, 255, 255),
    ]
  reviewed.window1 = [
    [0, 255, 0, 255, 0, 255, 0, 255],
    [0, 127, 0, 127, 0, 127, 0, 127],
  ]
  reviewed.window2 = [
    [0, 255, 255, 255],
    [0, 63, 127, 191],
  ]
  for (const ext of ['pgm', 'tif', 'jxl']) reviewed[`window2/${ext}`] = reviewed.window2
  reviewed['window16/jp2'] = [
    [0, 0],
    [64, 128],
  ]
  reviewed.window4 = [
    [255, 255],
    [63, 127],
  ]
  // sRGB overlays on tagged PNG canvases.
  reviewed.linear16 = [
    [2, 1, 128, 64, 0, 255, 144, 128, 127, 255],
    [2, 1, 55, 13, 0, 255, 144, 91, 127, 255],
  ]
  reviewed.gamma16 = [
    [2, 1, 137, 71, 0, 255, 153, 137, 136, 255],
    [2, 1, 128, 64, 0, 255, 153, 133, 136, 255],
  ]
  reviewed['p3-16'] = [
    [2, 1, 138, 59, 0, 255, 147, 127, 127, 255],
    [2, 1, 128, 64, 1, 255, 137, 132, 155, 255],
  ]
  // The default APNG frame is linear. Web thumbnails now render it in sRGB.
  reviewed['color/over.png/resize/webp'] = [
    gray(3, 2, 33, 51, 65, 33, 51, 65),
    gray(3, 2, 97, 119, 137, 97, 119, 137),
  ]
  reviewed['color/over.png/resize/jpeg'] = [
    gray(3, 2, 28, 48, 66, 28, 48, 66),
    gray(3, 2, 96, 118, 139, 96, 118, 139),
  ]
  reviewed['color/over.png/turn/webp'] = [
    gray(2, 3, 64, 64, 45, 45, 31, 31),
    gray(2, 3, 140, 140, 118, 118, 99, 99),
  ]
  reviewed['color/over.png/turn/jpeg'] = [
    gray(2, 3, 67, 67, 47, 47, 29, 29),
    gray(2, 3, 140, 140, 117, 117, 97, 97),
  ]
  reviewed['color/over.png/crop/webp'] = [
    gray(2, 2, 51, 72, 51, 72),
    gray(2, 2, 115, 140, 115, 140),
  ]
  reviewed['color/over.png/crop/jpeg'] = [
    gray(2, 2, 47, 68, 47, 68),
    gray(2, 2, 118, 140, 118, 140),
  ]
  // Lanczos overshoots the opaque edge. Use filtered alpha before clamping it.
  // The two source pixels produce identical rows, or identical columns after the turn.
  const rows = (...row: number[]) => [3, 2, ...row, ...row]
  const columns = (...column: number[]) => [
    2,
    3,
    ...column.slice(0, 4),
    ...column.slice(0, 4),
    ...column.slice(4, 8),
    ...column.slice(4, 8),
    ...column.slice(8),
    ...column.slice(8),
  ]
  reviewed['color/overlay.webp/resize/raw'] = [
    rows(128, 64, 0, 255, 170, 85, 0, 192, 255, 139, 0, 118),
    rows(123, 62, 0, 255, 170, 85, 0, 192, 255, 139, 0, 118),
  ]
  reviewed['color/overlay.webp/resize/png'] = reviewed['color/overlay.webp/resize/raw']
  reviewed['color/overlay.webp/resize/webp'] = [
    rows(134, 67, 0, 255, 165, 84, 0, 192, 246, 140, 23, 118),
    rows(129, 63, 0, 255, 170, 89, 0, 192, 251, 145, 28, 118),
  ]
  reviewed['color/overlay.webp/resize/jpeg'] = [
    rows(128, 66, 5, 255, 187, 125, 64, 255, 255, 199, 137, 255),
    rows(122, 62, 0, 255, 190, 130, 68, 255, 255, 201, 139, 255),
  ]
  reviewed['color/overlay.webp/turn/raw'] = [
    columns(255, 139, 0, 118, 170, 85, 0, 192, 128, 64, 0, 255),
    columns(255, 139, 0, 118, 170, 85, 0, 192, 123, 62, 0, 255),
  ]
  reviewed['color/overlay.webp/turn/png'] = reviewed['color/overlay.webp/turn/raw']
  reviewed['color/overlay.webp/turn/webp'] = [
    columns(246, 139, 29, 118, 180, 82, 0, 192, 141, 65, 0, 255),
    columns(241, 140, 35, 118, 175, 83, 0, 192, 137, 66, 0, 255),
  ]
  reviewed['color/overlay.webp/turn/jpeg'] = [
    columns(255, 199, 134, 255, 187, 124, 59, 255, 131, 68, 3, 255),
    columns(255, 199, 137, 255, 187, 127, 65, 255, 123, 63, 1, 255),
  ]
}
let unchanged = 0
let expected = 0
let failed = 0
for (const key of new Set([...before.keys(), ...after.keys(), ...Object.keys(reviewed)])) {
  const old = before.get(key)
  const current = after.get(key)
  if (!reviewed[key] && isDeepStrictEqual(old, current)) {
    unchanged++
    continue
  }
  if (isDeepStrictEqual(reviewed[key], [old, current])) {
    expected++
    continue
  }
  failed++
  console.error(
    `${key} differs from expectations. ${tag} gave ${JSON.stringify(old)}, checkout gave ${JSON.stringify(current)}`,
  )
  process.exitCode = 1
}
console.log(
  `Compared ${unchanged + expected + failed} cases with ${tag}. ${unchanged} unchanged, ${expected} expected changes, ${failed} failed.`,
)
