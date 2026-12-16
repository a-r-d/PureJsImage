import { expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'

// Three distinct tiles with a partial right edge just over the worker threshold.
const width = 2501
const height = 421
const pixels = new Uint8Array(width * height * 3)
for (let i = 0; i < pixels.length; i++) pixels[i] = (i + (i >>> 13)) & 255

const image = (runtime: ImageRuntime, threads?: number) =>
  createImageLibraryForPlatform([jpegxlCodec], { ...nodePlatform, runtime }).fromRaw(pixels, {
    width,
    height,
    format: 'rgb8',
    ...(threads && { threads }),
  })

it('uses a real worker and replays a lost tile after transfer without changing JPEG XL bytes', async () => {
  let opened = 0,
    closed = 0,
    completed = 0,
    failed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 3,
    async createJpegXlWorker() {
      const id = ++opened
      const worker = await nodeRuntime.createJpegXlWorker?.()
      if (!worker) throw new Error('Missing Node worker')
      return {
        async run(job, transfer, signal) {
          if (id === 2) {
            structuredClone(job, { transfer })
            failed++
            throw new Error('Lost the response')
          }
          const section = await worker.run(job, transfer, signal)
          if (section) completed++
          return section
        },
        async close() {
          closed++
          await worker.close()
        },
      }
    },
  }
  const serial = await image(runtime).jpegxl().toUint8Array()
  expect(opened).toBe(0)
  const threaded = await image(runtime, 99).jpegxl().toUint8Array()
  expect(Buffer.compare(threaded, serial)).toBe(0)
  expect({ opened, closed, completed, failed }).toEqual({
    opened: 2,
    closed: 2,
    completed: 1,
    failed: 1,
  })
})

it('skips worker startup under a tight working budget and recovers from unavailable workers', async () => {
  let attempts = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 4,
    async createJpegXlWorker() {
      attempts++
      throw new Error('Workers unavailable')
    },
  }
  const limited = await image(runtime, 4)
    .jpegxl({ maxWorkingBytes: 64 * 1024 * 1024 })
    .toUint8Array()
  expect(attempts).toBe(0)
  const unavailable = await image(runtime, 4).jpegxl().toUint8Array()
  expect(attempts).toBe(1)
  expect(Buffer.compare(unavailable, limited)).toBe(0)
})

it('closes a blocked worker on cancellation and preserves the signal reason', async () => {
  const controller = new AbortController()
  const reason = new Error('Stop JPEG XL encode')
  let closed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 2,
    async createJpegXlWorker() {
      return {
        async run() {
          setImmediate(() => controller.abort(reason))
          return new Promise<undefined>(() => {})
        },
        async close() {
          closed++
        },
      }
    },
  }
  await expect(image(runtime, 2).jpegxl().toUint8Array({ signal: controller.signal })).rejects.toBe(
    reason,
  )
  expect(closed).toBe(1)
})
