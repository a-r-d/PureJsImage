import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createAvifDecoder } from '../src/codecs/avif-decode.ts'
import { createAvifEncoder, createAvifFrameEncoder } from '../src/codecs/avif-encode.ts'
import { createAvifGridMux } from '../src/codecs/avif-grid-mux.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

it('preserves late alpha and partial edge bands, including worker loss', async () => {
  const width = 1537
  const height = 1327
  const pixels = Buffer.alloc(width * height * 4, 255)
  let started = 0
  let replayed = 0
  let closed = 0
  let loseWorker = false
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 2,
    async createAvifAlphaWorker(options, band, fallback) {
      started++
      const worker = await nodeRuntime.createAvifAlphaWorker?.(options, band, {
        encodeBand(top, rows) {
          replayed++
          fallback.encodeBand(top, rows)
        },
        finish: () => fallback.finish(),
      })
      if (!worker) throw new Error('No worker')
      return {
        encodeBand: worker.encodeBand,
        async finish() {
          if (loseWorker) await worker.close()
          return worker.finish()
        },
        async close() {
          await worker.close()
          closed++
        },
      }
    },
  }
  const Image = createImageLibraryForPlatform([avifCodec], { ...nodePlatform, runtime })
  const encode = (threads: number) =>
    Image.fromRaw(pixels, { width, height, format: 'rgba8', threads })
      .avif({ lossless: 'rgb' })
      .toBuffer()

  await encode(2)
  expect(started).toBe(0)
  for (let i = 137 * width * 4 + 3; i < pixels.length; i += 4) pixels[i] = (i >> 7) & 255
  const expected = await encode(1)
  expect(started).toBe(0)
  const output = await encode(2)
  expect(output.equals(expected)).toBe(true)
  expect((await sharp(output).raw().toBuffer()).equals(pixels)).toBe(true)
  expect({ started, replayed, closed }).toEqual({ started: 1, replayed: 0, closed: 1 })
  loseWorker = true
  expect((await encode(2)).equals(expected)).toBe(true)
  expect({ started, replayed, closed }).toEqual({
    started: 2,
    replayed: Math.ceil(height / 64),
    closed: 2,
  })
})

it('keeps alpha local when small, lossy, or outside the replay budget', async () => {
  let started = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    async createAvifAlphaWorker() {
      started++
      return undefined
    },
  }
  const width = 2048
  for (const [height, options, bytes] of [
    [512, {}, 1 << 25],
    [1024, { alpha: 65 }, 1 << 25],
    [1024, {}, 8 * 1024 * 1024],
    [4352, { bitDepth: 10 }, 1 << 27],
  ] as const) {
    const encoder = await createAvifEncoder(new Uint8ArraySink(), {
      width,
      height,
      pixelFormat: 'rgba8',
      options,
      limits: { ...defaultImageLimits, maxDecodedBytes: bytes },
      threads: 2,
      runtime,
    })
    await encoder.write({
      x: 0,
      y: 0,
      width,
      height: 1,
      format: 'rgba8',
      stride: width * 4,
      data: new Uint8Array(width * 4),
    })
    await encoder.abort?.(undefined)
  }
  expect(started).toBe(0)
})

// Produce many rows without allocating a canvas. Distinct cells make
// swapped result order or mismatched alpha visible in the first block.
const grid = async () => {
  const size = 256
  const columns = 3
  const rows = 42
  const request = {
    width: size,
    height: size,
    pixelFormat: 'rgba8',
    options: { lossless: 'rgb' },
  } as const
  const cells = []
  for (let i = 0; i < columns; i++) {
    const encoder = await createAvifFrameEncoder(request, 'grid')
    const data = Buffer.alloc(size * size * 4, Buffer.from([201, i * 30, 98, 55 + i * 87]))
    await encoder.write({
      x: 0,
      y: 0,
      width: size,
      height: size,
      format: 'rgba8',
      stride: size * 4,
      data,
    })
    cells.push(await encoder.finishFrame())
  }
  const sink = new Uint8ArraySink()
  const mux = createAvifGridMux(
    sink,
    {
      ...request,
      width: size * columns,
      height: size * rows,
    },
    size,
    columns,
    rows,
    true,
  )
  for (let y = 0; y < rows; y++) for (const cell of cells) await mux.append(cell)
  await mux.finish()
  return sink.toUint8Array()
}

it('decodes ordered grid columns, recovers a failed cell and closes workers on early exit', async () => {
  let opened = 0
  let finished = 0
  let closed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 3,
    async createAvifDecodeWorker() {
      const order = ++opened
      const worker = await nodeRuntime.createAvifDecodeWorker?.()
      if (!worker) throw new Error('No worker')
      return {
        async decode(cells) {
          if (order === 2) throw new Error('Lost worker')
          const planes = await worker.decode(cells)
          if (planes) finished += planes.length
          return planes
        },
        async close() {
          await worker.close()
          closed++
        },
      }
    },
  }
  const Image = createImageLibraryForPlatform([avifCodec], { ...nodePlatform, runtime })
  const bytes = await grid()
  const firstBlocks = async (threads: number) => {
    const decoder = await createAvifDecoder(new MemorySource(bytes), defaultImageLimits, {
      threads,
    })
    const outputs = []
    for await (const block of decoder.decode({ runtime })) {
      outputs.push(block.data)
      if (block.y >= 256) return Buffer.concat(outputs)
    }
    throw new Error('Missing grid output')
  }
  const sequential = await firstBlocks(1)
  const image = await Image.open(bytes, { threads: 3 })
  const { data } = await image.crop({ x: 255, y: 256, width: 2, height: 1 }).toRaw()
  expect(Array.from(data)).toEqual([201, 0, 98, 55, 201, 30, 98, 142])
  expect(opened).toBe(0)
  expect((await firstBlocks(3)).equals(sequential)).toBe(true)
  expect({ opened, finished, closed }).toEqual({ opened: 2, finished: 4, closed: 2 })
})

it('reserves the shared worker budget for threaded destinations and cancels a raw grid read', async () => {
  const stop = new Error('First block reached')
  const abort = new Error('Interrupted decode')
  const controller = new AbortController()
  let opened = 0
  let closed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    availableParallelism: () => 2,
    async createAvifDecodeWorker() {
      opened++
      return {
        async decode() {
          setImmediate(() => controller.abort(abort))
          return new Promise<undefined>(() => {})
        },
        async close() {
          closed++
        },
      }
    },
  }
  const createEncoder = async () => ({
    async write() {
      throw stop
    },
    async finish() {},
  })
  const Image = createImageLibraryForPlatform(
    [
      { ...avifCodec, createEncoder },
      { ...pngCodec, createEncoder },
    ],
    { ...nodePlatform, runtime },
  )
  const image = await Image.open(await grid(), { threads: 4 })
  await expect(image.avif({ tileSize: 256 }).toBuffer()).rejects.toBe(stop)
  await expect(image.png().toBuffer()).rejects.toBe(stop)
  expect(opened).toBe(0)
  await expect(image.toRaw({ signal: controller.signal })).rejects.toBe(abort)
  expect({ opened, closed }).toEqual({ opened: 1, closed: 1 })
})
