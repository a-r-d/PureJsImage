import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { verifiedMerge } from '../scripts/ci-reuse.ts'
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
    expect(plan.matrix).toEqual([
      { browser: 'chromium', suite: 'changed' },
      { browser: 'firefox', suite: 'changed' },
      { browser: 'webkit', suite: 'changed' },
    ])
    expect(plan.specs).toBe('geo-showcase.pw.ts demo.pw.ts')
    expect(ciPlan(['README.md'])).toMatchObject({
      scope: 'focused',
      docsOnly: true,
      docs: true,
      matrix: [],
    })
    expect(ciPlan(['CHANGELOG.md']).tests).toContain('tests/project-contract.test.ts')
  })

  it('skips empty Firefox and WebKit jobs for Chrome-only specs', () => {
    const chrome = ['browser-tests/benchmark.pw.ts', 'browser-tests/scientific-competitors.pw.ts']
    expect(ciPlan(chrome).matrix).toEqual([{ browser: 'chromium', suite: 'changed' }])
    expect(ciPlan([...chrome, 'browser-tests/demo.pw.ts']).matrix).toEqual(
      ciPlan(['browser-tests/demo.pw.ts']).matrix,
    )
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
      '.nvmrc',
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

  it('runs known example consumers and the changed tests just once', () => {
    const plan = ciPlan([
      'examples/recipes/orientation.ts',
      'tests/orientation-recipe.test.ts',
      'examples/migrations/jimp.ts',
      'examples/migrations/sharp.ts',
      'CHANGELOG.md',
    ])
    expect(plan).toMatchObject({
      scope: 'focused',
      docsOnly: false,
      example: true,
      matrix: [],
      formats: [],
      slow: false,
    })
    expect(plan.tests.split(' ')).toEqual([
      'tests/orientation-recipe.test.ts',
      'tests/orientation-fixtures.test.ts',
      'tests/migrate-from-jimp.test.ts',
      'tests/migration-playground.test.ts',
      'tests/migrate-from-sharp.test.ts',
    ])
    expect(ciPlan(['examples/recipes/unknown.ts']).scope).toBe('full')
  })

  it('selects both migration and PDF recipe consumers', () => {
    expect(
      ciPlan(['examples/migrations/imagescript.ts', 'examples/recipes/webp-to-png.ts']),
    ).toMatchObject({
      scope: 'focused',
      example: true,
      tests: 'tests/migrate-from-imagescript.test.ts tests/pdf-logo.test.ts',
    })
  })

  it('checks integration consumers without scheduling unrelated core suites', () => {
    for (const path of [
      'packages/express/src/index.ts',
      'packages/jimp-webp/test/consumer.ts',
      'packages/node-red/editor.ts',
      'packages/uppy/package.json',
      'scripts/integrations.ts',
      'tsconfig.integration.json',
    ]) {
      expect(ciPlan([path]), path).toMatchObject({
        scope: 'focused',
        integrations: true,
        docsOnly: false,
        tests: '',
        matrix: [],
        formats: [],
        slow: false,
      })
    }
    expect(ciPlan(['packages/express/README.md'])).toMatchObject({
      scope: 'site',
      integrations: true,
    })
    expect(ciPlan(['packages/uppy/src/index.ts', 'tests/ci-scope.test.ts'])).toMatchObject({
      integrations: true,
      tests: 'tests/ci-scope.test.ts',
    })
  })

  it('runs integration consumers for full CI and the codecs the packages use', () => {
    expect(ciPlan([]).integrations).toBe(true)
    for (const path of [
      'src/index.ts',
      'src/codecs/jpeg.ts',
      'src/codecs/png.ts',
      'src/codecs/vp8.ts',
      'src/codec-entries/webp.ts',
      'docs-astro/public/assets/readme/whole-slide-viewer.jpg',
      'docs-astro/public/research/hdr-gain-maps/paired.jpg',
      'docs-astro/public/fixtures/exif/orientation-6.jpg',
      'package-lock.json',
    ]) {
      expect(ciPlan([path]).integrations, path).toBe(true)
    }
    for (const path of [
      'README.md',
      'docs-astro/src/pages/index.astro',
      'src/codecs/jpegxl.ts',
      'src/codecs/tiff.ts',
      'tests/webp.test.ts',
    ]) {
      expect(ciPlan([path]).integrations, path).toBe(false)
    }
  })

  it('selects dependent corpus formats and keeps all three compatibility browsers', () => {
    const plan = ciPlan(['src/codecs/vp8.ts', 'tests/webp.test.ts', 'CHANGELOG.md'])
    expect(plan).toMatchObject({
      scope: 'codec',
      docsOnly: false,
      formats: ['webp', 'tiff'],
      wasmFormats: ['webp'],
      slow: false,
      smoke: false,
    })
    expect(plan.matrix).toEqual(ciPlan(['docs-astro/src/demo.ts']).matrix)
    expect(ciPlan(['src/codecs/hevc-sao.ts', 'src/codec-entries/gif.ts'])).toMatchObject({
      formats: ['gif', 'heic'],
      wasmFormats: [],
    })
    expect(ciPlan(['src/codecs/jpeg2000-mq.ts']).formats).toEqual(['tiff'])
    expect(ciPlan(['src/codecs/av1-coeff.ts']).formats).toEqual([])
    const png = ciPlan(['src/codecs/png.ts'])
    expect(png.formats).toEqual(ciPlan([]).formats)
    expect(png.wasmFormats).toEqual(['png'])
    expect(png.matrix).toHaveLength(6)
    expect(png.slow).toBe(false)
  })

  it('retains JPEG XL searches on related changes and falls back for shared code', () => {
    for (const path of [
      'src/codecs/jpegxl-encoder-memory.ts',
      'src/codecs/jpeg-codestream.ts',
      'tests/jpegxl-artwork.test.ts',
    ]) {
      const plan = ciPlan(['src/codecs/bmp.ts', path])
      expect(plan.slow, path).toBe(true)
      expect(plan.smoke, path).toBe(true)
      expect(plan.matrix).toHaveLength(9)
    }
    expect(ciPlan(['src/codecs/jpeg.ts']).formats).toEqual(['jpeg', 'tiff'])
    expect(ciPlan(['src/codecs/jpegxl.ts']).formats).toEqual([])
    for (const path of [
      'src/codecs/icc.ts',
      'src/codecs/helpers.ts',
      'src/codecs/isobmff.ts',
      'src/codecs/new.ts',
      'src/codec-entries/all.ts',
    ]) {
      expect(ciPlan(['src/codecs/gif.ts', path]), path).toEqual(ciPlan([]))
    }
    expect(ciPlan(['docs/jpeg-xl.md'])).toMatchObject({ docsOnly: true, smoke: true })
    expect(ciPlan(['README.md', 'src/codecs/gif.ts']).docsOnly).toBe(false)
  })

  it('only reuses the exact successful PR merge, including both parents', async () => {
    const base = '1'.repeat(40)
    const head = '2'.repeat(40)
    const tree = '3'.repeat(40)
    const sha = '4'.repeat(40)
    const run = {
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      head_sha: head,
      status: 'completed',
      conclusion: 'success',
      display_title: `PR #74 [${sha}] Contributor title`,
    }
    const merge = { sha, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] }
    const check = (runs: unknown, commit: unknown) =>
      verifiedMerge(base, head, tree, async (path) => {
        if (path === `git/commits/${sha}`) return commit
        expect(path).toBe(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}`)
        return { workflow_runs: runs }
      })
    expect(await check([run], merge)).toBe(true)
    for (const change of [
      { conclusion: 'failure' },
      { conclusion: 'cancelled' },
      { status: 'in_progress' },
      { head_sha: base },
      { display_title: `Spoof PR #74 [${sha}]` },
      { event: 'push' },
      { path: 'other.yml' },
    ])
      expect(await check([{ ...run, ...change }, run], merge)).toBe(false)
    for (const change of [
      { sha: head },
      { tree: { sha: base } },
      { parents: [{ sha: base }] },
      { parents: [{ sha: tree }, { sha: head }] },
      { parents: [{ sha: base }, { sha: tree }] },
    ])
      expect(await check([run], { ...merge, ...change })).toBe(false)
    expect(await check([], merge)).toBe(false)
    expect(await check([run], null)).toBe(false)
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

  it('follows Vitest helper imports and falls back on shared or ambiguous consumers', () => {
    const { cwd, commit, write } = repository()
    try {
      const helper = 'tests/helpers/row-check.ts'
      const source = "import {expect} from 'vitest'\n"
      write(helper, source)
      write('tests/a.test.ts', "import './helpers/row-check.ts'")
      write('tests/b.test.ts', "await import('./helpers/row-check.ts')")
      const base = commit()
      write(helper, `${source}// changed`)
      commit()
      expect(ciPlan(changedFiles(base, cwd))).toMatchObject({
        scope: 'focused',
        tests: 'tests/a.test.ts tests/b.test.ts',
      })
      for (const [file, code] of [
        ['tests/helpers/index.ts', "export * from '../tests/helpers/row-check.ts'"],
        ['browser-tests/harness.ts', "export * from '../tests/helpers/row-check.ts'"],
        ['tests/other.test.ts', ["await import('./helpers", "' + name)"].join('/')],
        ['tests/glob.test.ts', ["import.meta.glob('./helpers", "*.ts')"].join('/')],
      ] as const) {
        write(file, code)
        const shared = commit()
        write(helper, `${source}// ${file}`)
        commit()
        expect(ciPlan(changedFiles(shared, cwd)).scope).toBe('full')
        write(file, '')
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('recognizes the TIFF recipe alias from #74 but rejects other config edits', () => {
    const { cwd, commit, write } = repository()
    try {
      const config = (paths: Record<string, string[]>, strict = true) =>
        write('tsconfig.json', JSON.stringify({ compilerOptions: { strict, paths } }))
      const alias = { 'purejsimage/codecs/tiff': ['./src/codec-entries/tiff.ts'] }
      write(
        'package.json',
        JSON.stringify({
          exports: { './codecs/tiff': { import: './dist/codec-entries/tiff.js' } },
        }),
      )
      config({})
      const base = commit()
      write('examples/recipes/tiff-page-recipe.ts', 'recipe')
      write('tests/tiff-page-recipe.test.ts', 'test')
      config(alias)
      const recipe = commit()
      for (const event of ['push', 'pull_request']) {
        expect(ciPlan(changedFiles(base, cwd, event))).toMatchObject({
          scope: 'focused',
          example: true,
          tests: 'tests/tiff-page-recipe.test.ts',
          docsOnly: false,
        })
      }
      expect(changedFiles(base, cwd, 'schedule')).toEqual([])
      expect(changedFiles(base, cwd, 'workflow_dispatch')).toEqual([])
      config(alias, false)
      commit()
      expect(ciPlan(changedFiles(base, cwd, 'push')).scope).toBe('full')
      config({ 'purejsimage/codecs/tiff': ['./src/other.ts'] })
      write('examples/recipes/tiff-page-recipe.ts', 'edited')
      commit()
      for (const start of [base, recipe])
        expect(ciPlan(changedFiles(start, cwd, 'push')).scope).toBe('full')
      config({ 'purejsimage/codecs/private': ['./src/codec-entries/private.ts'] })
      commit()
      expect(ciPlan(changedFiles(base, cwd, 'push')).scope).toBe('full')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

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
