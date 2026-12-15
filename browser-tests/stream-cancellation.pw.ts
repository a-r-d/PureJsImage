import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const streams: typeof import('../src/streams.ts')
declare const pngOutput: typeof import('../tests/helpers/browser-png-output.ts')

test('PNG compression preserves rows from a reused filter buffer', async ({ page }) => {
  await loadBundles(page, { pngOutput: 'tests/helpers/browser-png-output.ts' })
  expect(await page.evaluate(() => pngOutput.borrowedPngRows())).toEqual(
    Array.from({ length: 96 }, (_, i) => i),
  )
})

test('a failed PNG sink interrupts browser compression', async ({ page }) => {
  await loadBundles(page, { pngOutput: 'tests/helpers/browser-png-output.ts' })
  expect(await page.evaluate(() => pngOutput.failPngOutput())).toEqual({
    reported: true,
    aborted: true,
  })
})

test('a Web sink releases its writer when its own signal aborts', async ({ page }) => {
  await loadBundles(page, { streams: 'src/streams.ts' })
  const result = await page.evaluate(async () => {
    const idle = new AbortController()
    let aborted = false
    const target = new WritableStream<Uint8Array>({
      abort(reason) {
        aborted = reason === idle.signal.reason
      },
    })
    const sink = streams.webSink(target, { signal: idle.signal })
    await sink.write(Uint8Array.of(1))
    idle.abort()

    const active = new AbortController()
    const blocked = new WritableStream<Uint8Array>({
      write() {
        active.abort()
        return new Promise<void>(() => {})
      },
    })
    const writer = streams.webSink(blocked, { signal: active.signal })
    const reason = await writer.write(Uint8Array.of(2)).catch((error: unknown) => error)
    const cleanup = new AbortController()
    const stalled = new WritableStream<Uint8Array>({
      abort() {
        queueMicrotask(() => cleanup.abort())
        return new Promise<void>(() => {})
      },
    })
    await streams.webSink(stalled, { signal: cleanup.signal }).abort(new Error('Encoding failed'))
    return [aborted, target.locked, reason === active.signal.reason, blocked.locked, stalled.locked]
  })
  expect(result).toEqual([true, false, true, false, false])
})
