import { resolve } from 'node:path'
import { build } from 'esbuild'

export const buildBrowserBundles = (outdir: string, entryPoints: Record<string, string>) =>
  build({
    absWorkingDir: process.cwd(),
    bundle: true,
    entryPoints,
    plugins: [
      {
        name: 'browser-package-root',
        setup(build) {
          // The repository tsconfig maps this import to Node. Match the public
          // package's browser condition while exercising examples against source.
          build.onResolve({ filter: /^purejsimage$/ }, () => ({ path: resolve('src/browser.ts') }))
        },
      },
    ],
    format: 'esm',
    legalComments: 'none',
    logLevel: 'silent',
    minify: true,
    outdir,
    platform: 'browser',
    sourcemap: false,
    target: ['es2022'],
  })
