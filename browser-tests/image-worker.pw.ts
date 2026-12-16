import { expect, type Page, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'

const bundle = async (path: string) => {
  const output = await build({
    entryPoints: [path],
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

const runWorkerTest = async (page: Page, path: string, samples: number[][] = []) => {
  const [client, entry] = await Promise.all([
    bundle(path),
    bundle('tests/helpers/image-worker-entry.ts'),
  ])
  await page.goto('/')
  await page.addScriptTag({ content: client })
  return page.evaluate(
    async ({ code, samples }): Promise<unknown> => {
      const api: unknown = Reflect.get(globalThis, 'workerTest')
      if (!api || typeof api !== 'object' || !('run' in api) || typeof api.run !== 'function')
        throw new Error('Missing worker test')
      return api.run(code, samples)
    },
    { code: entry, samples },
  )
}

test('image worker ownership, parity, limits, cancellation, recovery and shutdown', async ({
  page,
}) => {
  const result = await runWorkerTest(page, 'tests/helpers/image-worker.ts')
  expect(result).toEqual({
    progress: ['opening', 'processing', 'writing'],
    detached: true,
    full: 'LIMIT_EXCEEDED',
    unchanged: true,
    parity: true,
    bounds: true,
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
    queueLimit: 'LIMIT_EXCEEDED',
    ownership: [true, true],
    queueRecovery: ['AbortError', 'AbortError', true, true, true],
    noQueue: 'LIMIT_EXCEEDED',
    immediateOnly: true,
  })
})

test('image worker orients before crop and fits JPEG and WebP uploads within byte limits', async ({
  page,
}) => {
  const pixels = Uint8Array.from(
    { length: 64 * 48 * 3 },
    (_, i) => Math.imul(i * i, 2654435761) >>> 24,
  )
  const samples: number[][] = []
  for (let orientation = 1; orientation <= 8; orientation++) {
    const photo = await sharp(pixels, { raw: { width: 64, height: 48, channels: 3 } })
      .withMetadata({ orientation })
      .jpeg({ quality: 94 })
      .toBuffer()
    samples.push(Array.from(photo))
  }
  const result = await runWorkerTest(page, 'tests/helpers/worker-upload.ts', samples)
  expect(result).toEqual({
    defaultSize: [64, 48],
    uprightSize: [48, 64],
    fallbackSize: [12, 16],
    progress: ['opening', 'processing', 'writing'],
    abort: 'AbortError',
    impossible: 'LIMIT_EXCEEDED',
    serverLimit: 'LIMIT_EXCEEDED',
    staleWorker: 'LIMIT_EXCEEDED',
    staleOrientation: 'UNSUPPORTED_OPERATION',
    staleResize: 'UNSUPPORTED_OPERATION',
    staleTarget: 'UNSUPPORTED_OPERATION',
  })
})
