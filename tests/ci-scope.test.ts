import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedFiles, ciPlan } from '../scripts/ci-scope.ts'

describe('CI on pull requests and pushes', () => {
  it('runs just the edited Vitest files, even with a changelog and a slow test', () => {
    const files = ['tests/react-upload.test.ts', 'tests/jpegxl-artwork.test.ts']
    expect(ciPlan([...files, 'CHANGELOG.md'])).toMatchObject({
      scope: 'focused',
      tests: files.join(' '),
      docs: false,
      docsOnly: false,
      matrix: [],
    })
  })

  it('keeps documentation checks alongside changed tests and browser specs', () => {
    const plan = ciPlan([
      'CHANGELOG.md',
      'docs/jimp-parity.md',
      'tests/jimp-parity.test.ts',
      'examples/jpeg-upload/README.md',
      'browser-tests/geo-showcase.pw.ts',
      'browser-tests/demo.pw.ts',
    ])
    expect(plan.scope).toBe('focused')
    expect(plan.docs).toBe(true)
    expect(plan.docsOnly).toBe(false)
    expect(plan.tests.split(' ')).toEqual([
      'tests/jimp-parity.test.ts',
      'tests/project-contract.test.ts',
      'tests/docs-reference.test.ts',
    ])
    expect(plan.matrix).toEqual([{ browser: 'all', suite: 'changed' }])
    expect(plan.specs).toBe('geo-showcase.pw.ts demo.pw.ts')
    expect(ciPlan(['README.md'])).toMatchObject({
      scope: 'focused',
      docsOnly: true,
      docs: true,
      matrix: [],
    })
    expect(ciPlan(['CHANGELOG.md']).tests).toContain('tests/project-contract.test.ts')
  })

  it('tests the site in every engine and retains any edited heavy suite', () => {
    const files = ['CHANGELOG.md', 'docs-astro/src/scripts/demo.ts', 'browser-tests/demo.pw.ts']
    const plan = ciPlan(files)
    expect(plan.scope).toBe('site')
    expect(plan.matrix).toEqual(
      ['chromium', 'firefox', 'webkit'].map((browser) => ({
        browser,
        suite: 'compatibility',
      })),
    )
    expect(ciPlan([...files, 'browser-tests/jpegxl-pipeline.pw.ts']).matrix).toHaveLength(6)
  })

  it('runs full CI on missing, large, unrecognized and mixed diffs', () => {
    const full = ciPlan([])
    expect(full.scope).toBe('full')
    expect(full.matrix).toHaveLength(9)
    const test = 'tests/image-endpoints.test.ts'
    expect(ciPlan(Array.from({ length: 301 }, () => test))).toEqual(full)
    for (const path of [
      'src/index.ts',
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      '.github/workflows/ci.yml',
      'tests/helpers/jpegxl-parity.ts',
      'tests/fixtures/input.png',
      'browser-tests/demo-harness.ts',
      'tests/foo\nbar.test.ts',
      'tests/foo*.test.ts',
      'docs-astro/astro.config.ts',
      'unknown',
    ]) {
      expect(ciPlan([test, 'CHANGELOG.md', path]), path).toEqual(full)
    }
  })

  const repository = () => {
    const cwd = mkdtempSync(join(tmpdir(), 'pji-ci-'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    git('init', '-q')
    const write = (file: string, content: string) => {
      const path = join(cwd, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
    const commit = () => {
      git('add', '.')
      git(
        '-c',
        'user.name=CI',
        '-c',
        'user.email=ci@example.com',
        'commit',
        '--no-gpg-sign',
        '-qm',
        'test',
      )
      return git('rev-parse', 'HEAD')
    }
    return { cwd, commit, write }
  }

  it('uses the base tree and treats a rename out of source as a deletion', () => {
    const { cwd, commit, write } = repository()
    try {
      write('source.ts', 'source')
      write('CHANGELOG.md', 'first')
      const base = commit()
      write('CHANGELOG.md', 'second')
      write('tests/new.test.ts', 'test')
      const next = commit()
      expect(changedFiles(base, cwd)).toEqual(['CHANGELOG.md', 'tests/new.test.ts'])
      expect(changedFiles(next, cwd)).toEqual([])
      renameSync(join(cwd, 'source.ts'), join(cwd, 'tests/other.test.ts'))
      commit()
      expect(changedFiles(next, cwd)).toEqual([])
      expect(changedFiles(next, cwd, 'push')).toEqual([])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('checks the whole push even if only the last commit changes documentation', () => {
    const { cwd, commit, write } = repository()
    try {
      write('README.md', 'first')
      const base = commit()
      write('src/index.ts', 'export {}')
      const middle = commit()
      write('README.md', 'other')
      commit()
      expect(ciPlan(changedFiles(middle, cwd, 'push')).docsOnly).toBe(true)
      expect(ciPlan(changedFiles(base, cwd, 'push')).scope).toBe('full')
      expect(changedFiles(base, cwd, 'pull_request')).toEqual([])
      expect(changedFiles('0'.repeat(40), cwd, 'push')).toEqual([])
      expect(changedFiles(middle, cwd, 'unexpected')).toEqual([])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('only treats exact README byte changes in all three records as documentation', () => {
    const { cwd, commit, write } = repository()
    const revision = (readme: string, bytes: number, version = '1') => {
      write('README.md', readme)
      const metrics = JSON.stringify({ package: { unpackedPackageBytes: bytes, version } })
      write('benchmark/generated/package-metrics.json', metrics)
      write('docs-astro/src/data/package-metrics.json', metrics)
      write(
        'docs-astro/src/data/documentation-data.json',
        JSON.stringify({ sizes: { installedPackage: { bytes } } }),
      )
      return commit()
    }
    try {
      const base = revision('a', 11_147_917)
      const docs = revision('aé', 11_147_919)
      for (const event of ['push', 'pull_request']) {
        expect(ciPlan(changedFiles(base, cwd, event))).toMatchObject({
          scope: 'focused',
          docsOnly: true,
          docs: true,
          matrix: [],
        })
      }
      const wrong = revision('abcde', 11_147_920)
      expect(ciPlan(changedFiles(docs, cwd, 'push')).scope).toBe('full')
      revision('abcdef', 11_147_921, '2')
      expect(ciPlan(changedFiles(wrong, cwd, 'push')).scope).toBe('full')
      const nearBoundary = revision('a', 52_428)
      revision('ab', 52_429)
      expect(ciPlan(changedFiles(nearBoundary, cwd, 'push')).scope).toBe('full')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
