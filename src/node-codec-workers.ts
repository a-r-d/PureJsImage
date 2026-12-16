import { Worker } from 'node:worker_threads'
import type { SamplePlane } from './codecs/av1-encode-lossless.ts'
import type { Av1DecodedFrame } from './codecs/av1-intra.ts'
import type { AvifLosslessTile, EncodedAvifFrame } from './codecs/avif-encode.ts'
import type {
  AvifAlphaWorker,
  AvifAlphaWorkerOptions,
  AvifDecodeCell,
  AvifDecodeWorker,
  AvifGridWorker,
  AvifGridWorkerOptions,
} from './runtime.ts'

// One in-flight result per worker. Failure releases the waiter so the owner
// can always retry from its original inputs, even after a transfer.
export const startWorker = <Result>(entry: string) => {
  const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
  const worker = new Worker(new URL(entry + extension, import.meta.url), { execArgv: [] })
  let failed = false
  let pending: ((result: Result | undefined) => void) | undefined
  const finish = (result: Result | undefined) => {
    worker.unref()
    const resolve = pending
    pending = undefined
    resolve?.(result)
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
  const post = (data: unknown, transfer: ArrayBuffer[] = []) => {
    if (failed) return
    try {
      worker.postMessage(data, transfer)
    } catch {
      fail()
    }
  }
  return {
    post,
    async run(data: unknown, transfer?: ArrayBuffer[]): Promise<Result | undefined> {
      if (failed || pending) return undefined
      return new Promise((resolve) => {
        pending = resolve
        worker.ref()
        post(data, transfer)
      })
    },
    async close() {
      fail()
      await worker.terminate()
    },
  }
}

export const createNodeAvifGridWorker = (options: AvifGridWorkerOptions): AvifGridWorker => {
  const worker = startWorker<EncodedAvifFrame>('./node-avif-grid-worker')
  return {
    // Clone one packed cell. Transferring its buffer would prevent replay.
    encode: (data) => worker.run({ options, data }),
    close: worker.close,
  }
}

export const createNodeAvifDecodeWorker = (): AvifDecodeWorker => {
  const worker = startWorker<readonly Av1DecodedFrame[]>('./node-avif-decode-worker')
  return {
    decode(cells: readonly AvifDecodeCell[]) {
      // A tile may be a view into the complete source. Transfer just its bytes.
      const transfer: ArrayBuffer[] = []
      const payload = cells.map(({ sequence, frame }) => ({
        sequence,
        frame: {
          header: frame.header,
          tiles: frame.tiles.map((tile) => {
            const data = Uint8Array.from(tile.data)
            transfer.push(data.buffer)
            return { ...tile, data }
          }),
        },
      }))
      return worker.run(payload, transfer)
    },
    close: worker.close,
  }
}

export interface AlphaSource extends AvifAlphaWorkerOptions {
  readonly samples: SamplePlane
}

export const createNodeAvifAlphaWorker = (
  options: AvifAlphaWorkerOptions,
  band: SamplePlane,
  fallback: AvifLosslessTile,
): AvifAlphaWorker => {
  const { yStride, paddedHeight } = options
  // Each non-overlapping band is published once. The worker never mutates
  // these samples and a failed worker can be replayed without the RGB input.
  const buffer = new SharedArrayBuffer(paddedHeight * yStride * band.BYTES_PER_ELEMENT)
  const samples = band instanceof Uint8Array ? new Uint8Array(buffer) : new Uint16Array(buffer)
  const worker = startWorker<Uint8Array>('./node-avif-alpha-worker')
  worker.post({ ...options, samples } satisfies AlphaSource)
  return {
    encodeBand(top, rows) {
      const start = top ? 4 * yStride : 0
      samples.set(band.subarray(start, start + rows * yStride), top * yStride)
      worker.post(top)
    },
    async finish(signal) {
      const result = await worker.run(-1)
      if (result) return result
      signal?.throwIfAborted()
      for (let top = 0; top < paddedHeight; top += 64) {
        const rows = Math.min(64, paddedHeight - top)
        band.set(samples.subarray(top * yStride, (top + rows) * yStride), top ? 4 * yStride : 0)
        fallback.encodeBand(top, rows)
      }
      return fallback.finish()
    },
    close: worker.close,
  }
}
