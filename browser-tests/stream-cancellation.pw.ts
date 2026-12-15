import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const streams: typeof import('../src/streams.ts')

test('a Web sink releases its writer when its own signal aborts', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/streams.ts'],
    globalName: 'streams',
    platform: 'browser',
    format: 'iife',
    bundle: true,
    write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' })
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
    return [aborted, target.locked, reason === active.signal.reason, blocked.locked]
  })
  expect(result).toEqual([true, false, true, false])
})
