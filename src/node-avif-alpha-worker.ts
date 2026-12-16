import { parentPort } from 'node:worker_threads'
import { loadEncoderCdfs } from './codecs/av1-coeff-encode.ts'
import { Av1LosslessTile } from './codecs/av1-encode-lossless.ts'
import type { AlphaSource } from './node-codec-workers.ts'

const defaults = await loadEncoderCdfs(0)
parentPort?.once(
  'message',
  ({ yStride, midpoint, predict, paddedHeight, samples }: AlphaSource) => {
    const Plane = midpoint === 128 ? Uint8Array : Uint16Array
    const y = new Plane(68 * yStride)
    const tile = new Av1LosslessTile(
      {
        y,
        u: new Plane(0),
        v: new Plane(0),
        yStride,
        yHeight: 68,
        chromaStride: 0,
        chromaHeight: 0,
      },
      defaults,
      midpoint,
      predict,
    )
    parentPort?.on('message', (top: number) => {
      if (top === -1) {
        const result = tile.finish()
        parentPort?.postMessage(result, result.buffer instanceof ArrayBuffer ? [result.buffer] : [])
        return
      }
      const rows = Math.min(64, paddedHeight - top)
      y.set(samples.subarray(top * yStride, (top + rows) * yStride), top ? 4 * yStride : 0)
      tile.encodeBand(top, rows)
    })
  },
)
