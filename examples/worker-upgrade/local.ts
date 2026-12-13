import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

// Bundle each Worker separately. Each entry uses its nearest tsconfig.json.
export async function localWorker(entry: string) {
  const { outputFiles } = await build({
    entryPoints: [entry],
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
