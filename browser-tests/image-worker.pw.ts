import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

const bundle = async (name: string) => {
  const output = await build({
    entryPoints: [`tests/helpers/${name}.ts`],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'workerTest',
    write: false,
  })
  const code = output.outputFiles[0]?.text
  if (!code) throw new Error('Missing worker test bundle')
  return code
}

test('image worker ownership, parity, limits, cancellation, recovery and shutdown', async ({
  page,
}) => {
  const [client, entry] = await Promise.all([bundle('image-worker'), bundle('image-worker-entry')])
  await page.goto('/')
  await page.addScriptTag({ content: client })
  const result = await page.evaluate(async (code) => {
    const api: unknown = Reflect.get(globalThis, 'workerTest')
    if (!api || typeof api !== 'object' || !('run' in api) || typeof api.run !== 'function')
      throw new Error('Missing worker test')
    return api.run(code)
  }, entry)
  expect(result).toEqual({
    progress: ['opening', 'processing', 'writing'],
    detached: true,
    full: 'LIMIT_EXCEEDED',
    unchanged: true,
    parity: true,
    reused: 1,
    partial: 'INVALID_INPUT',
    oversize: 'LIMIT_EXCEEDED',
    tooManyPixels: 'LIMIT_EXCEEDED',
    tooLargeOutput: 'LIMIT_EXCEEDED',
    badInput: 'UNSUPPORTED_FORMAT',
    afterError: true,
    otherFormats: true,
    cancellation: ['AbortError', 'AbortError', 'AbortError'],
    recovered: true,
    afterAbort: 2,
    callbackRecovery: ['TypeError', true],
    closed: ['AbortError', 'AbortError', 'UNSUPPORTED_OPERATION'],
    failure: ['Error', true],
    stalled: 'TimeoutError',
  })
})
