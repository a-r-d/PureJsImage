import { expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'

// The first worker gets four aligned groups from a frame with unaligned edges.
const width = 2041
const height = 1033
const pixels = new Uint8Array(width * height * 3)
for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 13 + (i >>> 10)) & 255

const encode = (runtime: ImageRuntime, threads: number, signal?: AbortSignal) =>
  createImageLibraryForPlatform([jpegxlCodec], { ...nodePlatform, runtime })
    .fromRaw(pixels, { width, height, format: 'rgb8', threads, ownership: 'borrow' })
    .jpegxl({ mode: 'lossy', effort: 1, distance: 1 })
    .toUint8Array(signal ? { signal } : {})

it('preserves lossy JPEG XL group selectors, DC samples and entropy bytes across worker failure', async () => {
  let launched = 0,
    replies = 0,
    closed = 0,
    failed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 3,
    async createJpegXlWorker() {
      const id = ++launched
      const worker = await nodeRuntime.createJpegXlWorker?.()
      if (!worker) throw new Error('Missing Node worker')
      return {
        async run(job, transfer, signal) {
          if (id === 2) {
            structuredClone(job, { transfer })
            failed++
            throw new Error('Lost the batched reply')
          }
          const result = await worker.run(job, transfer, signal)
          if (result && job.kind === 'lossy') replies++
          return result
        },
        async close() {
          await worker.close()
          closed++
        },
      }
    },
  }
  const serial = await encode(runtime, 1)
  expect(launched).toBe(0)
  const threaded = await encode(runtime, 3)
  expect(Buffer.compare(serial, threaded)).toBe(0)
  expect({ launched, closed, failed }).toEqual({ launched: 2, closed: 2, failed: 1 })
  expect(replies).toBeGreaterThan(0)
})

it('cancels pending lossy jobs and closes their workers before returning', async () => {
  const controller = new AbortController()
  const reason = new Error('Cancel lossy JPEG XL')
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
  await expect(encode(runtime, 2, controller.signal)).rejects.toBe(reason)
  expect(closed).toBe(1)
})

it('uses the serial path with a tight memory limit or unavailable worker runtime', async () => {
  let launched = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 2,
    async createJpegXlWorker() {
      launched++
      throw new Error('Worker runtime unavailable')
    },
  }
  const constrained = await createImageLibraryForPlatform([jpegxlCodec], {
    ...nodePlatform,
    runtime,
  })
    .fromRaw(pixels, { width, height, format: 'rgb8', threads: 2, ownership: 'borrow' })
    .jpegxl({ mode: 'lossy', effort: 1, distance: 1, maxWorkingBytes: 32 * 1024 * 1024 })
    .toUint8Array()
  expect(launched).toBe(0)
  expect(Buffer.compare(constrained, await encode(runtime, 2))).toBe(0)
  expect(launched).toBe(1)
})
