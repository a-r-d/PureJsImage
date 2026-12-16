import { parentPort } from 'node:worker_threads'
import { createAvifFrameEncoder } from './codecs/avif-encode.ts'
import { pixelBytesPerPixel } from './pixel.ts'
import type { AvifGridWorkerOptions } from './runtime.ts'

// The owning encoder validates the cell configuration once before starting workers.
parentPort?.on(
  'message',
  async ({ options, data }: { options: AvifGridWorkerOptions; data: Uint8Array }) => {
    try {
      const { width, height, pixelFormat: format } = options
      const stride = width * pixelBytesPerPixel(format)
      const encoder = await createAvifFrameEncoder(options, 'grid')
      await encoder.write({ x: 0, y: 0, width, height, stride, format, data })
      const frame = await encoder.finishFrame()
      const transfer = [frame.color.bytes.buffer, frame.alpha?.bytes.buffer].filter(
        (buffer) => buffer instanceof ArrayBuffer,
      )
      parentPort?.postMessage(frame, transfer)
    } catch {
      // The owner retries the original input locally, including any codec errors.
      parentPort?.postMessage(undefined)
    }
  },
)
