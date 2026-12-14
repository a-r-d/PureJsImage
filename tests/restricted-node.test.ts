import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

it('runs in-memory image and scientific workflows without optional runtime capabilities', async () => {
  // Bundle before imposing restrictions. Node's own TypeScript loader can require WASM.
  const bundle = await build({
    entryPoints: ['tests/helpers/restricted-node.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    write: false,
  })
  const program = bundle.outputFiles[0]
  if (!program) throw new Error('Missing restricted Node test bundle')
  const result = execFileSync(
    process.execPath,
    [
      process.allowedNodeEnvironmentFlags.has('--permission')
        ? '--permission'
        : '--experimental-permission',
      '--disallow-code-generation-from-strings',
      '--jitless',
      '--max-old-space-size=64',
      '--input-type=module',
      '-',
    ],
    { input: program.contents, encoding: 'utf8', timeout: 15_000, env: {}, stdio: 'pipe' },
  )
  expect(result.trim()).toBe('ok')
})
