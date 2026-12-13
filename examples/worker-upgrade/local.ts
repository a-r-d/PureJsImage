import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

export async function localWorker(entry: string, alias: Record<string, string> = {}) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    // Only the checkout test should resolve the repository's source aliases.
    tsconfig: process.argv.includes('--checkout')
      ? 'checkout/tsconfig.source.json'
      : 'tsconfig.json',
    alias,
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const bundle = outputFiles[0]
  assert(bundle)
  return new Miniflare({
    cf: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'preview',
          compatibilityDate: '2026-12-08',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: bundle.text } },
          },
        },
      },
    ],
  })
}
