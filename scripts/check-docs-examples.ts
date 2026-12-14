// After npm run build, run node scripts/check-docs-examples.ts.
// Add --published <consumer directory> to check published examples against its
// installed purejsimage. Development examples always use this checkout.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import { docsVersion, lake, pages, sample } from '../docs-astro/src/data/docs/catalog.ts'
import { problems, problemUrl } from '../docs-astro/src/data/troubleshooting/index.ts'
import { syntheticAnimatedGif, syntheticPhotoPng } from '../tests/helpers/animated-fixtures.ts'
import { textFontFixture } from '../tests/text-font-fixture.ts'

const root = resolve(import.meta.dirname, '..')
if (!existsSync(join(root, 'dist/index.js'))) throw new Error('Run npm run build first')
const [flag, consumer, ...extra] = process.argv.slice(2)
if (flag !== undefined && (flag !== '--published' || !consumer || extra.length > 0))
  throw new Error('Usage: node scripts/check-docs-examples.ts [--published <consumer directory>]')

const published = consumer && realpathSync(resolve(consumer, 'node_modules/purejsimage'))
if (published) {
  const pkg: unknown = JSON.parse(readFileSync(join(published, 'package.json'), 'utf8'))
  if (
    published === root ||
    !pkg ||
    typeof pkg !== 'object' ||
    !('name' in pkg) ||
    pkg.name !== 'purejsimage' ||
    !('version' in pkg) ||
    pkg.version !== docsVersion
  )
    throw new Error(`Expected an independent install of purejsimage@${docsVersion} in ${consumer}`)
}

// An upcoming release can update docs before its npm tarball exists. Report stale
// pins without requiring an unpublished version in the example lockfiles.
for (const file of globSync('examples/**/{package,deno}.json', {
  cwd: root,
  exclude: ['**/node_modules/**', '**/dist/**', '**/.*/**'],
})) {
  const manifest: unknown = JSON.parse(readFileSync(join(root, file), 'utf8'))
  if (!manifest || typeof manifest !== 'object') continue
  const pins =
    'devDependencies' in manifest
      ? manifest.devDependencies
      : 'imports' in manifest
        ? manifest.imports
        : undefined
  if (!pins || typeof pins !== 'object' || !('purejsimage' in pins)) continue
  const expected = file.endsWith('deno.json') ? `npm:purejsimage@${docsVersion}` : docsVersion
  if (pins.purejsimage !== expected)
    console.warn(`Check ${file} against PureJsImage ${docsVersion} and refresh its lockfile.`)
}

const inputs = new Map<string, Uint8Array>([
  ['photo.jpg', readFileSync(join(root, 'docs-astro/public', sample))],
  ['lake.jpg', readFileSync(join(root, 'docs-astro/public', lake))],
  ['caption.ttf', textFontFixture()],
])
const temp = mkdtempSync(join(tmpdir(), 'purejsimage-docs-'))
let count = 0
let development = 0
try {
  const run = (label: string, code: string, unreleased = false) => {
    const cwd = join(temp, String(++count))
    if (unreleased) development++
    mkdirSync(join(cwd, 'node_modules'), { recursive: true })
    symlinkSync(
      unreleased || !published ? root : published,
      join(cwd, 'node_modules/purejsimage'),
      'junction',
    )
    for (const [name, bytes] of inputs) writeFileSync(join(cwd, name), bytes)
    writeFileSync(join(cwd, 'example.mjs'), code)

    const result = spawnSync(process.execPath, ['example.mjs'], {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
    })
    if (result.error || result.status !== 0)
      throw new Error(`${label} failed\n${result.error?.message ?? result.stderr}`)
    const outputs = readdirSync(cwd).filter(
      (name) => name !== 'node_modules' && name !== 'example.mjs' && !inputs.has(name),
    )
    if (!result.stdout.trim() && outputs.length === 0)
      throw new Error(`${label} produced no output`)
    for (const name of outputs)
      if (!statSync(join(cwd, name)).size) throw new Error(`${label} wrote an empty ${name}`)
    return cwd
  }
  for (const { data, path } of pages) {
    if (data.runtime !== 'Node.js') continue
    if ('example' in data) {
      run(path, data.example, data.unreleased)
      continue
    }
    for (const { id, code } of data.sections) {
      if (code !== undefined) run(`${path}#${id}`, code)
    }
  }
  for (const problem of problems) {
    if (problem.runtime !== 'Node.js') continue
    if (problem.id === 'heic-to-jpeg') {
      inputs.set(
        'phone.heic',
        readFileSync(join(root, 'benchmark/corpus/files/iphone12-greyhounds-4032x3024.heic')),
      )
    }
    run(problemUrl(problem.id), problem.code)
    if (problem.id === 'heic-to-jpeg') inputs.delete('phone.heic')
  }
  run('FITS channel cutout', readFileSync(join(root, 'examples/recipes/fits-channel.ts'), 'utf8'))
  const preview = readFileSync(join(root, 'examples/recipes/fits-preview.ts'), 'utf8')
  for (const [file, width, height] of [
    ['demo-data/scientific/synthetic-cube.fits', 128, 96],
    ['fixtures/astronomy/m51-f555w.fits', 384, 320],
  ] as const) {
    inputs.set('observation.fits', readFileSync(join(root, 'docs-astro/public', file)))
    const cwd = run(`FITS preview of ${file}`, preview)
    const png = PNG.sync.read(readFileSync(join(cwd, 'preview.png')))
    if (png.width !== width || png.height !== height)
      throw new Error(`Wrong FITS preview dimensions for ${file}`)
  }
  if (!count) throw new Error('Missing Node.js examples')

  // Run each standalone editing recipe exactly as copied from the README.
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
    .replaceAll('\r\n', '\n')
    .split(/^### /mu)
  const png = syntheticPhotoPng(96, 64)
  for (const name of ['logo.png', 'scan.png', 'photo.png']) inputs.set(name, png)
  inputs.set('clip.gif', syntheticAnimatedGif())
  for (const title of [
    'Create a canvas and add a border',
    'Trim a background and export a channel',
    'Get encoded output details or a data URL',
    'Resize without enlarging small uploads and write a stream',
    'Draw a badge and place several overlays',
    'Warp an image',
    'Clean up a scan or mask',
    'Measure an image and choose a threshold',
    'Adjust color and opacity',
    'Edit a range of animation frames',
  ]) {
    const section = readme.find((part) => part.startsWith(`${title}\n`))
    const code = section?.match(/^```ts\n([\s\S]+?)\n```$/mu)?.[1]
    if (!code) throw new Error(`Missing README example for ${title}`)
    run(`README: ${title}`, code, true)
  }
  const target = published ? `npm ${docsVersion}` : 'checkout'
  console.log(
    `Passed ${count} Node.js docs examples (${count - development} on ${target}, ${development} unreleased on checkout).`,
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
