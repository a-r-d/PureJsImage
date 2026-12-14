import { createImageLibrary, ImageError } from '../../src/browser.ts'
import { avifCodec } from '../../src/codec-entries/avif.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { createImageWorker } from '../../src/worker.ts'

const rejected = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    if (error instanceof ImageError) return error.code
    return error instanceof Error ? error.name : String(error)
  }
  throw new Error('Expected worker rejection')
}

export const run = async (code: string) => {
  const urls: string[] = []
  let workers = 0
  const spawn = (source = code) => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    urls.push(url)
    workers++
    return new Worker(url, { type: 'module' })
  }
  const client = createImageWorker(() => spawn(), { maxQueuedJobs: 1, maxInputBytes: 4096 })
  const images = createImageLibrary([jpegCodec, pngCodec, webpCodec, avifCodec])
  const input = await images
    .fromRaw(
      Uint8Array.from({ length: 256 * 3 }, (_, i) => Math.imul(i * i, 2654435761) >>> 24),
      { width: 16, height: 16, format: 'rgb8' },
    )
    .png()
    .toBuffer()
  const job = {
    format: 'jpeg',
    quality: 83,
    crop: { x: 1, y: 2, width: 12, height: 10 },
    resize: { width: 8 },
  } as const
  const source = await images.open(input)
  const expected = await source.crop(job.crop).resize(job.resize).jpeg({ quality: 83 }).toBuffer()
  const same = (a: Uint8Array, b = expected) =>
    a.length === b.length && a.every((v, i) => v === b[i])
  const progress: string[] = []
  const blob = new Blob([input.slice()])
  const copy = new Uint8Array(input.length + 4)
  copy.set(input, 2)
  const view = copy.subarray(2, -2)
  const first = client.run(view, job, { onProgress: (stage) => progress.push(stage) })
  copy.fill(0)
  const owned = input.slice()
  const queued = client.run(owned, job, { transfer: true })
  const detached = owned.byteLength === 0
  const extra = input.slice()
  const full = await rejected(client.run(extra, job, { transfer: true }))
  const parity = same(await first) && same(await queued) && same(await client.run(blob, job))
  const clamped = {
    width: 20,
    height: 16,
    withoutEnlargement: 'clamp',
    kernel: 'mitchell',
  } as const
  const minimum = { width: 8, withoutReduction: true, kernel: 'lanczos2' } as const
  const bounds =
    same(
      await client.run(input, { format: 'png', resize: clamped }),
      await source.resize(clamped).png().toBuffer(),
    ) &&
    same(
      await client.run(input, { format: 'png', resize: minimum }),
      await source.resize(minimum).png().toBuffer(),
    )
  const reused = workers
  const partial = await rejected(client.run(view, job, { transfer: true }))
  const oversize = await rejected(client.run(new Uint8Array(4097), job))
  const tooManyPixels = await rejected(
    client.run(input, { format: 'png', resize: { width: 100, height: 100 } }),
  )
  const tooLargeOutput = await rejected(
    client.run(input, { format: 'png', resize: { width: 64, height: 64 } }),
  )
  const badInput = await rejected(client.run(Uint8Array.of(0), job))
  const afterError = same(await client.run(input, job))
  const otherFormats =
    same(await client.run(input, { format: 'png' }), await source.png().toBuffer()) &&
    same(await client.run(input, { format: 'webp' }), await source.webp().toBuffer()) &&
    same(
      await client.run(input, { format: 'avif', quality: 70 }),
      await source.avif({ quality: 70 }).toBuffer(),
    )
  const beforeAbort = new AbortController()
  beforeAbort.abort()
  const early = await rejected(
    client.run(extra, job, { signal: beforeAbort.signal, transfer: true }),
  )
  const running = new AbortController()
  const waiting = new AbortController()
  const active = rejected(
    client.run(input, job, { signal: running.signal, onProgress: () => running.abort() }),
  )
  const pending = rejected(client.run(input, job, { signal: waiting.signal }))
  waiting.abort()
  const next = client.run(input, job)
  const cancellation = [early, await active, await pending]
  const recovered = same(await next)
  const afterAbort = workers
  const callback = rejected(
    client.run(input, job, {
      onProgress() {
        throw new TypeError('Progress failed')
      },
    }),
  )
  const following = client.run(input, job)
  const callbackRecovery = [await callback, same(await following)]
  const current = rejected(client.run(input, job))
  const last = rejected(client.run(input, job))
  client.close()
  client.close()
  const closed = [await current, await last, await rejected(client.run(input, job))]
  let crash = true
  const restart = createImageWorker(() => {
    if (!crash) return spawn()
    crash = false
    return spawn('throw new Error("Worker startup failed")')
  })
  const failed = rejected(restart.run(input, job))
  const retry = restart.run(input, job)
  const failure = [await failed, same(await retry)]
  restart.close()
  const timeout = createImageWorker(() => spawn(''), { timeoutMs: 50 })
  const stalled = await rejected(timeout.run(input, job))
  timeout.close()
  for (const maxQueuedBytes of [-1, 0.5, Infinity]) {
    try {
      createImageWorker(() => spawn(), { maxQueuedBytes })
      throw new Error('Worker accepted an invalid queue size')
    } catch (error) {
      if (!(error instanceof ImageError && error.code === 'INVALID_INPUT')) throw error
    }
  }
  const bounded = createImageWorker(() => spawn(), {
    maxQueuedJobs: 4,
    maxQueuedBytes: input.length * 2,
  })
  const activeJob = new AbortController()
  const queuedJob = new AbortController()
  const started = rejected(bounded.run(input, job, { signal: activeJob.signal }))
  const waitingBlob = rejected(bounded.run(blob, job, { signal: queuedJob.signal }))
  const accepted = input.slice()
  const waitingBytes = bounded.run(accepted, job, { transfer: true })
  // There are still two job slots. The waiting Blob and buffer fill the byte allowance.
  const excess = input.slice()
  const queueLimit = await rejected(bounded.run(excess, job, { transfer: true }))
  queuedJob.abort()
  const replacement = bounded.run(blob, job)
  activeJob.abort()
  // The next job has the active slot, even before its startup microtask.
  copy.set(input, 2)
  const lastJob = bounded.run(view, job)
  const queueRecovery = [
    await started,
    await waitingBlob,
    same(await waitingBytes),
    same(await replacement),
    same(await lastJob),
  ]
  bounded.close()
  const noWaiting = createImageWorker(() => spawn(), { maxQueuedBytes: 0 })
  const immediate = noWaiting.run(blob, job)
  const noQueue = await rejected(noWaiting.run(blob, job))
  const immediateOnly = same(await immediate) && same(await noWaiting.run(input, job))
  noWaiting.close()
  for (const url of urls) URL.revokeObjectURL(url)
  return {
    progress,
    detached,
    full,
    unchanged: same(extra, input),
    parity,
    bounds,
    reused,
    partial,
    oversize,
    tooManyPixels,
    tooLargeOutput,
    badInput,
    afterError,
    otherFormats,
    cancellation,
    recovered,
    afterAbort,
    callbackRecovery,
    closed,
    failure,
    stalled,
    queueLimit,
    ownership: [accepted.byteLength === 0, same(excess, input)],
    queueRecovery,
    noQueue,
    immediateOnly,
  }
}
