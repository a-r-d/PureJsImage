import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import metrics from '../benchmark/generated/package-metrics.json' with { type: 'json' }
import root from '../package.json' with { type: 'json' }
import astro from '../packages/astro/package.json' with { type: 'json' }
import express from '../packages/express/package.json' with { type: 'json' }
import jimp from '../packages/jimp-webp/package.json' with { type: 'json' }
import red from '../packages/node-red/package.json' with { type: 'json' }
import uppy from '../packages/uppy/package.json' with { type: 'json' }
import vite from '../packages/vite/package.json' with { type: 'json' }
import webpack from '../packages/webpack/package.json' with { type: 'json' }

const workspaces = [astro, vite, webpack, express, jimp, red, uppy]
type Workspace = (typeof workspaces)[number]
const destination = resolve('.tmp/integrations')
const compiler = resolve('node_modules/typescript/bin/tsc')
const env = { ...process.env }
delete env.NODE_PATH
delete env.NODE_OPTIONS

function tarball(pkg: { name: string; version: string }) {
  return join(destination, `${pkg.name.replace('@', '').replace('/', '-')}-${pkg.version}.tgz`)
}

async function pack(pkg: Workspace | typeof root) {
  const selection = pkg === root ? ['--workspaces=false'] : ['--workspace', pkg.name]
  const output = execFileSync(
    'npm',
    ['pack', ...selection, '--json', '--ignore-scripts', '--pack-destination', destination],
    { encoding: 'utf8' },
  )
  const reports: unknown = JSON.parse(output)
  assert(Array.isArray(reports) && reports.length === 1)
  const report: unknown = reports[0]
  assert(
    report &&
      typeof report === 'object' &&
      'name' in report &&
      report.name === pkg.name &&
      'size' in report &&
      'unpackedSize' in report &&
      'files' in report &&
      Array.isArray(report.files),
  )
  const files = report.files.map((entry: unknown) => {
    assert(entry && typeof entry === 'object' && 'path' in entry && typeof entry.path === 'string')
    return entry.path
  })
  if (pkg === root) {
    assert.equal(
      report.unpackedSize,
      metrics.package.unpackedPackageBytes,
      'Core size differs from npm pack',
    )
    assert(!('dependencies' in pkg || 'optionalDependencies' in pkg))
    assert(!files.some((path) => path.startsWith('packages/')))
  } else {
    assert('dependencies' in pkg)
    assert.deepEqual(Object.keys(pkg.dependencies), ['purejsimage'])
    assert(
      !(
        'optionalDependencies' in pkg ||
        'bundledDependencies' in pkg ||
        'bundleDependencies' in pkg
      ),
    )
    const expected = ['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md']
    const slug = pkg.name.slice('@purejsimage/'.length)
    const modules =
      pkg === vite || pkg === webpack ? ['shared/jpeg-budget', `${slug}/index`] : ['index']
    if (pkg === jimp) modules.push('format')
    if (pkg === uppy) modules.push('jpeg', 'worker')
    if (pkg === red) {
      modules.push('settings')
      // Node-RED loads this flow directly in its Import dialog.
      expected.push('dist/index.html', 'examples/photo.json')
    }
    for (const module of modules) expected.push(`dist/${module}.js`, `dist/${module}.d.ts`)
    assert.deepEqual(files.sort(), expected.sort(), pkg.name)
    const readme = await readFile(join(pkg.repository.directory, 'README.md'), 'utf8')
    const header = readme.split('## Installation')[0] ?? ''
    assert.match(header, /<img src="https:\/\/purejsimage\.com\/assets\/brand\/.+?\.png"/)
    for (const href of ['https://purejsimage.com/', pkg.homepage, 'https://purejsimage.com/docs/'])
      assert(header.includes(`href="${href}"`), `Missing ${href} in ${pkg.name}`)
    assert(
      pkg.keywords.includes('purejsimage') && pkg.keywords.includes(pkg === jimp ? 'jimp' : slug),
    )
    assert.deepEqual(readme.match(/^## .+$/gm)?.slice(0, 2), ['## Installation', '## Usage'])
    const install = readme.split('## Usage')[0]?.match(/^npm install .+$/m)?.[0]
    assert(install, `Missing install command for ${pkg.name}`)
    assert(install.endsWith(pkg.name), `Install the scoped package ${pkg.name}`)
    assert(
      (await readFile('README.md', 'utf8')).includes(install),
      `Root README must show the same command for ${pkg.name}`,
    )
  }
  console.log(
    `${pkg.name}@${pkg.version} | ${report.size} tarball bytes | ${report.unpackedSize} installed bytes`,
  )
}

async function browserExample(directory: string) {
  const entryPoints = ['browser.ts', 'worker.ts']
  for (const file of entryPoints) {
    await copyFile(join(uppy.repository.directory, 'example', file), join(directory, file))
    // A compiler with Node globals or both browser libraries can hide non-portable types.
    const lib =
      file === 'worker.ts' ? ['ES2024', 'WebWorker'] : ['ES2024', 'ESNext.Disposable', 'DOM']
    await writeFile(
      join(directory, 'browser-check.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: 'ES2023',
          module: 'NodeNext',
          types: [],
          lib,
        },
        files: [file],
      }),
    )
    execFileSync(process.execPath, [compiler, '-p', 'browser-check.json'], {
      cwd: directory,
      env,
      stdio: 'inherit',
    })
  }
  const result = await build({
    absWorkingDir: directory,
    entryPoints,
    platform: 'browser',
    target: 'es2023',
    format: 'esm',
    bundle: true,
    splitting: true,
    minify: true,
    write: false,
    outdir: 'dist',
    metafile: true,
  })
  for (const [path, input] of Object.entries(result.metafile.inputs)) {
    assert(!path.startsWith('../') && !path.endsWith('.wasm'), path)
    for (const item of input.imports) assert(!isBuiltin(item.path), item.path)
  }
  let bytes = 0
  let gzip = 0
  for (const file of result.outputFiles) {
    bytes += file.contents.length
    gzip += gzipSync(file.contents).length
  }
  console.log(
    `Uppy example including worker and all chunks | ${bytes} minified bytes | ${gzip} gzip bytes`,
  )
}

async function consumer(
  pkg: Workspace,
  hosts: string[],
  core: 'registry' | 'local',
  latest: string,
) {
  const directory = await mkdtemp(join(tmpdir(), 'purejsimage-integration-'))
  try {
    assert(
      !(await realpath(directory)).startsWith((await realpath('.')) + sep),
      'Use a temp directory outside this repository',
    )
    const cwd = { cwd: directory, env, stdio: 'inherit' } as const
    // Let a new local core minor prove compatibility before changing the published range.
    const local =
      core === 'local'
        ? {
            dependencies: { purejsimage: `file:${tarball(root)}` },
            overrides: { purejsimage: '$purejsimage' },
          }
        : {}
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ private: true, type: 'module', ...local }),
    )
    console.log(`\n${pkg.name} | ${hosts.join(', ')} | ${core} core`)
    // Do not supply core in the registry run. Its installation must follow from the tarball.
    execFileSync(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--package-lock=true',
        tarball(pkg),
        ...hosts,
        `@types/node@${root.devDependencies['@types/node']}`,
      ],
      cwd,
    )
    const modules = join(directory, 'node_modules')
    const installed = join(modules, pkg.name)
    assert.equal(await realpath(installed), installed)
    const resolveFromPackage = createRequire(join(installed, 'package.json')).resolve
    assert.equal(resolveFromPackage('purejsimage'), join(modules, 'purejsimage', 'dist/index.js'))
    const lock: unknown = JSON.parse(await readFile(join(directory, 'package-lock.json'), 'utf8'))
    assert(
      lock &&
        typeof lock === 'object' &&
        'packages' in lock &&
        lock.packages &&
        typeof lock.packages === 'object',
    )
    assert('node_modules/purejsimage' in lock.packages)
    const entry = lock.packages['node_modules/purejsimage']
    assert(entry && typeof entry === 'object' && 'version' in entry && 'integrity' in entry)
    if (core === 'local') {
      assert.equal(entry.version, root.version)
      const hash = createHash('sha512')
        .update(await readFile(tarball(root)))
        .digest('base64')
      assert.equal(
        entry.integrity,
        `sha512-${hash}`,
        'Consumer did not install the local core tarball',
      )
    } else if (entry.version !== latest) {
      console.log(
        `Resolved ${entry.version} for ${pkg.dependencies.purejsimage}. Check compatibility before adopting ${latest}.`,
      )
    }
    await copyFile(
      join(pkg.repository.directory, 'test/consumer.ts'),
      join(directory, 'consumer.ts'),
    )
    if (pkg === uppy) await browserExample(directory)
    await writeFile(
      join(directory, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          exactOptionalPropertyTypes: true,
          noUncheckedIndexedAccess: true,
          target: 'ES2023',
          module: 'NodeNext',
          types: ['node'],
          typeRoots: ['./node_modules/@types'],
        },
        files: ['consumer.ts'],
      }),
    )
    execFileSync(process.execPath, [compiler, '-p', '.'], cwd)
    execFileSync(process.execPath, ['--test', 'consumer.ts'], cwd)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const action = process.argv[2]
if (action === 'pack') {
  await mkdir(destination, { recursive: true })
  for (const pkg of workspaces) await pack(pkg)
} else if (action === 'verify') {
  await pack(root)
  const latest = execFileSync('npm', ['view', 'purejsimage', 'version'], {
    encoding: 'utf8',
  }).trim()
  console.log(`Checking purejsimage@${latest} from npm and ${tarball(root)}`)
  for (const pkg of workspaces) {
    const hosts = Object.entries(pkg.devDependencies)
      .filter(([name]) => name !== 'multer')
      .map(([name, version]) => `${name}@${version}`)
    if (pkg === jimp) hosts.push(`@types/pngjs@${root.devDependencies['@types/pngjs']}`)
    for (const core of ['registry', 'local'] as const) {
      await consumer(pkg, hosts, core, latest)
      // The default install in the README relies on npm resolving Jimp's core peer.
      if (pkg === jimp) await consumer(pkg, ['jimp@2.3.1'], core, latest)
    }
  }
} else {
  throw new Error('Expected pack or verify')
}
