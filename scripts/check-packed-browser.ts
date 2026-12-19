import assert from 'node:assert/strict'
import { isBuiltin } from 'node:module'
import { build, type Metafile } from 'esbuild'

export function assertPortableInputs({ inputs }: Metafile) {
  for (const [input, metadata] of Object.entries(inputs)) {
    if (/\/(?:node(?:-|\.js$)|analysis\/measurements\/(?:cli|directory)\.js$)/u.test(input))
      throw new Error(`Packed browser graph contains a Node-only module: ${input}`)
    for (const imported of metadata.imports) {
      for (const name of [imported.original, imported.path]) {
        if (name && (isBuiltin(name) || name.startsWith('node:')))
          throw new Error(`Packed browser input ${input} contains Node built-in ${name}`)
      }
    }
  }
}

const dist = 'node_modules/purejsimage/dist/'

/** Resolve the installed tarball without checkout aliases or dead-code removal. */
async function bundle(consumerDirectory: string, contents: string) {
  const result = await build({
    absWorkingDir: consumerDirectory,
    stdin: { resolveDir: consumerDirectory, contents },
    tsconfigRaw: {},
    bundle: true,
    platform: 'browser',
    format: 'esm',
    treeShaking: false,
    ignoreAnnotations: true,
    metafile: true,
    write: false,
  })
  assertPortableInputs(result.metafile)
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input !== '<stdin>' && !input.startsWith(dist))
      throw new Error(`Packed browser graph escaped the installed package: ${input}`)
  }
  return result
}

/** Check optional entry points too, without running them in the browser smoke test. */
export async function checkBrowserExports(consumerDirectory: string, paths: readonly string[]) {
  const entries = paths
    .filter((path) => !path.endsWith('/node'))
    .map((path) => `purejsimage${path.slice(1)}`)
  const imports = entries.map((entry) => `import ${JSON.stringify(entry)}`)
  const result = await bundle(consumerDirectory, imports.join('\n'))
  const inputs = result.metafile.inputs
  assert.equal(inputs['<stdin>']?.imports.length, entries.length)
  console.log(
    `Checked ${entries.length} browser exports across ${Object.keys(inputs).length - 1} installed modules`,
  )
}

export async function buildPackedBrowser(consumerDirectory: string) {
  const result = await bundle(
    consumerDirectory,
    `
    export * as root from 'purejsimage'
    export * as browser from 'purejsimage/browser'
    export * as measurements from 'purejsimage/analysis/measurements'
    export * as scientific from 'purejsimage/scientific/browser'
    export * as png from 'purejsimage/codecs/png'
  `,
  )
  const imports = result.metafile.inputs['<stdin>']?.imports
  assert.deepEqual(
    imports?.map(({ path }) => path),
    [
      `${dist}browser.js`,
      `${dist}browser.js`,
      `${dist}analysis/measurements/index.js`,
      `${dist}scientific/browser.js`,
      `${dist}codec-entries/png.js`,
    ],
  )
  const body = result.outputFiles[0]?.text
  assert.ok(body, 'Missing installed browser bundle')
  return body
}
