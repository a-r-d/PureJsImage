import { expect, it } from 'vitest'
import { browserRuntime } from '../src/browser-runtime.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { createAvifGridEncoder } from '../src/codecs/avif-grid-encode.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'

const tileSize = 256
const width = 521
const height = 16384
const stride = width * 4 + 5
const pixels = Uint8Array.from({ length: stride * tileSize }, (_, i) => (i * 23 + (i >> 8)) & 255)
const options = { tileSize, lossless: 'rgb' }

// Exercise the actual large-image scheduling policy without allocating a full
// source image. One complete tile row must be available to the sink immediately.
async function firstRow(runtime: ImageRuntime, threads?: number) {
  const sink = new Uint8ArraySink()
  const encoder = await createAvifGridEncoder(sink, {
    width,
    height,
    pixelFormat: 'rgba8',
    options,
    runtime,
    ...(threads && { threads }),
  })
  try {
    for (let y = 0; y < tileSize; y += 73) {
      const count = Math.min(73, tileSize - y)
      const data = pixels.slice(y * stride, (y + count) * stride)
      await encoder.write({ x: 0, y, width, height: count, stride, format: 'rgba8', data })
      data.fill(0)
    }
    return Buffer.from(sink.toUint8Array())
  } finally {
    await encoder.abort?.(undefined)
  }
}

it('emits identical ordered AVIF cells with a real worker and a failed worker', async () => {
  let opened = 0,
    closed = 0,
    finished = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    async createAvifGridWorker(config) {
      const order = ++opened
      const worker = await nodeRuntime.createAvifGridWorker?.(config)
      if (!worker) throw new Error('Missing worker')
      return {
        async encode(data) {
          if (order === 2) throw new Error('Simulated worker failure')
          const frame = await worker.encode(data)
          if (frame) finished++
          return frame
        },
        async close() {
          await worker.close()
          closed++
        },
      }
    },
  }
  const sequential = await firstRow(runtime)
  expect(opened).toBe(0)
  expect(sequential.length).toBeGreaterThan(1000)
  const parallel = await firstRow(runtime, 3)
  expect(parallel.equals(sequential)).toBe(true)
  expect({ opened, closed, finished }).toEqual({ opened: 2, closed: 2, finished: 1 })
})

it('falls back before encoding if a worker cannot start and when the runtime has no worker adapter', async () => {
  let attempts = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    async createAvifGridWorker() {
      attempts++
      throw new Error('Workers unavailable')
    },
  }
  const sequential = await firstRow(runtime, 1)
  expect(attempts).toBe(0)
  expect((await firstRow(runtime, 2)).equals(sequential)).toBe(true)
  expect(attempts).toBe(1)
  expect((await firstRow(browserRuntime, 2)).equals(sequential)).toBe(true)
})

it('skips startup for small AVIF grids and when staging would exceed the byte limit', async () => {
  let opened = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    async createAvifGridWorker() {
      opened++
      return undefined
    },
  }
  for (const [columns, rows, limit] of [
    [width, tileSize, 1 << 25],
    [8192, 1024, 8 * 1024 * 1024],
  ] as const) {
    const encoder = await createAvifGridEncoder(new Uint8ArraySink(), {
      width: columns,
      height: rows,
      pixelFormat: 'rgba8',
      options,
      runtime,
      threads: 3,
      limits: {
        ...defaultImageLimits,
        maxDecodedBytes: limit,
      },
    })
    await encoder.abort?.(undefined)
  }
  expect(opened).toBe(0)
})

it('caps explicit jobs by available CPUs and closes a blocked worker on cancellation', async () => {
  const controller = new AbortController()
  const reason = new Error('Stop grid')
  let opened = 0,
    closed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 2,
    async createAvifGridWorker() {
      opened++
      return {
        async encode() {
          setImmediate(() => controller.abort(reason))
          return new Promise<undefined>(() => {})
        },
        async close() {
          closed++
        },
      }
    },
  }
  const Image = createImageLibraryForPlatform([avifCodec], { ...nodePlatform, runtime })
  const output = Image.create({ width, height, threads: 99 }).avif({ tileSize, lossless: 'rgb' })
  await expect(output.toUint8Array({ signal: controller.signal })).rejects.toBe(reason)
  expect({ opened, closed }).toEqual({ opened: 1, closed: 1 })
})
