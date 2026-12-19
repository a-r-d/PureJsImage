import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, matchesGlob, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { avifCorpusRevision, avifFixtures } from '../benchmark/avif/corpus.ts'
import competitorLanePackageJson from '../benchmark/competitors-js/package.json' with {
  type: 'json',
}
import corpusManifest from '../benchmark/corpus/manifest.json' with { type: 'json' }
import { readCompatibilityManifest } from '../benchmark/heif/compatibility/corpus.ts'
import { heifBenchmarkFixtures } from '../benchmark/heif/corpus.ts'
import { jpegCompatibilityFixtureIds } from '../benchmark/jpeg/corpus.ts'
import tiffReport from '../benchmark/results/tiff-competitor-conformance.json' with { type: 'json' }
import viewerLanePackageJson from '../benchmark/viewers/package.json' with { type: 'json' }
import { workflows, workflowsForProfile } from '../benchmark/workflows.ts'
import capabilityManifestJson from '../capabilities/manifest.json' with { type: 'json' }
import documentationData from '../docs-astro/src/data/documentation-data.json' with { type: 'json' }
import packageMetrics from '../docs-astro/src/data/package-metrics.json' with { type: 'json' }
import { webCodecCharts } from '../docs-astro/src/data/web-codec-charts.ts'
import packageJson from '../package.json' with { type: 'json' }
import { browserFiles } from '../scripts/browser-files.ts'
import { bundleSizeBudgets } from '../scripts/bundle-size-budgets.ts'
import {
  commonCompetitorCodecs,
  createCompetitorBundleTargets,
  createPureJsImageEntryTargets,
} from '../scripts/bundle-size-config.ts'
import { parseCapabilityManifest } from '../scripts/capability-manifest.ts'
import { ciPlan } from '../scripts/ci-scope.ts'
import * as analysisApi from '../src/analysis/index.ts'
import * as measurementApi from '../src/analysis/measurements/index.ts'
import * as analysisProjectApi from '../src/analysis/project-entry.ts'
import * as analysisResultsApi from '../src/analysis/results.ts'
import * as analysisRoiApi from '../src/analysis/roi-entry.ts'
import * as analysisRuntimeApi from '../src/analysis/runtime.ts'
import * as browserPublicApi from '../src/browser.ts'
import { allCodecs } from '../src/codec-entries/all.ts'
import {
  experimentalHeicCodec,
  experimentalHeifCodec,
} from '../src/codec-entries/experimental/heic.ts'
import { openGifAnimation } from '../src/codec-entries/gif.ts'
import { allWebCodecs } from '../src/codec-entries/web.ts'
import * as publicApi from '../src/index.ts'
import * as pathologyApi from '../src/pathology/index.ts'
import * as scientificApi from '../src/scientific/index.ts'
import * as omeZarrWriter from '../src/scientific/ome-zarr/index.ts'
import * as allScientificReaders from '../src/scientific/readers/all.ts'
import * as enviReaderApi from '../src/scientific/readers/envi.ts'
import * as gsfReaderApi from '../src/scientific/readers/gsf.ts'
import * as omeTiffReaderApi from '../src/scientific/readers/ome-tiff.ts'
import * as httpRangeApi from '../src/sources/http-range.ts'
import * as tiffApi from '../src/tiff/index.ts'
import buildTsconfig from '../tsconfig.build.json' with { type: 'json' }
import rootTsconfig from '../tsconfig.json' with { type: 'json' }

const capabilityManifest = parseCapabilityManifest(capabilityManifestJson)
const pureJsImageEntryTargets = createPureJsImageEntryTargets(capabilityManifest)
const competitorBundleTargets = createCompetitorBundleTargets(capabilityManifest)

/** Source modules, relative to `src`, that load when the entry loads. Dynamic imports are skipped. */
const staticRuntimeModules = (entry: string): readonly string[] => {
  const pending = [resolve(entry)]
  const visited = new Set<string>()
  while (pending.length > 0) {
    const path = pending.pop()
    if (!path || visited.has(path)) continue
    visited.add(path)
    const source = readFileSync(path, 'utf8')
    const declarations = source.matchAll(
      /(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s+from\s+['"](\.[^'"]+)['"]/g,
    )
    for (const declaration of declarations) {
      const clause = declaration[1]
      const specifier = declaration[2]
      if (!clause || !specifier || clause.trimStart().startsWith('type ')) continue
      pending.push(resolve(dirname(path), specifier))
    }
    for (const sideEffectImport of source.matchAll(/(?:^|\n)\s*import\s+['"](\.[^'"]+)['"]/g)) {
      const specifier = sideEffectImport[1]
      if (specifier) pending.push(resolve(dirname(path), specifier))
    }
  }
  const sourceRoot = resolve('src')
  return [...visited].map((path) => relative(sourceRoot, path))
}

describe('package contract', () => {
  it('does not publish unusable source maps without source files', () => {
    expect(buildTsconfig.compilerOptions.sourceMap).toBe(false)
    expect(buildTsconfig.compilerOptions.declarationMap).toBe(false)
    expect(packageJson.files).not.toContain('src')
  })

  it('has no production dependencies', () => {
    expect('dependencies' in packageJson).toBe(false)
    expect('optionalDependencies' in packageJson).toBe(false)
  })

  it('uses bounded Rust/WASM stacks and traps on panics', () => {
    for (const source of [
      'wasm/jpeg-decoder/src/lib.rs',
      'wasm/jpeg-encoder/src/lib.rs',
      'wasm/png-codec/src/lib.rs',
      'wasm/webp-codec/src/lib.rs',
      'wasm/avif-decoder/src/lib.rs',
    ]) {
      const rust = readFileSync(source, 'utf8')
      expect(rust).toContain('core::arch::wasm32::unreachable()')
      expect(rust).not.toMatch(/fn panic[\s\S]*loop \{\}/)
    }
    for (const source of [
      'scripts/build-wasm-jpeg.ts',
      'scripts/build-wasm-png.ts',
      'scripts/build-wasm-webp.ts',
      'scripts/build-wasm-avif.ts',
    ]) {
      expect(readFileSync(source, 'utf8')).toContain('-zstack-size=131072')
    }
  })

  it('runs the strict source-lifetime suite in one full test pass', () => {
    expect(packageJson.scripts.check.match(/npm test/g)).toHaveLength(1)
    expect(packageJson.scripts.check).not.toContain('test:hostile-source')
    expect(packageJson.scripts).not.toHaveProperty('test:hostile-source')
  })

  it('keeps each browser test file in exactly one CI suite', () => {
    const suites = ['compatibility', 'pipeline', 'photos'].map(browserFiles)
    const compact = ['compatibility', 'jpegxl'].map(browserFiles)
    const full = browserFiles()
    for (const file of globSync('browser-tests/**/*.pw.ts')) {
      const selected = ({ testMatch, testIgnore }: typeof full) =>
        testMatch.some((pattern) => matchesGlob(file, pattern)) &&
        !testIgnore.some((pattern) => matchesGlob(file, pattern))
      expect(suites.filter(selected), file).toHaveLength(selected(full) ? 1 : 0)
      expect(compact.filter(selected), file).toHaveLength(selected(full) ? 1 : 0)
    }
    expect(() => browserFiles('missing')).toThrow('Unknown browser suite')
  })

  it('centers public positioning on portable low-memory image processing', () => {
    const readme = readFileSync('README.md', 'utf8')
    const docsHome = readFileSync('docs-astro/src/pages/index.astro', 'utf8')
    const scientificPlatform = readFileSync(
      'docs-astro/src/pages/scientific/platform.astro',
      'utf8',
    )
    const specification = readFileSync('docs/architecture/project-spec.md', 'utf8')
    const roadmap = readFileSync('ROADMAP.md', 'utf8')

    expect(packageJson.description).toBe(
      'Portable image codecs and low-memory raster processing in strict TypeScript',
    )
    expect(readme).toContain('## Choose the API for your data')
    expect(readme).toContain('Node.js and modern browsers')
    expect(readme).toContain('first-party TypeScript codecs')
    expect(readme).toContain('no runtime dependency tree, native addon or system executable')
    expect(readme).toContain('source-sized RGBA buffers')
    expect(readme).toContain('process rows, strips, tiles or regions')
    expect(readme).toContain('that the output is correct before reporting speed')
    expect(readme).toContain('You import and register them yourself')
    expect(readme).toContain('the default TypeScript path never loads them')
    expect(readme).toContain('[Image codecs and processing](#ordinary-image-pipeline)')
    expect(readme).toContain('[Scientific datasets](#scientific-datasets)')
    expect(readme).toContain('[Geographic rasters](#geographic-rasters)')
    expect(readme).toContain('A reader does not imply a writer')
    expect(readme).not.toMatch(/HUGE tested compatibility|Benchmaxxed/)
    expect(docsHome).toContain('Free and open source · zero runtime dependencies')
    expect(docsHome).toContain('Image processing in <span>JavaScript.')
    expect(docsHome).toContain('scientific images in Node.js and browsers')
    expect(docsHome).not.toMatch(/first-party/i)
    expect(docsHome).toContain('headline.memoryReductionPercent')
    expect(docsHome).toContain('documentation.support.scientificReaderCount')
    expect(docsHome).not.toContain('86.7%')
    expect(docsHome).not.toContain('87.6%')
    expect(docsHome).toContain('<JpegMemoryDiagram />')
    expect(docsHome).toContain('Low-memory JPEG demo')
    expect(readme).toContain('## Special thanks')
    expect(readme).toContain('[Imazen](https://github.com/imazen)')
    expect(specification).toContain('The top-level engineering constraints are:')
    expect(specification).toContain(
      'PureJsImage is a first-party image codec suite and low-memory raster engine',
    )
    expect(roadmap).toContain('Every codec follows the same durable lifecycle')
    expect(roadmap).toContain('The explicitly imported JPEG and PNG accelerators')
    for (const document of [readme, docsHome, scientificPlatform]) {
      expect(document).toContain('https://lab.purejsimage.com/')
      expect(document.toLowerCase()).toContain('electron microscopy')
    }
    for (const document of [readme, docsHome, specification, roadmap]) {
      expect(document).not.toContain('modern alternative to Jimp')
      expect(document).not.toContain('Jimp alternative')
      expect(document).not.toContain('pure JavaScript image processing library')
    }
  })

  it('keeps bundle and deployment size reporting in the full check gate', () => {
    expect(packageJson.scripts.check).toContain('npm run size:check')
    expect(packageJson.scripts.check).toContain('npm run package-metrics:check')
    expect(packageJson.scripts.check).toContain('npm run documentation:check')
    expect(packageJson.scripts['documentation:write']).toContain(
      'node scripts/render-documentation.ts --write',
    )
    expect(packageJson.scripts['documentation:write']).toContain('npm run benchmark:public:write')
    expect(packageJson.scripts['documentation:check']).toContain('npm run benchmark:public:check')
    expect(packageJson.scripts['documentation:check']).toContain(
      'node scripts/render-documentation.ts --check',
    )
    expect(packageJson.scripts.size).toContain('npm run build')
    expect(pureJsImageEntryTargets.find(({ id }) => id === 'core')?.maxMinifiedBytes).toBe(
      64 * 1024,
    )
    expect(
      pureJsImageEntryTargets.find(({ id }) => id === 'core-execution')?.maxMinifiedBytes,
    ).toBe(103_000)
    expect(pureJsImageEntryTargets.find(({ id }) => id === 'scientific')).toMatchObject({
      name: 'Core + scientific platform',
      contents: expect.stringContaining('./src/scientific/index.ts'),
      baselineMinifiedBytes: 143_546,
      maxMinifiedBytes: 300_000,
    })
    expect(
      pureJsImageEntryTargets.find(({ id }) => id === 'scientific-writer-ome-zarr'),
    ).toMatchObject({
      packageExport: 'purejsimage/scientific/writers/ome-zarr',
      sourceEntries: ['./src/scientific/ome-zarr/index.ts'],
      baselineMinifiedBytes: 47_449,
      maxMinifiedBytes: 52_000,
    })
    const expectedReaderTargetIds = [
      ...capabilityManifest.scientificReaders.map(
        ({ packageExport }) =>
          `scientific-reader-${packageExport.slice(packageExport.lastIndexOf('/') + 1)}`,
      ),
      'scientific-readers-all',
    ]
    expect(
      pureJsImageEntryTargets
        .filter(({ id }) => id.startsWith('scientific-reader'))
        .map(({ id }) => id),
    ).toEqual(expectedReaderTargetIds)
    expect(
      pureJsImageEntryTargets
        .filter(({ id }) => id.startsWith('scientific-reader'))
        .map(({ id, maxMinifiedBytes }) => [id, maxMinifiedBytes]),
    ).toEqual(expectedReaderTargetIds.map((id) => [id, bundleSizeBudgets[id]?.maxMinifiedBytes]))
    expect(pureJsImageEntryTargets.find(({ id }) => id === 'operations')).toMatchObject({
      baselineMinifiedBytes: 44_252,
      maxMinifiedBytes: 58_000,
    })
    expect(pureJsImageEntryTargets.find(({ id }) => id === 'analysis')).toMatchObject({
      baselineMinifiedBytes: 270_789,
      maxMinifiedBytes: 353_000,
    })
    expect(
      pureJsImageEntryTargets
        .filter(({ id }) => id.startsWith('analysis-'))
        .map(({ id, baselineMinifiedBytes, maxMinifiedBytes }) => [
          id,
          baselineMinifiedBytes,
          maxMinifiedBytes,
        ]),
    ).toEqual([
      ['analysis-measurements', 433_580, 480_000],
      ['analysis-results', 55_713, 72_427],
      ['analysis-roi', 32_622, 42_409],
      ['analysis-runtime', 57_784, 75_120],
      ['analysis-project', 51_214, 66_578],
    ])
    expect(pureJsImageEntryTargets.find(({ id }) => id === 'extensions')).toMatchObject({
      baselineMinifiedBytes: 46_564,
      maxMinifiedBytes: 61_000,
    })
  })

  it('publishes the newest complete competitor and web codec runs', () => {
    const publicIndex = JSON.parse(readFileSync('benchmark/results/public/index.json', 'utf8')) as {
      readonly sourceResultIndex: string
      readonly results: readonly {
        readonly profile: string
        readonly sourceResultPaths: readonly string[]
      }[]
    }
    const sourceIndex = JSON.parse(readFileSync(publicIndex.sourceResultIndex, 'utf8')) as {
      readonly results: readonly {
        readonly date: string
        readonly eligibleForDocumentationHeadlines: boolean
        readonly profile: string
        readonly resultPaths: readonly string[]
      }[]
    }
    const partialRuns = sourceIndex.results.filter(({ resultPaths }) =>
      resultPaths.some((path) => path.includes('/native-precision-baseline-')),
    )
    expect(partialRuns.length).toBeGreaterThan(0)
    for (const run of partialRuns) expect(run.eligibleForDocumentationHeadlines).toBe(false)
    for (const profile of ['competitors', 'web-codecs']) {
      const newestEligible = sourceIndex.results
        .filter((run) => run.profile === profile && run.eligibleForDocumentationHeadlines)
        .sort((left, right) => right.date.localeCompare(left.date))[0]
      expect(publicIndex.results.find((run) => run.profile === profile)?.sourceResultPaths).toEqual(
        newestEligible?.resultPaths,
      )
    }
  })

  it('publishes compact benchmark inputs that survive a clean checkout', () => {
    const publicIndex = JSON.parse(readFileSync('benchmark/results/public/index.json', 'utf8')) as {
      readonly results: readonly {
        readonly profile: string
        readonly publicationValidationStatus: string
        readonly resultPaths: readonly string[]
      }[]
    }
    const ignore = readFileSync('.gitignore', 'utf8')
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8')
    const header = readFileSync('docs-astro/src/components/SiteHeader.astro', 'utf8')
    const astroConfig = readFileSync('docs-astro/astro.config.ts', 'utf8')

    expect(ignore).toContain('benchmark/scientific-readers/results/')
    expect(publicIndex.results.map(({ profile }) => profile)).toEqual([
      'competitors',
      'web-codecs',
      'gif',
      'scientific-readers-baseline',
      'scientific-readers-scaling',
      'scientific-readers-range',
      'scientific-competitors-baseline',
    ])
    for (const result of publicIndex.results) {
      expect(result.publicationValidationStatus).toBe('passed')
      for (const path of result.resultPaths) {
        expect(path).toMatch(/^benchmark\/results\/public\//u)
        expect(readFileSync(path).byteLength).toBeGreaterThan(0)
      }
    }
    expect(documentationData.generatedFrom.resultIndex).toBe('benchmark/results/public/index.json')
    expect(documentationData.ordinary.reportJson).toMatch(/^benchmark\/results\/public\//u)
    expect(documentationData.scientific.baseline.reportJson).toMatch(
      /^benchmark\/results\/public\//u,
    )
    expect(workflow).toContain('name: Clean checkout Node $' + '{{ matrix.node-version }}')
    expect(workflow).toContain('run: npm ci')
    expect(workflow).toContain('run: npm run check')
    expect(header).toContain("href: 'scientific-formats/'")
    expect(header).toContain("label: 'Scientific formats'")
    expect(astroConfig).toContain("import sitemap from '@astrojs/sitemap'")
    expect(astroConfig).toContain('integrations: [react(), sitemap()]')
  })

  it('runs the pinned Imazen corpus on selected PRs, nightly, manually and on version tags', () => {
    const workflow = readFileSync('.github/workflows/imazen-corpus.yml', 'utf8')
    const corpusCommit = '28205bbc5cf40364d012c462240ba28143373d67'

    const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
    expect(ci).toContain("github.event_name != 'push' || github.ref_type == 'tag'")
    expect(ci).toContain('uses: ./.github/workflows/imazen-corpus.yml')
    expect(ci).toContain('  schedule:')
    expect(ci).toContain('  workflow_dispatch:')
    expect(ci).toContain("    tags: ['v*', '@purejsimage/*@*']")
    expect(workflow).toContain('  workflow_call:')
    expect(workflow).toContain('fromJSON(inputs.formats)')
    expect(workflow).toContain('fromJSON(inputs.wasm-formats)')
    expect(workflow).toContain("if: inputs.wasm-formats != '[]'")
    expect(workflow).not.toContain('\n  push:')
    expect(workflow).not.toContain('\n  schedule:')
    expect(workflow).not.toContain('\n  workflow_dispatch:')
    expect(workflow).not.toContain('pull_request_target')
    expect(workflow).toContain('repository: imazen/codec-corpus')
    expect(workflow).toContain(`ref: ${corpusCommit}`)
    expect(workflow).toContain('--baseline benchmark/results')
    expect(workflow).toContain('npm run corpus:imazen:wasm --')
    expect(workflow).toContain(`--format "\${{ matrix.format }}"`)
    expect(workflow).toContain(`--variant "\${{ matrix.variant }}"`)
    expect(workflow).toContain('          - scalar')
    expect(workflow).toContain('          - simd')
    expect(workflow).toContain('if: always()')
    const full = ciPlan([])
    expect(full.wasmFormats).toEqual(['jpeg', 'png', 'webp'])
    expect(full.formats).toEqual(['jpeg', 'png', 'webp', 'tiff', 'gif', 'bmp', 'heic'])
    for (const format of full.formats) {
      const baseline = readFileSync(`benchmark/results/imazen-${format}-conformance.json`, 'utf8')
      expect(baseline).toContain(`"codecCorpusGitCommit": "${corpusCommit}"`)
    }
  })

  it('limits automatic Pages publication to main pushes in the original repository across owner changes', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
    const mainPush =
      "github.event_name == 'push' && github.ref == 'refs/heads/main' && github.repository_id == '1325931495'"
    for (const step of ['Add IndexNow verification key', 'Upload validated documentation']) {
      expect(ci).toContain(
        `- name: ${step}\n        if: matrix.node-version == 26 && ${mainPush}\n`,
      )
    }
    const pages = ci.split('\n  pages:\n')[1]?.split('\n    permissions:')[0]
    expect(pages).toContain(`&&\n      ${mainPush}`)
  })

  it('pins the Firefox and WebKit image to the Playwright version used by the tests', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
    const version = packageJson.devDependencies['@playwright/test']
    expect(ci).toContain(`mcr.microsoft.com/playwright:v${version}-resolute@sha256:`)
    expect(ci).not.toContain('chrome firefox webkit')
  })

  it('uses the pinned LTS for primary checks and keeps older Node runtimes in CI', () => {
    const version = readFileSync('.nvmrc', 'utf8').trim()
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
    expect(version).toMatch(/^26\.\d+\.\d+$/u)
    expect(packageJson.engines.node).toBe('>=22')
    expect(ci).toContain("&& '[26]' || '[26,22,24]'")
    expect(ci).toContain('node-version-file: .nvmrc')
    expect(ci).toContain('npm run build && npm run package:types && npm test')
  })

  it('checks packed declarations without Node ambient types', () => {
    expect(packageJson.scripts.check).toContain('npm run package:types')
    expect(packageJson.scripts['package:types']).toBe('node scripts/check-package-types.ts')
  })

  it('publishes one version-one scientific dataset vocabulary', () => {
    const scientificIndex = readFileSync('src/scientific/index.ts', 'utf8')
    const scientificPublic = readFileSync('src/scientific/public.ts', 'utf8')
    const scientificDataset = readFileSync('src/scientific/dataset.ts', 'utf8')

    for (const publicSource of [scientificIndex, scientificPublic]) {
      expect(publicSource).not.toMatch(/Labeled[A-Z]|\bV2\b|dataset-v2|public-v2/u)
    }
    expect(scientificDataset).toContain('readonly schemaVersion: 1')
    expect(scientificDataset).not.toContain('readonly schemaVersion: 2')
  })

  it('pins benchmark competitors without adding a Canvas library', () => {
    expect(packageJson.devDependencies.jimp).toBe('2.3.1')
    expect(packageJson.devDependencies['@jimp/core']).toBe(packageJson.devDependencies.jimp)
    expect(packageJson.devDependencies.sharp).toBe('0.35.5')
    expect(packageJson.devDependencies['image-js']).toBe('1.7.0')
    expect(packageJson.devDependencies.imagescript).toBe('4.4.1')
    expect(packageJson.devDependencies['@jsquash/resize']).toBe('2.1.1')
    expect('skia-canvas' in packageJson.devDependencies).toBe(false)
  })

  it('installs viewer and scientific competitor packages only in their benchmark lanes', () => {
    // The root uses these for its own TIFF oracle tests and the Astro website.
    const sharedWithRoot = new Set(['geotiff', 'react', 'react-dom'])
    const lanePackages = [
      ...Object.keys(viewerLanePackageJson.devDependencies),
      ...Object.keys(competitorLanePackageJson.dependencies),
    ]
    for (const name of lanePackages) {
      if (sharedWithRoot.has(name)) continue
      expect(Object.hasOwn(packageJson.devDependencies, name), name).toBe(false)
    }
  })

  it('installs Jimp without nested dependency copies, as a fresh npm install does', () => {
    // Older workspace pins can put duplicate copies of @jimp/types and @jimp/utils
    // under many plugins, inflating measured import time, RSS and package size.
    const lock: unknown = JSON.parse(readFileSync('package-lock.json', 'utf8'))
    if (typeof lock !== 'object' || lock === null || !('packages' in lock)) {
      throw new Error('package-lock.json has no packages map')
    }
    const { packages } = lock
    if (typeof packages !== 'object' || packages === null) {
      throw new Error('package-lock.json packages is not an object')
    }
    const nestedUnderJimp = Object.keys(packages).filter((path) =>
      /^node_modules\/(?:jimp|@jimp\/[^/]+)\/node_modules\//u.test(path),
    )
    expect(nestedUnderJimp).toEqual([])
  })

  it('keeps bundle comparisons codec-scoped and identifies native payloads', () => {
    expect(commonCompetitorCodecs).toEqual(['JPEG', 'PNG'])
    expect(competitorBundleTargets.map((target) => target.id)).toEqual([
      'purejsimage-matched',
      'purejsimage-all',
      'jimp',
      'image-js',
      'imagescript',
      'jsquash',
      'sharp',
    ])
    for (const target of competitorBundleTargets) {
      for (const codec of commonCompetitorCodecs) expect(target.codecs).toContain(codec)
    }
    expect(competitorBundleTargets.find((target) => target.id === 'sharp')?.implementation).toBe(
      'native-wrapper',
    )
    expect(competitorBundleTargets.find((target) => target.id === 'jsquash')?.implementation).toBe(
      'webassembly',
    )

    const performancePage = readFileSync('docs-astro/src/pages/performance.astro', 'utf8')
    expect(performancePage).toContain('packageMetrics.targets')
    expect(performancePage).toContain('packageMetrics.wasmAssets')
    expect(performancePage).toContain('Native and WASM payloads are')
    // Bundle sizes use the installed pins. Historical timings retain the versions
    // from the complete run that produced the charts.
    for (const name of ['jimp', 'sharp', 'image-js', 'imagescript', '@jsquash/jpeg'] as const) {
      const id = name === '@jsquash/jpeg' ? 'jsquash' : name
      const target = packageMetrics.targets.find((entry) => entry.id === id)
      expect(target?.packageVersions).toContainEqual({
        name,
        version: packageJson.devDependencies[name],
      })
    }
    const { engineVersions, reportJson } = documentationData.ordinary
    const snapshot: unknown = JSON.parse(readFileSync(reportJson, 'utf8'))
    expect(snapshot).toMatchObject({ data: { engines: engineVersions } })
    expect(engineVersions.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(['native', 'webassembly']),
    )
  })

  it('keeps real-browser validation tools development-only and version-pinned', () => {
    expect(packageJson.devDependencies['@playwright/test']).toBe('1.64.1')
    expect(packageJson.devDependencies['@jsquash/jpeg']).toBe('1.6.0')
    expect(packageJson.devDependencies['@jsquash/png']).toBe('3.1.1')
    expect(packageJson.devDependencies['@jsquash/resize']).toBe('2.1.1')
    expect(packageJson.devDependencies['@jsquash/webp']).toBe('1.5.0')
    expect(packageJson.scripts['bench:competitors']).toContain('image-js,imagescript,jsquash')
    expect(packageJson.scripts['browser:test']).toBe('playwright test')
    expect(packageJson.scripts['browser:bench']).toContain('--project=chromium')
  })

  it('checks committed README images and uses absolute logo URLs for npm', () => {
    const readme = readFileSync('README.md', 'utf8')
    const sources = [...readme.matchAll(/\bsrc(?:set)?="([^"]+)"/gu)].map((match) => match[1] ?? '')
    const localImages = sources.filter(
      (source) => source.length > 0 && !/^https?:\/\//u.test(source),
    )
    for (const image of ['galaxy', 'nebula']) {
      const path = `assets/readme/hubble-${image}.jpg`
      const url = `https://purejsimage.com/${path}`
      expect(sources).toContain(url)
      expect(readme.indexOf(url)).toBeLessThan(readme.indexOf('## Installation'))
      localImages.push(`docs-astro/public/${path}`)
    }
    expect(localImages.length).toBeGreaterThanOrEqual(4)
    for (const source of localImages) {
      expect(existsSync(source), source).toBe(true)
      expect(source.startsWith('data:'), source).toBe(false)
    }
    expect(readme).toContain('docs-astro/public/assets/readme/whole-slide-viewer.jpg')
    const viewer = readme.indexOf('docs-astro/public/assets/readme/whole-slide-viewer.jpg')
    expect(readme.indexOf('## Viewing large images')).toBeGreaterThan(0)
    expect(viewer).toBeGreaterThan(readme.indexOf('## Viewing large images'))
    expect(viewer).toBeLessThan(readme.indexOf('## Scientific datasets'))
    expect(readme).not.toContain('docs-astro/public/assets/readme/scientific-explorer.jpg')
    expect(readme).toContain('docs-astro/public/assets/readme/web-codec-speed.svg')
    expect(readme).toContain('docs-astro/public/assets/readme/web-codec-memory.svg')
    for (const theme of ['light', 'dark']) {
      const logo = `assets/brand/purejsimage-accent-for-${theme}-1024.png`
      const animated = `assets/readme/purejsimage-accent-for-${theme}-1024.gif`
      expect(sources).toContain(`https://purejsimage.com/${logo}`)
      expect(sources).toContain(`https://purejsimage.com/${animated}`)
      localImages.push(`docs-astro/public/${logo}`, `docs-astro/public/${animated}`)
    }
    const rasterBytes = localImages
      .filter((source) => /\.(?:jpg|jpeg|png|webp|gif)$/iu.test(source))
      .reduce((sum, path) => sum + readFileSync(path).byteLength, 0)
    expect(rasterBytes).toBeLessThan(1.2 * 1024 * 1024)
    expect(readFileSync('docs-astro/public/assets/readme/web-codec-speed.svg', 'utf8')).toContain(
      '<svg',
    )
    expect(readFileSync('docs-astro/public/assets/readme/web-codec-memory.svg', 'utf8')).toContain(
      '<svg',
    )
  })

  it.each(['light', 'dark'])('animates only the icon in the %s README logo', async (theme) => {
    const logo = openGifAnimation(
      readFileSync(`docs-astro/public/assets/readme/purejsimage-accent-for-${theme}-1024.gif`),
    )
    const { width, height } = logo
    expect(width).toBeGreaterThan(height)
    let poster: Buffer | undefined
    let changed = false
    for await (const { data } of logo.frames()) {
      poster ??= Buffer.from(data)
      for (let y = 0; y < height; y++) {
        const start = y * width * 4
        const end = start + width * 4
        const text = start + height * 4
        if (!poster.subarray(text, end).equals(data.subarray(text, end))) {
          throw new Error(`README lettering changed on row ${y}`)
        }
        changed ||= !poster.subarray(start, text).equals(data.subarray(start, text))
      }
    }
    expect(changed).toBe(true)
  })

  it('publishes indexed competitor charts through generated documentation data', () => {
    const readme = readFileSync('README.md', 'utf8')
    const docsHome = readFileSync('docs-astro/src/pages/index.astro', 'utf8')
    const docsPerformance = readFileSync('docs-astro/src/pages/performance.astro', 'utf8')
    expect(readme).toContain('https://purejsimage.com/performance/')
    expect(readme).toContain('**Web codec benchmarks')
    expect(readme).toContain('docs-astro/public/assets/readme/web-codec-speed.svg')
    expect(readme).toContain('docs-astro/public/assets/readme/web-codec-memory.svg')
    expect(readme).toContain('https://purejsimage.com/performance/#web-codec-benchmarks')
    expect(readme).not.toContain('competitors-speed-2026-08-10.png')
    expect(readme).not.toMatch(/web-codecs-memory-\d{4}-/u)
    expect(docsHome).toContain('charts={webCodecCharts}')
    expect(docsPerformance).toContain('charts={webCodecCharts}')
    for (const chart of webCodecCharts) {
      expect(chart).toMatchObject(documentationData.ordinary.charts[chart.id])
    }
    for (const chart of Object.values(documentationData.ordinary.charts)) {
      expect(chart.src.endsWith('.svg'), chart.src).toBe(true)
      expect(chart.width).toBeGreaterThan(0)
      expect(chart.height).toBeGreaterThan(0)
      const svg = readFileSync(`docs-astro/public/${chart.src}`, 'utf8')
      expect(svg).toContain('<svg')
      expect(svg).toContain('<title')
      expect(svg).toContain(`width="${chart.width}"`)
      expect(svg).toContain(`height="${chart.height}"`)
    }
    for (const metric of ['speed', 'memory'] as const) {
      const chart = documentationData.ordinary.charts[metric]
      if (chart === undefined) throw new Error(`Missing ordinary ${metric} chart`)
      const svg = readFileSync(`docs-astro/public/${chart.src}`, 'utf8')
      expect(svg).toContain('Progressive JPEG resize')
      expect(svg).toContain('PureJsImage · optional WASM')
      expect(svg).not.toContain('fallback for TIFF and AVIF')
      expect(svg).toContain('Lambda JPEG thumbnail')
      expect(svg).toContain('Lossless WebP alpha')
      expect(svg).toContain('JPEG → WebP')
      expect(svg).toContain('AVIF crop + resize')
      expect(svg).toContain('JPEG → AVIF')
    }
    const measured = documentationData.scientific.competitors.engineVersions.find(
      (engine) => engine.id === 'purejsimage',
    )
    if (!measured) throw new Error('Missing PureJsImage scientific benchmark version')
    for (const chart of Object.values(documentationData.scientific.charts)) {
      const svg = readFileSync(`docs-astro/public/${chart.src}`, 'utf8')
      expect(svg).toContain(`viewBox="0 0 ${chart.width} ${chart.height}"`)
      expect(svg).toContain('<title>')
      expect(svg).toContain(`purejsimage ${measured.packageVersion}`)
      expect(svg).toContain('unsupported')
    }
  })

  it('publishes one generated TIFF library comparison across documentation surfaces', () => {
    const readme = readFileSync('README.md', 'utf8')
    const docsHome = readFileSync('docs-astro/src/pages/index.astro', 'utf8')
    const tiffGuide = readFileSync('docs-astro/src/pages/tiff.astro', 'utf8')
    const comparison = readFileSync('docs-astro/src/pages/tiff-comparison.astro', 'utf8')

    expect(packageJson.scripts['comparison:generate']).toBe(
      'node scripts/render-library-comparison.ts',
    )
    expect(packageJson.scripts['comparison:check']).toBe(
      'node scripts/render-library-comparison.ts --check',
    )
    expect(packageJson.scripts.check).toContain('npm run comparison:check')
    expect(readme).toContain('https://purejsimage.com/tiff-comparison/')
    const summary = docsHome.slice(
      docsHome.indexOf('<!-- library-comparison:index:start -->'),
      docsHome.indexOf('<!-- library-comparison:index:end -->'),
    )
    expect(summary).toContain('href="tiff-comparison/"')
    expect(summary).toContain(tiffReport.generatedAt.slice(0, 10))
    expect(summary).toContain('PureJsImage decoded 104 of 106 TIFF display images')
    expect(summary).toContain(
      '58 matched the reference pixels exactly and 46 had pixel differences',
    )
    expect(summary).not.toContain('<table')
    expect(summary).not.toContain('comparison-mobile-summary')
    expect(tiffGuide).toContain('href="../tiff-comparison/"')
    expect(comparison).toContain('href="../tiff/">TIFF demo and details')
    expect(comparison).toContain('href="./#methodology"')
    expect(comparison).toContain('Grouped by TIFF workflow')
    expect(comparison).toContain('Not verified')
    expect(comparison).toContain('Versioned evidence')
    expect(readme).toContain('Historical TIFF conformance comparison')
    expect(readme).toContain('PureJsImage decoded 104/106 comparable display cases')
    expect(readme).not.toContain('104/106 decoded<br>')
    expect(readme).not.toContain('0.8.0 workspace')
    expect(comparison).toContain(
      '<strong>104/106 decoded</strong><small>58 exact · 46 pixel mismatches</small>',
    )
    expect(comparison).toContain('This table covers TIFF, OME microscopy')
    expect(docsHome).toContain('assets/whole-slide-viewer-showcase.jpg')
    const benchmarkPosition = docsHome.indexOf('id="benchmark"')
    const wholeSlidePosition = docsHome.indexOf('class="section home-wsi-showcase"')
    const memoryModelPosition = docsHome.indexOf('id="memory-model"')
    const tiffComparisonPosition = docsHome.indexOf('id="tiff-library-comparison"')
    expect(benchmarkPosition).toBeGreaterThanOrEqual(0)
    expect(benchmarkPosition).toBeLessThan(memoryModelPosition)
    expect(memoryModelPosition).toBeLessThan(wholeSlidePosition)
    expect(wholeSlidePosition).toBeLessThan(tiffComparisonPosition)
    expect(comparison).toContain('37 at or above 40 dB PSNR')
    expect(comparison).toContain('Jimp uses utif2 for TIFF internally')
    expect(tiffGuide).toContain('Decoded / comparable')
    expect(comparison).toContain(`benchmark snapshot at commit ${tiffReport.purejsimage.gitCommit}`)
    expect(comparison).toContain('Decode coverage, exact pixels, and reported outcomes')
    expect(comparison).toContain('Oracle unavailable')
  })

  it('publishes a capability-backed LLM guide and footer discovery links', () => {
    const llms = readFileSync('docs-astro/public/llms.txt', 'utf8')
    for (const section of [
      '## Image transform quick API',
      '## Encoder quick API',
      '## Codec capability map',
      '## Replace Jimp',
      '## Replace Sharp',
      '## Replace image-js',
      '## Replace @jsquash packages',
      '## Replace GeoTIFF.js or UTIF.js/utif2',
    ]) {
      expect(llms).toContain(section)
    }
    for (const codec of [
      '### JPEG',
      '### PNG',
      '### WebP',
      '### BMP',
      '### TIFF',
      '### GIF',
      '### ICO',
      '### JPEG 2000 / JP2',
      '### AVIF',
      '### HEIF / HEIC (experimental)',
    ]) {
      expect(llms).toContain(codec)
    }
    expect(llms).toContain('<!-- capabilities:llms:start -->')
    expect(llms).toContain('<!-- capabilities:llms:end -->')
    for (const api of [
      'window({ center, width })',
      'lut({ table, format })',
      'options?: { signal?: AbortSignal }',
      'tile(column, row, { signal })',
    ]) {
      expect(llms).toContain(api)
    }

    const footer = readFileSync('docs-astro/src/components/SiteFooter.astro', 'utf8')
    const layout = readFileSync('docs-astro/src/layouts/SiteLayout.astro', 'utf8')
    expect(layout).toContain("import SiteFooter from '../components/SiteFooter.astro'")
    expect(layout).toContain('<SiteFooter />')
    expect(footer).toContain('class="site-footer"')
    expect(footer).toContain('llms.txt')
    expect(footer).toContain('sitemap-index.xml')
    for (const path of globSync('docs-astro/src/pages/**/*.astro')) {
      expect(readFileSync(path, 'utf8'), path).not.toContain('class="site-footer"')
    }
  })

  it('publishes a self-contained browser conversion demo with a separate README link', () => {
    const readme = readFileSync('README.md', 'utf8')
    const demo = readFileSync('docs-astro/src/pages/demo.astro', 'utf8')
    const docsBuild = readFileSync('scripts/build-docs-site.ts', 'utf8')
    const pagesWorkflow = readFileSync('.github/workflows/pages.yml', 'utf8')
    expect(readme).toContain('https://purejsimage.com/demo/')
    expect(demo).toContain('assets/demo-app.js')
    expect(demo).toContain('No server upload')
    expect(demo).toContain('Rust/WASM JPEG decoder')
    expect(demo).toContain('demo-metric-comparison')
    expect(demo).toContain('Max observed JS heap')
    expect(demo).toContain(`purejsimage@${packageJson.version}/dist/browser.js`)
    for (const format of ['jpeg', 'webp']) {
      expect(demo).toContain(`purejsimage@${packageJson.version}/dist/codec-entries/${format}.js`)
    }
    expect(demo).not.toMatch(/<script[^>]+src=["']https?:/)
    expect(packageJson.scripts['docs:build']).toBe('node scripts/build-docs-site.ts')
    expect(packageJson.scripts.check).toContain('npm run docs:build')
    expect(packageJson.devDependencies.astro).toBeDefined()
    expect(packageJson.devDependencies['@astrojs/react']).toBeDefined()
    expect(packageJson.devDependencies['@astrojs/sitemap']).toBeDefined()
    expect(packageJson.devDependencies.react).toBeDefined()
    expect(packageJson.devDependencies['react-dom']).toBeDefined()
    expect(docsBuild).toContain("entryPoints: ['docs-astro/src/scripts/demo.ts']")
    expect(docsBuild).toContain("resolve('src/accelerator-entries/jpeg-decoder.wasm')")
    expect(docsBuild).toContain("join(outputDirectory, 'assets/jpeg-decoder.wasm')")
    expect(docsBuild).toContain("resolve('benchmark/.tmp/docs-site')")
    expect(docsBuild).toContain("join(outputDirectory, 'sitemap-index.xml')")
    expect(docsBuild).toContain('Generated sitemap omits canonical Astro route')
    expect(globSync('docs-astro/public/assets/demo-app.js')).toEqual([])
    expect(pagesWorkflow).toContain('actions/upload-pages-artifact@v5')
    expect(pagesWorkflow).toContain('actions/deploy-pages@v5')
    expect(pagesWorkflow).toContain('path: benchmark/.tmp/docs-site')
    expect(pagesWorkflow).toContain('INDEXNOW_KEY: $' + '{{ secrets.INDEXNOW_KEY }}')
    expect(pagesWorkflow).toContain('run: npm run indexnow:prepare')
    expect(pagesWorkflow).toContain('run: npm run indexnow:submit')
    expect(packageJson.scripts['indexnow:prepare']).toBe('node scripts/indexnow.ts prepare')
    expect(packageJson.scripts['indexnow:submit']).toBe('node scripts/indexnow.ts submit')
  })

  it('links the README and site navigation to the OME-Zarr Feature Tour', () => {
    const readme = readFileSync('README.md', 'utf8')
    const header = readFileSync('docs-astro/src/components/SiteHeader.astro', 'utf8')
    expect(readme).toContain('https://purejsimage.com/ome-zarr/')
    expect(readme).not.toContain('docs-astro/public/assets/ome-zarr-open-graph.png')
    expect(header).toContain("{ href: 'ome-zarr/', label: 'OME-Zarr viewer' }")
  })

  it('publishes a local-only scientific raster explorer and public dataset APIs', () => {
    const readme = readFileSync('README.md', 'utf8')
    const page = readFileSync('docs-astro/src/pages/scientific.astro', 'utf8')
    const platformPage = readFileSync('docs-astro/src/pages/scientific/platform.astro', 'utf8')
    const platformExample = readFileSync(
      'examples/scientific-application-platform/index.ts',
      'utf8',
    )
    const apiPage = readFileSync('docs-astro/src/pages/api.astro', 'utf8')
    const llms = readFileSync('docs-astro/public/llms.txt', 'utf8')
    const worker = readFileSync('docs-astro/src/scripts/scientific-worker.ts', 'utf8')
    const sources = readFileSync('docs-astro/public/demo-data/scientific/SOURCES.md', 'utf8')

    expect(readme).toContain('https://purejsimage.com/api/#scientific')
    expect(readme).toContain('https://purejsimage.com/scientific/')
    expect(page).toContain('The generic tab builds its catalog from the capability manifest')
    expect(page).toContain('Automatic bounded probing')
    expect(page).toContain('scientific-generic-folder')
    expect(page).toContain('Preview or export a numeric crop')
    expect(page).toContain('Map detector sum')
    expect(worker).toContain('loadCandidateScientificBrowserReaders')
    expect(page).toContain(
      "import { startScientificExplorer } from '../scripts/scientific-explorer.ts'",
    )
    expect(page).not.toMatch(/<script[^>]+src=["']https?:/)
    expect(page).toContain('https://dirsapps.cis.rit.edu/share2012/SPECTIR_HSI/')
    expect(page).toContain('https://aviris.jpl.nasa.gov/data/free_data.html')
    expect(page).toContain('https://daac.ornl.gov/AVIRIS/')
    expect(page).toContain('https://daac.ornl.gov/HYTES/')
    expect(page).toContain('M3G20081129T171431_V03_RDN.HDR')
    expect(page).toContain('M3G20081129T171431_V03_RDN.IMG')
    expect(page).toContain('0920-1701_pol_ref_geo.hdr')
    expect(page).toContain('0920-1701_pol_ref_geo.img')
    expect(page).toContain('afghan_thematicmap_1micron.zip')
    expect(page).toContain('WFPC2ASSNu5780205bx.fits')
    expect(page).toContain('UITfuv2582gc.fits')
    expect(page).toContain('swp05569slg.fits')
    expect(page.match(/class="scientific-file-type"/g)).toHaveLength(8)
    expect(worker).toContain('rangeCache')
    expect(worker).toContain('settings.channel')
    expect(worker).toContain("openedDocument.reader.id === 'purejsimage/fits'")
    expect(worker).toContain('displayAxes')
    expect(sources.replaceAll(/\s+/g, ' ')).toContain(
      'do not contain or derive from third-party measurements',
    )
    expect(sources).toContain('npm run demo:scientific:generate')
    expect(platformPage).toContain(
      "import applicationExample from '../../../../examples/scientific-application-platform/index.ts?raw'",
    )
    expect(platformPage).toContain(
      "import ApplicationPlatformDiagram from '../../components/ApplicationPlatformDiagram.astro'",
    )
    expect(platformPage).toContain('Application APIs: alpha')
    expect(platformPage).toContain('Introduced in 0.10.0')
    expect(platformPage).toContain('Provider and extension APIs: experimental')
    expect(platformPage).toContain('materials microscopy and instrument imagery')
    expect(platformExample).toContain("from 'purejsimage/analysis'")
    expect(platformExample).toContain('computeAnalysisProjectHashes')
    for (const entry of [
      'purejsimage/scientific',
      'purejsimage/scientific/browser',
      'purejsimage/scientific/node',
      'purejsimage/scientific/readers/all',
      'purejsimage/scientific/readers/aperio-svs',
      'purejsimage/scientific/readers/cbf',
      'purejsimage/scientific/readers/digital-micrograph',
      'purejsimage/scientific/readers/tia-emi',
      'purejsimage/scientific/readers/tia-ser',
      'purejsimage/scientific/readers/ncem-emd',
      'purejsimage/scientific/readers/velox-emd',
      'purejsimage/scientific/readers/envi',
      'purejsimage/scientific/readers/fits',
      'purejsimage/scientific/readers/asdf',
      'purejsimage/scientific/readers/xisf',
      'purejsimage/scientific/readers/astro-zarr',
      'purejsimage/scientific/writers/asdf',
      'purejsimage/scientific/writers/xisf',
      'purejsimage/scientific/writers/fits',
      'purejsimage/scientific/astronomy',
      'purejsimage/scientific/fits-tan',
      'purejsimage/scientific/readers/gsf',
      'purejsimage/scientific/readers/rpl',
      'purejsimage/scientific/readers/emsa',
      'purejsimage/scientific/readers/nrrd',
      'purejsimage/scientific/readers/meta-image',
      'purejsimage/scientific/readers/dicom',
      'purejsimage/scientific/readers/nifti',
      'purejsimage/scientific/readers/npy',
      'purejsimage/scientific/readers/imzml',
      'purejsimage/scientific/readers/nanonis-3ds',
      'purejsimage/scientific/readers/lsm',
      'purejsimage/scientific/readers/scn',
      'purejsimage/scientific/readers/pds4',
      'purejsimage/scientific/readers/eiger',
      'purejsimage/scientific/readers/flir',
      'purejsimage/scientific/readers/edf',
      'purejsimage/scientific/readers/smv',
      'purejsimage/scientific/readers/sdt',
      'purejsimage/scientific/readers/scanimage',
      'purejsimage/scientific/readers/h5oina',
      'purejsimage/scientific/readers/philips-tiff',
      'purejsimage/scientific/readers/mgh',
      'purejsimage/scientific/readers/spe',
      'purejsimage/scientific/readers/ptu',
      'purejsimage/scientific/readers/odim-h5',
      'purejsimage/scientific/readers/mat5',
      'purejsimage/scientific/readers/sif',
      'purejsimage/scientific/readers/afni',
      'purejsimage/scientific/readers/minc2',
      'purejsimage/scientific/readers/chgcar',
      'purejsimage/scientific/readers/xsf',
      'purejsimage/scientific/readers/opendx',
      'purejsimage/scientific/readers/vti',
      'purejsimage/scientific/readers/par-rec',
      'purejsimage/scientific/readers/ebsp',
      'purejsimage/scientific/readers/gwy',
      'purejsimage/scientific/readers/nanoscope',
      'purejsimage/scientific/readers/micro-manager',
      'purejsimage/scientific/readers/segy',
      'purejsimage/scientific/readers/n5',
      'purejsimage/scientific/readers/neuroglancer',
      'purejsimage/scientific/readers/dv',
      'purejsimage/scientific/readers/evt3',
      'purejsimage/scientific/readers/pds3',
      'purejsimage/scientific/readers/grib2',
      'purejsimage/scientific/readers/vicar',
      'purejsimage/scientific/readers/dsn6',
      'purejsimage/scientific/readers/nid',
      'purejsimage/scientific/readers/jpk',
      'purejsimage/scientific/readers/zarr',
      'purejsimage/scientific/readers/metropro',
      'purejsimage/scientific/readers/mar345',
      'purejsimage/scientific/readers/sfrm',
      'purejsimage/scientific/readers/isis3',
      'purejsimage/scientific/readers/nexrad-level2',
      'purejsimage/scientific/readers/oir',
      'purejsimage/scientific/readers/eer',
      'purejsimage/scientific/readers/sentinel1',
      'purejsimage/scientific/readers/ventana',
      'purejsimage/scientific/readers/mirax',
      'purejsimage/scientific/readers/wdf',
      'purejsimage/scientific/readers/empad',
      'purejsimage/scientific/readers/gaussian-cube',
      'purejsimage/scientific/readers/bcf',
      'purejsimage/scientific/readers/zspy',
      'purejsimage/scientific/readers/delmic',
      'purejsimage/scientific/readers/hspy',
      'purejsimage/scientific/readers/mat',
      'purejsimage/scientific/readers/bdv',
      'purejsimage/scientific/readers/hdf5',
      'purejsimage/scientific/readers/npz',
      'purejsimage/scientific/readers/ims',
      'purejsimage/scientific/readers/lif',
      'purejsimage/scientific/readers/nd2',
      'purejsimage/scientific/readers/czi',
      'purejsimage/scientific/readers/netcdf4',
      'purejsimage/scientific/readers/nexus',
      'purejsimage/scientific/readers/ndpi',
      'purejsimage/scientific/readers/blockfile',
      'purejsimage/scientific/readers/mib',
      'purejsimage/scientific/readers/ebsd-text',
      'purejsimage/scientific/readers/minc1',
      'purejsimage/scientific/readers/arina',
      'purejsimage/scientific/readers/grib1',
      'purejsimage/scientific/readers/datx',
      'purejsimage/scientific/readers/lext',
      'purejsimage/scientific/readers/opdx',
      'purejsimage/scientific/readers/jobin-yvon',
      'purejsimage/scientific/readers/trivista',
      'purejsimage/scientific/readers/spx',
      'purejsimage/scientific/readers/elid',
      'purejsimage/scientific/readers/semper',
      'purejsimage/scientific/readers/tvips',
      'purejsimage/scientific/readers/hamamatsu-img',
      'purejsimage/scientific/readers/kcd',
      'purejsimage/scientific/readers/ge-detector',
      'purejsimage/scientific/readers/fit2d',
      'purejsimage/scientific/readers/fit2d-mask',
      'purejsimage/scientific/readers/mpa',
      'purejsimage/scientific/readers/panta-rhei',
      'purejsimage/scientific/readers/al3d',
      'purejsimage/scientific/readers/bcrf',
      'purejsimage/scientific/readers/frt',
      'purejsimage/scientific/readers/mdt',
      'purejsimage/scientific/readers/mi',
      'purejsimage/scientific/readers/opd',
      'purejsimage/scientific/readers/plu',
      'purejsimage/scientific/readers/plux',
      'purejsimage/scientific/readers/vk',
      'purejsimage/scientific/readers/sdf',
      'purejsimage/scientific/readers/mrc',
      'purejsimage/scientific/readers/tiff',
      'purejsimage/scientific/readers/ome-tiff',
      'purejsimage/scientific/readers/ome-zarr',
      'purejsimage/scientific/readers/png',
      'purejsimage/scientific/readers/jpeg',
      'purejsimage/scientific/readers/webp',
      'purejsimage/scientific/readers/bmp',
      'purejsimage/scientific/readers/jp2',
      'purejsimage/operations',
      'purejsimage/analysis',
      'purejsimage/extensions',
    ]) {
      expect(apiPage).toContain(`<code>${entry}</code>`)
      expect(llms).toContain(`\`${entry}\``)
      expect(rootTsconfig.compilerOptions.paths).toHaveProperty(entry)
    }
    const platform = llms.split('## Scientific application platform')[1]?.split('\n## ')[0]
    expect(platform).toContain('The application APIs are alpha.')
    expect(platform).toContain('first shipped in PureJsImage 0.10.0')
    for (const topic of ['ROI masks', 'statistics', 'histograms', 'line profiles']) {
      expect(llms).toContain(topic)
    }
    expect(packageJson.exports).toHaveProperty('./scientific/node')
    expect(scientificApi).not.toHaveProperty('openGsf')
    expect(scientificApi).not.toHaveProperty('encodeGsf')
    expect(scientificApi).not.toHaveProperty('openEnvi')
    expect(scientificApi).not.toHaveProperty('openFits')
    expect(scientificApi).not.toHaveProperty('toScientificDataset')
    expect(scientificApi).not.toHaveProperty('toMultidimensionalRasterDataset')
    expect(scientificApi).toHaveProperty('createScientificLibrary')
    expect(scientificApi).not.toHaveProperty('fitsReader')
    expect(scientificApi).not.toHaveProperty('enviReader')
    expect(gsfReaderApi).toHaveProperty('encodeGsf')
    expect(enviReaderApi).toHaveProperty('renderEnviClassification')
    expect(allScientificReaders).toHaveProperty('fitsReader')
    expect(allScientificReaders).toHaveProperty('asdfReader')
    expect(allScientificReaders).toHaveProperty('xisfReader')
    expect(allScientificReaders).toHaveProperty('astroZarrReader')
    expect(allScientificReaders).toHaveProperty('enviReader')
    expect(allScientificReaders).toHaveProperty('digitalMicrographReader')
    expect(allScientificReaders).toHaveProperty('createDigitalMicrographReader')
    expect(allScientificReaders).toHaveProperty('tiaEmiReader')
    expect(allScientificReaders).toHaveProperty('createTiaEmiReader')
    expect(allScientificReaders).toHaveProperty('tiaSerReader')
    expect(allScientificReaders).toHaveProperty('createTiaSerReader')
    expect(allScientificReaders).toHaveProperty('tiffReader')
    expect(allScientificReaders).toHaveProperty('rplReader')
    expect(allScientificReaders).toHaveProperty('emsaReader')
    expect(allScientificReaders).toHaveProperty('nrrdReader')
    expect(allScientificReaders).toHaveProperty('metaImageReader')
    expect(allScientificReaders).toHaveProperty('niftiReader')
    expect(allScientificReaders).toHaveProperty('npyReader')
    expect(allScientificReaders).toHaveProperty('imzmlReader')
    expect(allScientificReaders).toHaveProperty('nanonis3dsReader')
    expect(allScientificReaders).toHaveProperty('lsmReader')
    expect(allScientificReaders).toHaveProperty('scnReader')
    expect(allScientificReaders).toHaveProperty('pds4Reader')
    expect(allScientificReaders).toHaveProperty('eigerReader')
    expect(allScientificReaders).toHaveProperty('flirReader')
    expect(allScientificReaders).toHaveProperty('edfReader')
    expect(allScientificReaders).toHaveProperty('smvReader')
    expect(allScientificReaders).toHaveProperty('sdtReader')
    expect(allScientificReaders).toHaveProperty('scanImageReader')
    expect(allScientificReaders).toHaveProperty('h5oinaReader')
    expect(allScientificReaders).toHaveProperty('philipsTiffReader')
    expect(allScientificReaders).toHaveProperty('mghReader')
    expect(allScientificReaders).toHaveProperty('speReader')
    expect(allScientificReaders).toHaveProperty('ptuReader')
    expect(allScientificReaders).toHaveProperty('odimH5Reader')
    expect(allScientificReaders).toHaveProperty('mat5Reader')
    expect(allScientificReaders).toHaveProperty('sifReader')
    expect(allScientificReaders).toHaveProperty('afniReader')
    expect(allScientificReaders).toHaveProperty('minc2Reader')
    expect(allScientificReaders).toHaveProperty('chgcarReader')
    expect(allScientificReaders).toHaveProperty('xsfReader')
    expect(allScientificReaders).toHaveProperty('openDxReader')
    expect(allScientificReaders).toHaveProperty('vtiReader')
    expect(allScientificReaders).toHaveProperty('parRecReader')
    expect(allScientificReaders).toHaveProperty('ebspReader')
    expect(allScientificReaders).toHaveProperty('gwyReader')
    expect(allScientificReaders).toHaveProperty('nanoscopeReader')
    expect(allScientificReaders).toHaveProperty('microManagerReader')
    expect(allScientificReaders).toHaveProperty('segyReader')
    expect(allScientificReaders).toHaveProperty('n5Reader')
    expect(allScientificReaders).toHaveProperty('neuroglancerReader')
    expect(allScientificReaders).toHaveProperty('dvReader')
    expect(allScientificReaders).toHaveProperty('evt3Reader')
    expect(allScientificReaders).toHaveProperty('pds3Reader')
    expect(allScientificReaders).toHaveProperty('grib2Reader')
    expect(allScientificReaders).toHaveProperty('vicarReader')
    expect(allScientificReaders).toHaveProperty('dsn6Reader')
    expect(allScientificReaders).toHaveProperty('nidReader')
    expect(allScientificReaders).toHaveProperty('jpkReader')
    expect(allScientificReaders).toHaveProperty('zarrReader')
    expect(allScientificReaders).toHaveProperty('metroproReader')
    expect(allScientificReaders).toHaveProperty('mar345Reader')
    expect(allScientificReaders).toHaveProperty('sfrmReader')
    expect(allScientificReaders).toHaveProperty('isis3Reader')
    expect(allScientificReaders).toHaveProperty('nexradLevel2Reader')
    expect(allScientificReaders).toHaveProperty('oirReader')
    expect(allScientificReaders).toHaveProperty('eerReader')
    expect(allScientificReaders).toHaveProperty('sentinel1Reader')
    expect(allScientificReaders).toHaveProperty('ventanaReader')
    expect(allScientificReaders).toHaveProperty('miraxReader')
    expect(allScientificReaders).toHaveProperty('wdfReader')
    expect(allScientificReaders).toHaveProperty('empadReader')
    expect(allScientificReaders).toHaveProperty('gaussianCubeReader')
    expect(allScientificReaders).toHaveProperty('bcfReader')
    expect(allScientificReaders).toHaveProperty('zspyReader')
    expect(allScientificReaders).toHaveProperty('delmicReader')
    expect(allScientificReaders).toHaveProperty('hspyReader')
    expect(allScientificReaders).toHaveProperty('matReader')
    expect(allScientificReaders).toHaveProperty('bdvReader')
    expect(allScientificReaders).toHaveProperty('hdf5Reader')
    expect(allScientificReaders).toHaveProperty('npzReader')
    expect(allScientificReaders).toHaveProperty('imsReader')
    expect(allScientificReaders).toHaveProperty('lifReader')
    expect(allScientificReaders).toHaveProperty('nd2Reader')
    expect(allScientificReaders).toHaveProperty('cziReader')
    expect(allScientificReaders).toHaveProperty('netcdf4Reader')
    expect(allScientificReaders).toHaveProperty('nexusReader')
    expect(allScientificReaders).toHaveProperty('ndpiReader')
    expect(allScientificReaders).toHaveProperty('omeZarrReader')
    expect(allScientificReaders).toHaveProperty('createOmeZarrReader')
    expect(allScientificReaders).toHaveProperty('blockfileReader')
    expect(allScientificReaders).toHaveProperty('mibReader')
    expect(allScientificReaders).toHaveProperty('ebsdTextReader')
    expect(allScientificReaders).toHaveProperty('minc1Reader')
    expect(allScientificReaders).toHaveProperty('arinaReader')
    expect(allScientificReaders).toHaveProperty('grib1Reader')
    expect(allScientificReaders).toHaveProperty('datxReader')
    expect(allScientificReaders).toHaveProperty('lextReader')
    expect(allScientificReaders).toHaveProperty('opdxReader')
    expect(allScientificReaders).toHaveProperty('jobinYvonReader')
    expect(allScientificReaders).toHaveProperty('trivistaReader')
    expect(allScientificReaders).toHaveProperty('spxReader')
    expect(allScientificReaders).toHaveProperty('elidReader')
    expect(allScientificReaders).toHaveProperty('semperReader')
    expect(allScientificReaders).toHaveProperty('tvipsReader')
    expect(allScientificReaders).toHaveProperty('hamamatsuImgReader')
    expect(allScientificReaders).toHaveProperty('kcdReader')
    expect(allScientificReaders).toHaveProperty('geDetectorReader')
    expect(allScientificReaders).toHaveProperty('fit2dReader')
    expect(allScientificReaders).toHaveProperty('fit2dMaskReader')
    expect(allScientificReaders).toHaveProperty('mpaReader')
    expect(allScientificReaders).toHaveProperty('pantaRheiReader')
    expect(allScientificReaders).toHaveProperty('al3dReader')
    expect(allScientificReaders).toHaveProperty('bcrfReader')
    expect(allScientificReaders).toHaveProperty('frtReader')
    expect(allScientificReaders).toHaveProperty('mdtReader')
    expect(allScientificReaders).toHaveProperty('miReader')
    expect(allScientificReaders).toHaveProperty('opdReader')
    expect(allScientificReaders).toHaveProperty('pluReader')
    expect(allScientificReaders).toHaveProperty('pluxReader')
    expect(allScientificReaders).toHaveProperty('vkReader')
    expect(allScientificReaders).toHaveProperty('sdfReader')
    expect(scientificApi).toHaveProperty('measureScientificPlane')
    expect(scientificApi).toHaveProperty('renderScientificPlane')
    expect(scientificApi).toHaveProperty('renderSpectralComposite')
  })

  it('publishes clean docs routes at the canonical custom domain', () => {
    const header = readFileSync('docs-astro/src/components/SiteHeader.astro', 'utf8')
    const layout = readFileSync('docs-astro/src/layouts/SiteLayout.astro', 'utf8')
    const notFound = readFileSync('docs-astro/src/pages/404.astro', 'utf8')
    const astroConfig = readFileSync('docs-astro/astro.config.ts', 'utf8')
    const cname = readFileSync('docs-astro/public/CNAME', 'utf8')

    expect(header).toContain('const configuredBase = import.meta.env.BASE_URL')
    expect(header).toMatch(/href=\{`\$\{siteBase\}\$\{href\}`\}/)
    expect(header).toContain('href={siteBase}')
    expect(header).toContain('https://lab.purejsimage.com/')
    expect(header).toContain('https://geo.purejsimage.com/')
    expect(header).toContain('https://github.com/PureJsImage/PureJsImage')
    expect(header).toContain('Scientific imagery')
    expect(header).toContain('Geospatial')
    expect(header).not.toContain('Open App')
    expect(header).not.toContain('.html')
    expect(layout).not.toContain('<base ')
    expect(layout).toContain("location.hostname === 'purejsimage.com'")
    expect(layout).toContain('https://www.googletagmanager.com/gtag/js?id=G-XHT55R2H3N')
    expect(layout).toContain("window.gtag('config', 'G-XHT55R2H3N')")
    expect(layout).not.toContain(
      '<script is:inline async src="https://www.googletagmanager.com/gtag/js?id=G-XHT55R2H3N"></script>',
    )
    expect(notFound).not.toContain('/PureJsImage')
    expect(astroConfig).toContain("site: 'https://purejsimage.com'")
    expect(astroConfig).not.toContain('base:')
    expect(astroConfig).toContain("trailingSlash: 'always'")
    expect(astroConfig).toContain("format: 'directory'")
    expect(cname).toBe('purejsimage.com\n')
    expect(packageJson.homepage).toBe('https://purejsimage.com/')
  })

  it('keeps source, benchmark, scripts, and test code in TypeScript', () => {
    const javascriptSources = globSync([
      'benchmark/**/*.{cjs,js,jsx,mjs}',
      'browser-tests/**/*.{cjs,js,jsx,mjs}',
      'scripts/**/*.{cjs,js,jsx,mjs}',
      'src/**/*.{cjs,js,jsx,mjs}',
      'tests/**/*.{cjs,js,jsx,mjs}',
    ]).filter(
      (path) =>
        !path.startsWith('benchmark/competitors-js/node_modules/') &&
        !path.startsWith('benchmark/hdr-gain-map-study/node_modules/') &&
        !path.startsWith('benchmark/ordinary/jpeg-2026/node_modules/') &&
        !path.startsWith('benchmark/viewers/node_modules/') &&
        !path.startsWith('benchmark/viewers/.tmp/'),
    )

    expect(javascriptSources).toEqual([])
  }, 10_000)

  it('does not import third-party packages from production source', () => {
    const imports = globSync('src/**/*.ts')
      .flatMap((path) => [
        ...readFileSync(path, 'utf8').matchAll(/(?:from\s+|import\()\s*['"]([^'"]+)['"]/g),
      ])
      .map((match) => match[1])
      .filter((specifier): specifier is string => specifier !== undefined)
      .filter((specifier) => !specifier.startsWith('.') && !specifier.startsWith('node:'))

    expect(imports).toEqual([])
  })

  it('keeps codec implementations outside the root runtime module graph', () => {
    const runtimeModules = staticRuntimeModules('src/index.ts')
    expect(runtimeModules.some((path) => path.startsWith(`codecs/`))).toBe(false)
    expect(runtimeModules.some((path) => path.startsWith(`codec-entries/`))).toBe(false)
    expect(runtimeModules.some((path) => path.startsWith(`accelerators/`))).toBe(false)
    expect(runtimeModules.some((path) => path.startsWith(`accelerator-entries/`))).toBe(false)
    expect(runtimeModules.some((path) => path.startsWith(`scientific/`))).toBe(false)
    expect(runtimeModules.some((path) => path.startsWith(`operations/`))).toBe(false)
    expect(runtimeModules.some((path) => path.startsWith(`analysis/`))).toBe(false)
    expect(runtimeModules.some((path) => path.startsWith(`extensions/`))).toBe(false)
    expect(readFileSync(resolve('src/executor.ts'), 'utf8')).not.toMatch(/from ['"].*operations\//)
  })

  it('loads the JPEG XL decoders and the JPEG XL and AVIF encoders on first use', () => {
    // These modules hold most of the JPEG XL code. Loading them with allCodecs added 18 to 43 MiB
    // to the peak RSS of JPEG, PNG, WebP, AVIF and TIFF workflows that never touch JPEG XL.
    const runtimeModules = staticRuntimeModules('src/codec-entries/all.ts')
    expect(runtimeModules).toContain('codecs/avif.ts')
    expect(runtimeModules).toContain('codecs/jpegxl.ts')
    expect(
      runtimeModules.filter((path) =>
        [
          'codecs/avif-encode.ts',
          'codecs/jpegxl-codec-encoder.ts',
          'codecs/jpegxl-float-encode.ts',
          'codecs/jpegxl-modular-encode.ts',
          'codecs/jpegxl-native-encode.ts',
          'codecs/jpegxl-native-pixel.ts',
          'codecs/jpegxl-sequence.ts',
          'codecs/jpegxl-vardct.ts',
          'codecs/jpegxl-vardct-encode.ts',
          'codecs/jpegxl-vardct-render.ts',
        ].includes(path),
      ),
    ).toEqual([])
  })

  it('can decode baseline JPEG without loading its encoder', () => {
    expect(staticRuntimeModules('src/codecs/jpeg-decode.ts')).not.toContain('codecs/jpeg-encode.ts')
  })

  it('loads standalone JPEG 2000 pixel reconstruction only when the codestream is decoded', () => {
    const modules = staticRuntimeModules('src/codec-entries/jpeg2000.ts')
    expect(modules).toContain('codecs/jpeg2000-packets.ts')
    for (const name of ['jpeg2000-decode', 'jpeg2000-tier1', 'jpeg2000-wavelet', 'icc']) {
      expect(modules).not.toContain(`codecs/${name}.ts`)
    }
  })

  it('registers codecs without loading their pixel implementations', () => {
    const runtimeModules = staticRuntimeModules('src/codec-entries/all.ts')
    for (const implementation of [
      'av1-frame',
      'av1-intra',
      'av1-qmatrix',
      'avif-metadata',
      'avif-decode',
      'bmp-pixels',
      'gif-pixels',
      'hdr-pixels',
      'ico-pixels',
      'jpeg-baseline',
      'jpeg-decode',
      'jpeg-encode',
      'jpeg2000-decode',
      'jpeg2000-tier1',
      'jpegxl-decode',
      'netpbm-pixels',
      'png-metadata',
      'png-decode',
      'png-encode',
      'qoi-pixels',
      'tga-pixels',
      'tiff-read',
      'tiff-encode',
      'vp8',
      'webp-lossless',
      'webp-lossless-encode',
      'webp-lossy-encode',
    ]) {
      expect(runtimeModules).not.toContain(`codecs/${implementation}.ts`)
    }
  })

  it('publishes browser and codec capabilities through explicit package subpaths', () => {
    expect(Object.keys(packageJson.exports)).toEqual([
      '.',
      './browser',
      './worker',
      './apng',
      './svg',
      './placeholder',
      './similarity',
      './output',
      './jpeg-metadata',
      './photo-metadata',
      './drawing',
      './streams',
      './streams/node',
      './statistics',
      './geometry',
      './filters',
      './rgba',
      './smart-crop',
      './encode-to-size',
      './variants',
      './hdr',
      './text',
      './tiff',
      './scientific',
      './scientific/node',
      './scientific/browser',
      './scientific/readers/gsf',
      './scientific/readers/envi',
      './scientific/readers/fits',
      './scientific/readers/asdf',
      './scientific/readers/xisf',
      './scientific/readers/astro-zarr',
      './scientific/writers/asdf',
      './scientific/writers/xisf',
      './scientific/writers/fits',
      './scientific/writers/ome-zarr',
      './scientific/writers/ome-zarr/node',
      './scientific/astronomy',
      './scientific/fits-tan',
      './scientific/readers/mrc',
      './scientific/readers/cbf',
      './scientific/readers/dicom',
      './scientific/readers/digital-micrograph',
      './scientific/readers/digital-surf',
      './scientific/readers/igor-binary-wave',
      './scientific/readers/nanonis-sxm',
      './scientific/readers/x3p',
      './scientific/readers/rpl',
      './scientific/readers/emsa',
      './scientific/readers/nrrd',
      './scientific/readers/meta-image',
      './scientific/readers/nifti',
      './scientific/readers/npy',
      './scientific/readers/imzml',
      './scientific/readers/nanonis-3ds',
      './scientific/readers/lsm',
      './scientific/readers/scn',
      './scientific/readers/pds4',
      './scientific/readers/eiger',
      './scientific/readers/flir',
      './scientific/readers/edf',
      './scientific/readers/smv',
      './scientific/readers/sdt',
      './scientific/readers/scanimage',
      './scientific/readers/h5oina',
      './scientific/readers/philips-tiff',
      './scientific/readers/mgh',
      './scientific/readers/spe',
      './scientific/readers/ptu',
      './scientific/readers/odim-h5',
      './scientific/readers/mat5',
      './scientific/readers/sif',
      './scientific/readers/afni',
      './scientific/readers/minc2',
      './scientific/readers/chgcar',
      './scientific/readers/xsf',
      './scientific/readers/opendx',
      './scientific/readers/vti',
      './scientific/readers/par-rec',
      './scientific/readers/ebsp',
      './scientific/readers/gwy',
      './scientific/readers/nanoscope',
      './scientific/readers/micro-manager',
      './scientific/readers/segy',
      './scientific/readers/n5',
      './scientific/readers/neuroglancer',
      './scientific/readers/dv',
      './scientific/readers/evt3',
      './scientific/readers/pds3',
      './scientific/readers/grib2',
      './scientific/readers/vicar',
      './scientific/readers/dsn6',
      './scientific/readers/nid',
      './scientific/readers/jpk',
      './scientific/readers/zarr',
      './scientific/readers/metropro',
      './scientific/readers/mar345',
      './scientific/readers/sfrm',
      './scientific/readers/isis3',
      './scientific/readers/nexrad-level2',
      './scientific/readers/oir',
      './scientific/readers/eer',
      './scientific/readers/sentinel1',
      './scientific/readers/ventana',
      './scientific/readers/mirax',
      './scientific/readers/wdf',
      './scientific/readers/empad',
      './scientific/readers/gaussian-cube',
      './scientific/readers/bcf',
      './scientific/readers/zspy',
      './scientific/readers/delmic',
      './scientific/readers/hspy',
      './scientific/readers/mat',
      './scientific/readers/bdv',
      './scientific/readers/hdf5',
      './scientific/readers/npz',
      './scientific/readers/ims',
      './scientific/readers/lif',
      './scientific/readers/nd2',
      './scientific/readers/czi',
      './scientific/readers/netcdf4',
      './scientific/readers/nexus',
      './scientific/readers/ndpi',
      './scientific/readers/blockfile',
      './scientific/readers/mib',
      './scientific/readers/ebsd-text',
      './scientific/readers/minc1',
      './scientific/readers/arina',
      './scientific/readers/grib1',
      './scientific/readers/datx',
      './scientific/readers/lext',
      './scientific/readers/opdx',
      './scientific/readers/jobin-yvon',
      './scientific/readers/trivista',
      './scientific/readers/spx',
      './scientific/readers/elid',
      './scientific/readers/semper',
      './scientific/readers/tvips',
      './scientific/readers/hamamatsu-img',
      './scientific/readers/kcd',
      './scientific/readers/ge-detector',
      './scientific/readers/fit2d',
      './scientific/readers/fit2d-mask',
      './scientific/readers/mpa',
      './scientific/readers/panta-rhei',
      './scientific/readers/al3d',
      './scientific/readers/bcrf',
      './scientific/readers/frt',
      './scientific/readers/mdt',
      './scientific/readers/mi',
      './scientific/readers/opd',
      './scientific/readers/plu',
      './scientific/readers/plux',
      './scientific/readers/vk',
      './scientific/readers/sdf',
      './scientific/readers/tia-ser',
      './scientific/readers/tia-emi',
      './scientific/readers/ncem-emd',
      './scientific/readers/velox-emd',
      './scientific/readers/tiff',
      './scientific/readers/ome-tiff',
      './scientific/readers/ome-zarr',
      './scientific/readers/aperio-svs',
      './scientific/readers/png',
      './scientific/readers/jpeg',
      './scientific/readers/webp',
      './scientific/readers/bmp',
      './scientific/readers/jp2',
      './scientific/readers/all',
      './geo',
      './geo/browser',
      './geo/readers',
      './geo/readers/all',
      './geo/readers/geotiff',
      './geo/readers/geozarr',
      './geo/readers/geozarr/node',
      './geo/readers/world-file',
      './geo/readers/world-file/node',
      './geo/readers/envi',
      './geo/readers/esri-ascii-grid',
      './geo/readers/srtm-hgt',
      './geo/readers/netcdf',
      './geo/readers/netcdf4',
      './geo/readers/surfer',
      './geo/readers/grass-ascii',
      './geo/readers/gxf',
      './geo/readers/isg',
      './geo/readers/leveller',
      './geo/readers/terragen',
      './geo/readers/jdem',
      './geo/readers/byn',
      './geo/readers/gtx',
      './geo/readers/ntv2',
      './geo/readers/rmf',
      './geo/readers/hfa',
      './geo/readers/bag',
      './geo/readers/nitf',
      './geo/readers/pcidsk',
      './geo/readers/bsb',
      './geo/readers/ehdr',
      './geo/readers/ers',
      './geo/readers/lan',
      './geo/readers/pcraster',
      './geo/readers/lcp',
      './geo/readers/nwt-grc',
      './geo/readers/nwt-grd',
      './geo/readers/iris',
      './geo/readers/usgsdem',
      './geo/readers/dted',
      './geo/readers/sentinel2',
      './geo/readers/landsat',
      './geo/conventions/geozarr',
      './operations',
      './analysis',
      './analysis/4d-stem',
      './analysis/measurements',
      './analysis/measurements/node',
      './analysis/results',
      './analysis/roi',
      './analysis/runtime',
      './analysis/project',
      './extensions',
      './pathology',
      './sources/http-range',
      './evidence',
      './compression/zstd',
      './accelerators/wasm/jpeg',
      './accelerators/wasm/png',
      './accelerators/wasm/resize',
      './accelerators/wasm/webp',
      './accelerators/wasm/avif',
      './codecs/all',
      './codecs/web',
      './codecs/avif',
      './codecs/bmp',
      './codecs/hdr',
      './codecs/gif',
      './codecs/experimental/heic',
      './codecs/ico',
      './codecs/jpeg',
      './codecs/jpeg2000',
      './codecs/jpegxl',
      './jpegxl',
      './codecs/netpbm',
      './codecs/png',
      './codecs/qoi',
      './codecs/tiff',
      './codecs/tga',
      './codecs/webp',
    ])
    expect(analysisApi).not.toHaveProperty('validateScalarResult')
    expect(analysisApi).not.toHaveProperty('measureScientificPlaneWithResults')
    expect(analysisApi).toHaveProperty('createAnalysisController')
    expect(analysisApi).toHaveProperty('validateGraph')
    expect(analysisApi).toHaveProperty('hashAnalysisGraph')
    expect(analysisApi).not.toHaveProperty('createImageLibrary')
    for (const api of [publicApi, analysisApi, scientificApi]) {
      expect(api).not.toHaveProperty('openMeasurement')
      expect(api).not.toHaveProperty('writeOmeZarrStack')
    }
    expect(measurementApi).toHaveProperty('openMeasurement')
    expect(measurementApi).not.toHaveProperty('openMeasurementFile')
    expect(omeZarrWriter).toHaveProperty('writeOmeZarrStack')
    expect(omeZarrWriter).not.toHaveProperty('createOmeZarrDirectorySink')
    expect(analysisResultsApi).toHaveProperty('validateScalarResult')
    expect(analysisRoiApi).toHaveProperty('createRoiMask')
    expect(analysisRuntimeApi).toHaveProperty('createTileRuntime')
    expect(analysisProjectApi).toHaveProperty('inspectMigrationPlan')
    for (const name of [
      'allCodecs',
      'allWebCodecs',
      'avifCodec',
      'bmpCodec',
      'hdrCodec',
      'gifCodec',
      'experimentalHeicCodec',
      'experimentalHeifCodec',
      'heicCodec',
      'heifCodec',
      'icoCodec',
      'jpegCodec',
      'jpeg2000Codec',
      'jpegxlCodec',
      'netpbmCodec',
      'pngCodec',
      'qoiCodec',
      'tiffCodec',
      'tgaCodec',
      'webpCodec',
    ]) {
      expect(name in publicApi).toBe(false)
    }
    for (const name of [
      'encodePngAnimation',
      'createPlaceholder',
      'rasterizeSvg',
      'keepPhotoCredits',
      'aperioSvsProfile',
      'geoTiffProfile',
      'HttpRangeSource',
      'isAperioSvs',
      'isOmeTiff',
      'omeTiffProfile',
      'openAperioSvs',
      'openOmeTiff',
      'rasterSampleBytes',
      'rasterToPixels',
    ]) {
      expect(name in publicApi).toBe(false)
      expect(name in browserPublicApi).toBe(false)
    }
    expect(typeof pathologyApi.openAperioSvs).toBe('function')
    expect('openOmeTiff' in scientificApi).toBe(false)
    expect('omeTiffReader' in scientificApi).toBe(false)
    expect(typeof omeTiffReaderApi.omeTiffReader.open).toBe('function')
    expect(typeof scientificApi.rasterToPixels).toBe('function')
    expect(typeof httpRangeApi.HttpRangeSource.open).toBe('function')
    expect(tiffApi.geoTiffProfile.id).toBe('geotiff')
    expect(tiffApi.standardTiffCalibrationProfile.id).toBe('standard-tiff-calibration')
    expect(tiffApi.imageJTiffCalibrationProfile.id).toBe('imagej-tiff-calibration')
    expect(tiffApi.digitalMicrographTiffCalibrationProfile.id).toBe(
      'digital-micrograph-tiff-calibration',
    )
    expect(tiffApi.feiSemTiffCalibrationProfile.id).toBe('fei-sem-tiff-calibration')
    expect(tiffApi.zeissSemTiffCalibrationProfile.id).toBe('zeiss-sem-tiff-calibration')
    expect(tiffApi.defaultTiffCalibrationProfiles).toHaveLength(5)
  })

  it('keeps experimental HEIC out of the default codec set', () => {
    expect(allCodecs.map(({ format }) => format)).not.toContain('heif')
    expect(Object.isFrozen(allWebCodecs)).toBe(true)
    expect(allWebCodecs.map(({ format }) => format)).toEqual(['jpeg', 'png', 'webp', 'avif'])
    expect(allWebCodecs.map(({ format }) => format)).not.toContain('heif')
    expect(experimentalHeicCodec).toBe(experimentalHeifCodec)
    expect(experimentalHeicCodec.format).toBe('heif')
  })
})

describe('benchmark contract', () => {
  it('pins a diverse AVIF starter corpus to one upstream revision', () => {
    expect(avifCorpusRevision).toMatch(/^[a-f0-9]{40}$/)
    expect(avifFixtures).toHaveLength(25)
    expect(new Set(avifFixtures.map(({ id }) => id)).size).toBe(avifFixtures.length)
    expect(new Set(avifFixtures.map(({ expected }) => expected.bitDepth))).toEqual(
      new Set([8, 10, 12]),
    )
    expect(new Set(avifFixtures.map(({ expected }) => expected.chromaSubsampling))).toEqual(
      new Set(['400', '420', '422', '444']),
    )
    expect(avifFixtures.some(({ expected }) => expected.hasAlpha)).toBe(true)
  })

  it('keeps workflow identifiers unique', () => {
    const ids = workflows.map(({ id }) => id)

    expect(new Set(ids).size).toBe(ids.length)
  })

  it('pins real iPhone HEIC grid fixtures and validates benchmark pixels', () => {
    const sourceIds = new Set(corpusManifest.sources.map(({ id }) => id))
    expect(heifBenchmarkFixtures).toHaveLength(3)
    expect(new Set(heifBenchmarkFixtures.map(({ id }) => id)).size).toBe(3)
    expect(heifBenchmarkFixtures.every(({ id }) => sourceIds.has(id))).toBe(true)
    expect(new Set(heifBenchmarkFixtures.map(({ expected }) => expected.orientation))).toEqual(
      new Set([6, 8]),
    )
    expect(
      heifBenchmarkFixtures.every(
        ({ expected }) =>
          expected.primaryItemType === 'grid' &&
          expected.codedImages === 48 &&
          expected.codecProfile === 3,
      ),
    ).toBe(true)

    const pixelWorkflows = workflowsForProfile('heif').filter(
      (workflow) => !workflow.operations?.some((operation) => operation.type === 'metadata'),
    )
    expect(pixelWorkflows).toHaveLength(3)
    expect(pixelWorkflows.every(({ expected }) => (expected.pixelSamples?.length ?? 0) >= 4)).toBe(
      true,
    )
  })

  it('pins a provenance-rich HEIF compatibility corpus before expanding syntax', async () => {
    const manifest = await readCompatibilityManifest()

    expect(manifest.fixtures).toHaveLength(25)
    expect(new Set(manifest.fixtures.map(({ id }) => id)).size).toBe(25)
    expect(manifest.fixtures.every(({ sha256 }) => /^[a-f0-9]{64}$/.test(sha256))).toBe(true)
    expect(manifest.fixtures.every(({ license, provenance }) => license && provenance)).toBe(true)
    const primaryTypes = new Set(manifest.fixtures.map(({ primaryItemType }) => primaryItemType))
    expect(primaryTypes.has('grid')).toBe(true)
    expect(primaryTypes.has('hvc1')).toBe(true)
    expect(new Set(manifest.fixtures.map(({ hevc }) => hevc.bitDepth)).has(10)).toBe(true)
    const transforms = new Set(manifest.fixtures.flatMap(({ transforms }) => transforms))
    expect(transforms.has('irot')).toBe(true)
    expect(transforms.has('imir')).toBe(true)
    expect(transforms.has('clap')).toBe(true)
    expect(new Set(manifest.fixtures.map(({ color }) => color.range))).toEqual(
      new Set(['full', 'limited']),
    )
    expect(manifest.fixtures.some(({ auxiliaryItems }) => auxiliaryItems.length > 0)).toBe(true)
  })

  it('pins ICC and Apple gain-map JPEG compatibility fixtures', () => {
    const sourceIds = new Set(corpusManifest.sources.map(({ id }) => id))
    expect(jpegCompatibilityFixtureIds).toHaveLength(5)
    expect(jpegCompatibilityFixtureIds.every((id) => sourceIds.has(id))).toBe(true)
  })

  it('pins a deterministic progressive JPEG generated from the tundra photograph', () => {
    const fixture = corpusManifest.generated.find(({ id }) => id === 'tundra-4000x3000-progressive')
    expect(fixture).toMatchObject({
      generator: 'progressive-jpeg-from-tundra',
      expected: { format: 'jpeg', width: 4000, height: 3000 },
    })
    expect(fixture?.expected.sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(fixture?.expected.sha256).not.toBe(
      '0000000000000000000000000000000000000000000000000000000000000000',
    )
    expect(fixture?.expected.sha256).not.toBe('PENDING')
  })

  it('keeps every profile populated and ordered by scope', () => {
    const smoke = workflowsForProfile('smoke')
    const standard = workflowsForProfile('standard')
    const full = workflowsForProfile('full')
    const phase4 = workflowsForProfile('phase4')
    const phase5 = workflowsForProfile('phase5')
    const bmp = workflowsForProfile('bmp')
    const heif = workflowsForProfile('heif')
    const ico = workflowsForProfile('ico')
    const gif = workflowsForProfile('gif')
    const tiff = workflowsForProfile('tiff')
    const webp = workflowsForProfile('webp')
    const smallCodecs = workflowsForProfile('small-codecs')
    const competitors = workflowsForProfile('competitors')
    const webCodecs = workflowsForProfile('web-codecs')

    expect(smoke.length).toBeGreaterThan(0)
    expect(phase4.length).toBe(12)
    expect(phase5.length).toBe(5)
    expect(bmp.length).toBe(16)
    expect(heif.length).toBe(4)
    expect(ico.length).toBe(7)
    expect(gif.length).toBe(7)
    expect(tiff.length).toBe(18)
    expect(webp.length).toBe(17)
    expect(smallCodecs.length).toBe(18)
    expect(competitors).toHaveLength(14)
    expect(webCodecs).toHaveLength(21)
    expect(webCodecs.filter(({ id }) => id.startsWith('avif-'))).toHaveLength(4)
    expect(webCodecs.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        'avif-fox-crop-resize-jpeg',
        'jpeg-to-avif',
        'jpeg-to-webp-lossy',
        'jpeg-progressive-resize-1200',
        'lambda-twilio-mms-jpeg-1024',
        'webp-lossless-alpha-png',
      ]),
    )
    const chartSource = readFileSync('benchmark/scripts/render-competitor-charts.ts', 'utf8')
    for (const id of [
      'jpeg-progressive-resize-1200',
      'lambda-twilio-mms-jpeg-1024',
      'webp-lossless-alpha-png',
      'jpeg-to-webp-lossy',
      'avif-fox-crop-resize-jpeg',
      'jpeg-to-avif',
    ]) {
      expect(chartSource).toContain(`id: '${id}'`)
    }
    expect(
      competitors
        .filter(
          (workflow) => !workflow.operations?.some((operation) => operation.type === 'metadata'),
        )
        .every((workflow) => (workflow.expected.pixelSamples?.length ?? 0) >= 3),
    ).toBe(true)
    expect(standard.length).toBeGreaterThan(smoke.length)
    expect(full.length).toBeGreaterThan(standard.length)
    expect(full).toEqual(
      workflows.filter(
        (workflow) =>
          workflow.tier !== 'bmp' &&
          workflow.tier !== 'gif' &&
          workflow.tier !== 'heif' &&
          workflow.tier !== 'ico' &&
          workflow.tier !== 'tiff' &&
          workflow.tier !== 'small-codecs' &&
          workflow.tier !== 'web-codecs' &&
          workflow.tier !== 'webp',
      ),
    )
    expect(bmp).toEqual(workflows.filter((workflow) => workflow.tier === 'bmp'))
    expect(heif).toEqual(workflows.filter((workflow) => workflow.tier === 'heif'))
    expect(gif).toEqual(workflows.filter((workflow) => workflow.tier === 'gif'))
    expect(ico).toEqual(workflows.filter((workflow) => workflow.tier === 'ico'))
    expect(tiff).toEqual(workflows.filter((workflow) => workflow.tier === 'tiff'))
    expect(smallCodecs).toEqual(workflows.filter((workflow) => workflow.tier === 'small-codecs'))
    expect(webp).toEqual(workflows.filter((workflow) => workflow.tier === 'webp'))
  })

  it('rejects unknown profiles', () => {
    expect(() => workflowsForProfile('quick-ish')).toThrow('Unknown profile: quick-ish')
  })
})
