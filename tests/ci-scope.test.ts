import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedFiles, ciPlan } from '../scripts/ci-scope.ts'

describe('pull request CI', () => {
  it('runs just the edited Vitest files, even with a changelog and a slow test', () => {
    const files = ['tests/react-upload.test.ts', 'tests/jpegxl-artwork.test.ts']
    expect(ciPlan([...files, 'CHANGELOG.md'])).toMatchObject({
      scope: 'focused',
      tests: files.join(' '),
      docs: false,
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
    expect(plan.tests.split(' ')).toEqual([
      'tests/jimp-parity.test.ts',
      'tests/project-contract.test.ts',
      'tests/docs-reference.test.ts',
    ])
    expect(plan.matrix).toEqual([{ browser: 'all', suite: 'changed' }])
    expect(plan.specs).toBe('geo-showcase.pw.ts demo.pw.ts')
    expect(ciPlan(['README.md']).matrix).toEqual([])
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

  it('uses the base tree and treats a rename out of source as a deletion', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'pji-ci-'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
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
    try {
      git('init', '-q')
      mkdirSync(join(cwd, 'tests'))
      writeFileSync(join(cwd, 'source.ts'), 'source')
      writeFileSync(join(cwd, 'CHANGELOG.md'), 'first')
      const base = commit()
      writeFileSync(join(cwd, 'CHANGELOG.md'), 'second')
      writeFileSync(join(cwd, 'tests/new.test.ts'), 'test')
      const next = commit()
      expect(changedFiles(base, cwd)).toEqual(['CHANGELOG.md', 'tests/new.test.ts'])
      expect(changedFiles(next, cwd)).toEqual([])
      renameSync(join(cwd, 'source.ts'), join(cwd, 'tests/other.test.ts'))
      commit()
      expect(changedFiles(next, cwd)).toEqual([])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
