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

/** Exercise bare imports from the installed tarball, without checkout aliases or dead-code removal. */
export async function buildPackedBrowser(consumerDirectory: string) {
  const result = await build({
    absWorkingDir: consumerDirectory,
    stdin: {
      resolveDir: consumerDirectory,
      contents: `
        export * as root from 'purejsimage'
        export * as browser from 'purejsimage/browser'
        export * as measurements from 'purejsimage/analysis/measurements'
        export * as scientific from 'purejsimage/scientific/browser'
        export * as png from 'purejsimage/codecs/png'
      `,
    },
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
  const imports = result.metafile.inputs['<stdin>']?.imports
  const dist = 'node_modules/purejsimage/dist/'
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
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input !== '<stdin>' && !input.startsWith(dist))
      throw new Error(`Packed browser graph escaped the installed package: ${input}`)
  }
  const body = result.outputFiles[0]?.text
  assert.ok(body, 'Missing installed browser bundle')
  return body
}
