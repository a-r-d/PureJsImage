import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { matchesGlob } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { browserFiles } from './browser-files.ts'

const browsers = ['chromium', 'firefox', 'webkit']
const matrix = (suites: string[]) =>
  suites.flatMap((suite) => browsers.map((browser) => ({ browser, suite })))

const full = {
  scope: 'full',
  matrix: matrix(['compatibility', 'pipeline', 'photos']),
  specs: '',
  tests: '',
  docs: false,
  docsOnly: false,
}

// Only leaf tests and documentation can narrow a run. One unknown path wins over
// every other file in the diff, including when a push mixes tests and library code.
export const ciPlan = (paths: readonly string[]) => {
  if (!paths.length || paths.length > 100) return full
  const tests = new Set<string>()
  const specs: string[] = []
  let docs = false
  let site = false
  for (const path of paths) {
    if (!/^[a-zA-Z0-9_./-]+$/u.test(path) || path.length > 250) return full
    if (path === 'CHANGELOG.md') continue
    if (/^tests\/[\w-]+\.test\.ts$/u.test(path)) tests.add(path)
    else if (/^browser-tests\/[\w-]+\.pw\.ts$/u.test(path)) {
      if (path === 'browser-tests/viewer-benchmarks.pw.ts') return full
      specs.push(path.slice('browser-tests/'.length))
    } else if (path.startsWith('docs-astro/src/') || path.startsWith('docs-astro/public/')) {
      site = true
    } else if (/^(README|CONTRIBUTING|docs\/.+|examples\/.+\/README)\.md$/u.test(path)) {
      docs = true
    } else return full
  }

  if (site) {
    // Site changes can affect any demo. Don't drop a heavy spec edited alongside one.
    const suites = ['compatibility']
    for (const suite of ['pipeline', 'photos']) {
      const { testMatch } = browserFiles(suite)
      if (specs.some((spec) => testMatch.some((glob) => matchesGlob(spec, glob))))
        suites.push(suite)
    }
    // The site job runs the fast tier. A mixed change may also include a slow test.
    if (tests.size) return full
    return { ...full, scope: 'site', matrix: matrix(suites) }
  }

  const docsOnly = !tests.size && !specs.length
  if (docs || docsOnly) {
    tests.add('tests/project-contract.test.ts')
    tests.add('tests/docs-reference.test.ts')
  }
  if (paths.includes('README.md')) tests.add('tests/package-metrics.test.ts')
  return {
    scope: 'focused',
    matrix: specs.length ? [{ browser: 'all', suite: 'changed' }] : [],
    specs: specs.join(' '),
    tests: [...tests].join(' '),
    docs,
    docsOnly,
  }
}

// The README ships in the npm package. A text edit changes the same byte count
// in three generated files. Only discount that exact change, and only while the
// rounded size shown on the performance page stays the same.
const metrics = [
  'benchmark/generated/package-metrics.json',
  'docs-astro/src/data/package-metrics.json',
  'docs-astro/src/data/documentation-data.json',
]

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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
  const plan = ciPlan(paths)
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
