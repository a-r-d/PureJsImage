import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { matchesGlob } from 'node:path'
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
}

// Only leaf tests and documentation can narrow a run. One unknown path wins over
// every other file in the diff, including when a PR mixes tests and library code.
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

  if (docs || (!tests.size && !specs.length)) {
    tests.add('tests/project-contract.test.ts')
    tests.add('tests/docs-reference.test.ts')
  }
  return {
    scope: 'focused',
    matrix: specs.length ? [{ browser: 'all', suite: 'changed' }] : [],
    specs: specs.join(' '),
    tests: [...tests].join(' '),
    docs,
  }
}

// Actions checks out the proposed merge. Compare its tree to the exact base it
// was built on. Git's NUL-delimited raw records include modes and have no API
// pagination limit. Deletions (including renames) and symlinks need full CI.
export const changedFiles = (base: string, cwd = process.cwd()): string[] => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  if (!base || git('rev-parse', 'HEAD^1').trim() !== base) return []
  const fields = git('diff', '--raw', '-z', '--no-renames', 'HEAD^1', 'HEAD', '--').split('\0')
  if (fields.pop() !== '' || fields.length % 2 !== 0) return []
  const paths: string[] = []
  for (let i = 0; i < fields.length; i += 2) {
    const header = fields[i]
    const path = fields[i + 1]
    if (!header || !path || !/^:(?:000000|100644) 100644 \w+ \w+ [AM]$/u.test(header)) return []
    paths.push(path)
  }
  return paths
}

if (import.meta.main) {
  let paths: string[] = []
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    try {
      paths = changedFiles(process.env.BASE_SHA ?? '')
    } catch {
      console.warn('Could not verify the pull request diff. Running full CI.')
    }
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
