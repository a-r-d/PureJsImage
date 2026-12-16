import { describe, expect, it, vi } from 'vitest'
import { connectJpegXlWorker } from '../src/jpegxl-worker.ts'
import type { JpegXlJob } from '../src/runtime.ts'

const tile: JpegXlJob = {
  kind: 'encode',
  width: 1,
  height: 1,
  format: 'rgb8',
  pixels: Uint8Array.of(1, 2, 3),
  limit: 1024,
  workingBytes: 1_048_576,
  outputLimit: 1024,
}

describe('JPEG XL worker lifecycle', () => {
  it('reuses one worker and never redirects a late reply after a failed job', async () => {
    let respond: (value: unknown) => void = () => {}
    const terminate = vi.fn(async () => {})
    const worker = connectJpegXlWorker(
      (reply) => {
        respond = reply
      },
      () => {},
      terminate,
    )
    const first = worker.run(tile, [])
    expect(await worker.run(tile, [])).toBeUndefined()
    respond(Uint8Array.of(9))
    expect(await first).toEqual(Uint8Array.of(9))
    const second = worker.run(tile, [])
    respond(undefined)
    expect(await second).toBeUndefined()
    respond(Uint8Array.of(10))
    expect(await worker.run(tile, [])).toBeUndefined()
    await worker.close()
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('allows local replay on a synchronous transfer failure', async () => {
    const worker = connectJpegXlWorker(
      () => {},
      () => {
        throw new Error('postMessage failed')
      },
      async () => {},
    )
    expect(await worker.run(tile, [])).toBeUndefined()
  })

  it('terminates on cancellation, preserving the abort reason', async () => {
    const controller = new AbortController()
    const terminate = vi.fn(async () => {})
    const worker = connectJpegXlWorker(
      () => {},
      () => {},
      terminate,
    )
    const result = worker.run(tile, [], controller.signal)
    const reason = new Error('cancelled')
    controller.abort(reason)
    await expect(result).rejects.toBe(reason)
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('releases a waiter when the host silently fails to load a module', async () => {
    vi.useFakeTimers()
    try {
      const worker = connectJpegXlWorker(
        () => {},
        () => {},
        async () => {},
      )
      const result = worker.run(tile, [])
      await vi.runAllTimersAsync()
      expect(await result).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
