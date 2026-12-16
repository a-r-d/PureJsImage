import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { matchesGlob } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { browserFiles, chromiumOnly } from './browser-files.ts'
import { canReuseChecks, record } from './ci-reuse.ts'
import { slowShardCount } from './test-schedule.ts'

const browsers = ['chromium', 'firefox', 'webkit']
const matrix = (suites: string[]) =>
  suites.flatMap((suite) => browsers.map((browser) => ({ browser, suite })))

const formats = ['jpeg', 'png', 'webp', 'tiff', 'gif', 'bmp', 'heic']
const wasmFormats = ['jpeg', 'png', 'webp']
const full = {
  scope: 'full',
  matrix: matrix(['compatibility', 'pipeline', 'photos']),
  specs: '',
  tests: '',
  docs: false,
  docsOnly: false,
  example: false,
  integrations: true,
  formats,
  wasmFormats,
  slow: true,
  smoke: true,
}

// Only examples with known consumers get focused checks. The rest get full CI.
const exampleTests: Record<string, string[]> = {
  'examples/recipes/flatten.ts': ['flatten-recipe'],
  'examples/recipes/orientation.ts': ['orientation-recipe', 'orientation-fixtures'],
  'examples/recipes/watermark.ts': ['watermark-recipe'],
  'examples/recipes/logo-variants.ts': ['logo-variants'],
  'examples/recipes/tiff-page-recipe.ts': ['tiff-page-recipe'],
  'examples/recipes/webp-to-png.ts': ['pdf-logo'],
  'examples/migrations/imagescript.ts': ['migrate-from-imagescript'],
  'examples/migrations/jimp.ts': ['migrate-from-jimp', 'migration-playground'],
  'examples/migrations/sharp.ts': ['migrate-from-sharp', 'migration-playground'],
  'examples/migrations/lambda.ts': ['lambda-thumbnail'],
  'examples/migrations/playground/recipes.ts': ['migration-playground'],
  'examples/image-endpoints/app/api/thumbnail/route.ts': ['image-endpoints'],
  'examples/image-endpoints/thumbnail.ts': ['image-endpoints'],
  'examples/image-endpoints/worker.ts': ['image-endpoints'],
  'examples/jimp-webp/format.ts': ['jimp-webp'],
  'examples/react-upload/photo.ts': ['react-upload'],
}

// TIFF embeds JPEG, JPEG 2000 and WebP. Every JS corpus round-trips through PNG.
// JPEG XL also reconstructs JPEG streams and its browser pipeline exports PNG.
const codecFamily = (path: string) => {
  if (path === 'src/codec-entries/experimental/heic.ts') return 'heic'
  const match = /^src\/(?:codecs|codec-entries)\/(\w+)(?:-[\w-]+)?\.ts$/u.exec(path)
  const name = match?.[1]
  if (name === 'hevc' || name === 'heif') return 'heic'
  if (name === 'vp8') return 'webp'
  if (name === 'av1') return 'avif'
  if (
    name &&
    (formats.includes(name) ||
      ['jpegxl', 'jpeg2000', 'avif', 'hdr', 'ico', 'netpbm', 'tga', 'qoi'].includes(name))
  )
    return name
  return undefined
}

export const ciPlan = (paths: readonly string[]) => {
  if (!paths.length || paths.length > 100) return full
  const tests = new Set<string>()
  const specs: string[] = []
  const codecs = new Set<string>()
  let docs = false
  let site = false
  let example = false
  let integrations = false
  for (const path of paths) {
    if (!/^[a-zA-Z0-9_./-]+$/u.test(path) || path.length > 250) return full
    if (path === 'CHANGELOG.md') continue
    const codec = codecFamily(path)
    const related = exampleTests[path]
    if (codec) {
      codecs.add(codec)
      if (['jpeg', 'png', 'webp'].includes(codec)) integrations = true
    } else if (
      path.startsWith('packages/') ||
      /^(scripts\/integrations[\w-]*\.ts|tsconfig\.integration[\w.-]*\.json)$/u.test(path)
    ) {
      integrations = true
      // Astro builds the integration pages from the workspace READMEs.
      if (/^packages\/[^/]+\/README\.md$/u.test(path)) site = true
    } else if (path.startsWith('examples/') && related) {
      example = true
      for (const name of related) tests.add(`tests/${name}.test.ts`)
    } else if (/^tests\/[\w-]+\.test\.ts$/u.test(path)) tests.add(path)
    else if (/^browser-tests\/[\w-]+\.pw\.ts$/u.test(path)) {
      if (path === 'browser-tests/viewer-benchmarks.pw.ts') return full
      specs.push(path.slice('browser-tests/'.length))
    } else if (path.startsWith('docs-astro/src/') || path.startsWith('docs-astro/public/')) {
      site = true
      if (
        path === 'docs-astro/public/assets/readme/whole-slide-viewer.jpg' ||
        path === 'docs-astro/public/research/hdr-gain-maps/paired.jpg' ||
        path === 'docs-astro/public/fixtures/exif/orientation-6.jpg'
      )
        integrations = true
    } else if (/^(README|CONTRIBUTING|docs\/.+|examples\/.+\/README)\.md$/u.test(path)) {
      docs = true
    } else return full
  }

  const smoke = paths.some((path) =>
    /^(tests\/jpegxl|docs\/(jpeg-xl|architecture\/jpegxl|codecs\/jpegxl))/u.test(path),
  )
  const selected = { ...full, formats: [], wasmFormats: [], slow: false, smoke, integrations }
  if (site || codecs.size) {
    if (site && tests.size) return full
    const slow =
      codecs.has('jpegxl') ||
      codecs.has('jpeg') ||
      [...tests].some((path) => path.startsWith('tests/jpegxl'))
    const suites = ['compatibility']
    for (const suite of ['pipeline', 'photos']) {
      const { testMatch } = browserFiles(suite)
      if (
        slow ||
        (suite === 'pipeline' && codecs.has('png')) ||
        specs.some((spec) => testMatch.some((glob) => matchesGlob(spec, glob)))
      )
        suites.push(suite)
    }
    if (codecs.has('jpeg') || codecs.has('jpeg2000') || codecs.has('webp')) codecs.add('tiff')
    return {
      ...selected,
      scope: codecs.size ? 'codec' : 'site',
      matrix: matrix(suites),
      formats: formats.filter((name) => codecs.has('png') || codecs.has(name)),
      wasmFormats: wasmFormats.filter((name) => codecs.has(name)),
      slow,
      smoke: smoke || slow,
    }
  }

  const docsOnly = !tests.size && !specs.length && !integrations
  if (docs || docsOnly) {
    tests.add('tests/project-contract.test.ts')
    tests.add('tests/docs-reference.test.ts')
  }
  if (paths.includes('README.md')) tests.add('tests/package-metrics.test.ts')
  const crossBrowser = specs.some((spec) => !chromiumOnly.some((glob) => matchesGlob(spec, glob)))
  return {
    ...selected,
    scope: 'focused',
    matrix: specs.length
      ? (crossBrowser ? browsers : ['chromium']).map((browser) => ({ browser, suite: 'changed' }))
      : [],
    specs: specs.join(' '),
    tests: [...tests].join(' '),
    docs,
    docsOnly,
    example,
  }
}

// A recipe may need a new TypeScript alias for an existing public codec.
// Compare the entire remaining configuration, including every previous alias.
const addsCodecAliases = (before: unknown, after: unknown, pkg: unknown): boolean => {
  if (
    !record(before) ||
    !record(after) ||
    !record(pkg) ||
    !record(pkg.exports) ||
    !record(before.compilerOptions) ||
    !record(after.compilerOptions)
  )
    return false
  const previous = before.compilerOptions.paths
  const next = after.compilerOptions.paths
  if (!record(previous) || !record(next)) return false
  const additions = Object.keys(next).filter((key) => !Object.hasOwn(previous, key))
  for (const key of additions) {
    const id = /^purejsimage\/codecs\/([a-z0-9]+)$/u.exec(key)?.[1]
    const entry = pkg.exports[`./codecs/${id}`]
    if (
      !id ||
      !record(entry) ||
      entry.import !== `./dist/codec-entries/${id}.js` ||
      !isDeepStrictEqual(next[key], [`./src/codec-entries/${id}.ts`])
    )
      return false
    delete next[key]
  }
  return additions.length > 0 && isDeepStrictEqual(before, after)
}

// The README ships in the npm package. A text edit changes the same byte count
// in three generated files. Only discount that exact change, and only while the
// rounded size shown on the performance page stays the same.
const metrics = [
  'benchmark/generated/package-metrics.json',
  'docs-astro/src/data/package-metrics.json',
  'docs-astro/src/data/documentation-data.json',
]

const matchesSizeChange = (before: unknown, after: unknown, delta: number): boolean => {
  if (!record(before)) return false
  const summary = record(before.sizes) ? before.sizes.installedPackage : undefined
  const entry = summary ?? before.package
  const key = summary ? 'bytes' : 'unpackedPackageBytes'
  if (!record(entry)) return false
  const bytes = entry[key]
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes)) return false
  const display = (value: number) => (value / 1024 / 1024).toFixed(1)
  if (display(bytes) !== display(bytes + delta)) return false
  entry[key] = bytes + delta
  return isDeepStrictEqual(before, after)
}

// Compare the entire push, or the proposed merge against its first parent.
// NUL-delimited raw records include modes. Renames include a deletion.
export const changedFiles = (
  base: string,
  cwd = process.cwd(),
  event = 'pull_request',
): string[] => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  if (!/^[0-9a-f]{40}$/u.test(base) || /^0+$/u.test(base)) return []
  if (event !== 'push' && event !== 'pull_request') return []
  if (event === 'pull_request' && git('rev-parse', 'HEAD^1').trim() !== base) return []
  const fields = git('diff', '--raw', '-z', '--no-renames', base, 'HEAD', '--').split('\0')
  if (fields.pop() !== '' || fields.length % 2 !== 0) return []
  const paths: string[] = []
  for (let i = 0; i < fields.length; i += 2) {
    const header = fields[i]
    const path = fields[i + 1]
    if (!header || !path || !/^:(?:000000|100644) 100644 \w+ \w+ [AM]$/u.test(header)) return []
    paths.push(path)
  }
  if (paths.length > 100) return []
  // Only narrow an edit to an existing Vitest-only helper. Look up every reference,
  // including literal dynamic imports. A barrel, shared helper, build entry or
  // browser consumer makes the graph ambiguous, so keep full validation.
  const helper = paths.length === 1 ? paths[0] : undefined
  const stem = helper && /^tests\/helpers\/([\w-]+)\.ts$/u.exec(helper)?.[1]
  if (helper && stem && fields[0]?.endsWith(' M')) {
    for (const revision of [base, 'HEAD']) {
      if (!/^import .+ from ['"]vitest['"]$/mu.test(git('show', `${revision}:${helper}`))) return []
    }
    // A computed helper name or a glob can hide a dependency on this file.
    // Include such references in the scan even when they don't name the helper.
    const computedHelper = /helpers[/][^,]*([$][{]|[+]|[*])/u
    const matches = git(
      'grep',
      '-l',
      '-z',
      '-E',
      '-e',
      stem,
      '-e',
      computedHelper.source,
      'HEAD',
      '--',
      '*.ts',
      '*.tsx',
      '*.mts',
      '*.cts',
      '*.js',
      '*.mjs',
      '*.cjs',
      '*.astro',
    )
    const consumers = matches
      .split('\0')
      .filter(Boolean)
      .map((path) => path.slice('HEAD:'.length))
    if (!consumers.length) return []
    const literal = ['./helpers', `${stem}.ts`].join('/')
    for (const path of consumers) {
      if (!/^tests\/[\w-]+\.test\.ts$/u.test(path)) return []
      const source = git('show', `HEAD:${path}`)
      if (!source.includes(literal) || computedHelper.test(source)) return []
    }
    return consumers
  }
  if (
    paths.includes('tsconfig.json') &&
    paths.some((path) => path.startsWith('examples/recipes/') && exampleTests[path])
  ) {
    if (
      !addsCodecAliases(
        JSON.parse(git('show', `${base}:tsconfig.json`)),
        JSON.parse(git('show', 'HEAD:tsconfig.json')),
        JSON.parse(git('show', `${base}:package.json`)),
      )
    )
      return []
    paths.splice(paths.indexOf('tsconfig.json'), 1)
  }
  if (paths.includes('README.md') && metrics.every((path) => paths.includes(path))) {
    const size = (rev: string) => Number(git('cat-file', '-s', `${rev}:README.md`))
    const delta = size('HEAD') - size(base)
    for (const path of metrics) {
      const before: unknown = JSON.parse(git('show', `${base}:${path}`))
      const after: unknown = JSON.parse(git('show', `HEAD:${path}`))
      if (!matchesSizeChange(before, after, delta)) return []
    }
    return paths.filter((path) => !metrics.includes(path))
  }
  return paths
}

export function browserShards(
  matrix: readonly { browser: string; suite: string }[],
  exhaustive: boolean,
) {
  return matrix.flatMap(({ browser, suite }) => {
    // The compact photos fit alongside the pipeline. Only combine jobs when
    // both suites were selected for the same browser.
    if (!exhaustive && (suite === 'photos' || suite === 'pipeline')) {
      const other = suite === 'photos' ? 'pipeline' : 'photos'
      if (matrix.some((job) => job.browser === browser && job.suite === other)) {
        if (suite === 'photos') return []
        suite = 'jpegxl'
      }
    }
    const total = suite === 'compatibility' || suite === 'pipeline' || suite === 'jpegxl' ? 2 : 1
    return Array.from({ length: total }, (_, index) => ({
      browser,
      suite,
      shard: index + 1,
      total,
    }))
  })
}

if (import.meta.main) {
  let paths: string[] = []
  try {
    paths = changedFiles(
      process.env.BASE_SHA ?? '',
      process.cwd(),
      process.env.GITHUB_EVENT_NAME ?? '',
    )
  } catch {
    console.warn('Could not verify the changed files. Running full CI.')
  }
  const selected = ciPlan(paths)
  const reused = selected.scope !== 'full' && (await canReuseChecks())
  const plan = {
    ...selected,
    reused,
    matrix: browserShards(selected.matrix, process.env.PUREJSIMAGE_JPEGXL_EXHAUSTIVE === '1'),
    slowShards: Array.from({ length: slowShardCount }, (_, i) => `${i + 1}/${slowShardCount}`),
  }
  console.log(plan)
  if (process.env.GITHUB_OUTPUT) {
    for (const [key, value] of Object.entries(plan)) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `${key}=${Array.isArray(value) ? JSON.stringify(value) : value}\n`,
      )
    }
  }
}
