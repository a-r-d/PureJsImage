import { Worker } from 'node:worker_threads'
import type { EncodedAvifFrame } from './codecs/avif-encode.ts'
import type { AvifGridWorker, AvifGridWorkerOptions } from './runtime.ts'

export const createNodeAvifGridWorker = (options: AvifGridWorkerOptions): AvifGridWorker => {
  // TypeScript source runs directly in development. The package ships ESM JavaScript.
  const entry = new URL(
    import.meta.url.endsWith('.ts') ? './node-avif-grid-worker.ts' : './node-avif-grid-worker.js',
    import.meta.url,
  )
  const worker = new Worker(entry, { execArgv: [] })
  let failed = false
  let pending: ((frame: EncodedAvifFrame | undefined) => void) | undefined
  const finish = (frame: EncodedAvifFrame | undefined) => {
    worker.unref()
    const resolve = pending
    pending = undefined
    resolve?.(frame)
  }
  const fail = () => {
    failed = true
    finish(undefined)
  }
  worker.on('message', finish)
  worker.on('messageerror', fail)
  worker.on('error', fail)
  worker.on('exit', fail)
  worker.unref()
  return {
    async encode(pixels) {
      if (failed || pending) return undefined
      return new Promise((resolve) => {
        pending = resolve
        try {
          // Clone one packed cell. Transferring its buffer would prevent replay.
          worker.ref()
          worker.postMessage({ options, data: pixels })
        } catch {
          fail()
        }
      })
    },
    async close() {
      fail()
      await worker.terminate()
    },
  }
}
