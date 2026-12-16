import type { JpegXlJob, JpegXlWorker } from './runtime.ts'

// The caller holds the original input until the job succeeds. An unavailable
// worker, a failed module load or a lost reply all permit the same local retry.
export const connectJpegXlWorker = (
  listen: (reply: (data: unknown) => void, fail: () => void) => void,
  post: (job: JpegXlJob, transfer: ArrayBuffer[]) => void,
  terminate: () => Promise<void>,
): JpegXlWorker => {
  let pending: ((bytes: Uint8Array | undefined) => void) | undefined
  let closing: Promise<void> | undefined

  const close = (): Promise<void> => {
    if (!closing) {
      closing = Promise.resolve()
        .then(terminate)
        .catch(() => {})
      pending?.(undefined)
    }
    return closing
  }
  const fail = () => {
    void close()
  }
  listen((data) => {
    if (data instanceof Uint8Array && data.length > 0) pending?.(data)
    else fail()
  }, fail)

  return {
    close,
    async run(job, transfer, signal) {
      signal?.throwIfAborted()
      if (closing || pending) return undefined
      const result = await new Promise<Uint8Array | undefined>((resolve) => {
        // Some hosts silently drop worker startup errors. Never stall a pipeline forever.
        const timeout = setTimeout(fail, 60_000)
        pending = (bytes) => {
          pending = undefined
          clearTimeout(timeout)
          signal?.removeEventListener('abort', fail)
          resolve(bytes)
        }
        signal?.addEventListener('abort', fail, { once: true })
        try {
          post(job, transfer)
        } catch {
          fail()
        }
      })
      if (!result) await close()
      signal?.throwIfAborted()
      return result
    },
  }
}
