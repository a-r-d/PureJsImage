import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, open, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultHighWaterMark } from 'node:stream'
import { createDeflate, inflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import { expect, it } from 'vitest'
import { wasmJpegAccelerator } from '../src/accelerator-entries/wasm-jpeg-node.ts'
import { wasmPngAccelerator } from '../src/accelerator-entries/wasm-png-node.ts'
import { wasmWebpAccelerator } from '../src/accelerator-entries/wasm-webp-node.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { createNodeRuntime, NodeTemporaryStore } from '../src/node-runtime.ts'
import { createOrientationTransform } from '../src/orient.ts'
import type { PixelBlock } from '../src/pixel.ts'
import type { DeflateEncoder } from '../src/runtime.ts'

const codecs = [jpegCodec, pngCodec, webpCodec]
const reference = createNodeImageLibrary(codecs)
const accelerated = createNodeImageLibrary({
  codecs,
  accelerators: [wasmJpegAccelerator, wasmPngAccelerator, wasmWebpAccelerator],
})

const generatedImage = async () => {
  const image = new PNG({ width: 173, height: 139 })
  for (let i = 0; i < image.data.length; i += 1) image.data[i] = (i * 37 + (i >>> 7)) & 255
  return reference.open(PNG.sync.write(image))
}

it('preserves the complete oriented JPEG on partial tiles', async () => {
  const original = await (await generatedImage()).jpeg({ quality: 87 }).toBuffer()
  // APP1 carries an inline, big-endian SHORT with EXIF orientation 6.
  const exif = Buffer.from(
    'ffe100224578696600004d4d002a00000008000101120003000000010006000000000000',
    'hex',
  )
  const input = Buffer.concat([original.subarray(0, 2), exif, original.subarray(2)])
  for (const library of [reference, accelerated]) {
    const image = await library.open(input)
    expect((await image.metadata()).orientation).toBe(6)
    const output = await image.autoOrient().jpeg({ quality: 80 }).toBuffer()
    expect(createHash('sha256').update(output).digest('hex')).toBe(
      '5774cf57e70080b15d261447b1f6d5166816a9d4c6ce0cbae89da0cfb870a4f3',
    )
  }
})

it('preserves the complete level-six PNG from lossless WebP with alpha', async () => {
  const input = await (await generatedImage()).webp({ lossless: true }).toBuffer()
  for (const library of [reference, accelerated]) {
    const output = await (await library.open(input)).png({ compressionLevel: 6 }).toBuffer()
    expect(createHash('sha256').update(output).digest('hex')).toBe(
      '14c8f2196d60b06a0350265155159e583f36aeb6e742b59b893c81c962f8add0',
    )
  }
})

it('keeps the final IDAT boundary for a short, high-entropy RGBA image', async () => {
  const pixels = new PNG({ width: 64, height: 65 })
  let state = 8
  for (let i = 0; i < pixels.data.length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    pixels.data[i] = state >>> 24
  }
  const image = await reference.open(PNG.sync.write(pixels))
  const webp = await image.webp({ lossless: true }).toBuffer()
  for (const library of [reference, accelerated]) {
    const png = await (await library.open(webp)).png({ compressionLevel: 6 }).toBuffer()
    expect(createHash('sha256').update(png).digest('hex')).toBe(
      '01c21958af8230038e8ed14ed9d5f29f02773dd6c006c2d3efb7b5fdfcb96b17',
    )
  }
})

it('preserves pixels across partial orientation strips and released decoder buffers', async () => {
  const width = 69
  const height = 273
  const bytes = 6
  const stride = width * bytes + 5
  const pixelByte = (x: number, y: number, byte: number): number => (x * 17 + y * 13 + byte) & 255
  const rows = async function* (): AsyncGenerator<PixelBlock> {
    const data = new Uint8Array(stride * 77)
    for (let y = 0; y < height; y += 77) {
      const count = Math.min(77, height - y)
      for (let row = 0; row < count; row += 1) {
        for (let x = 0; x < width; x += 1) {
          for (let b = 0; b < bytes; b += 1) {
            data[row * stride + x * bytes + b] = pixelByte(x, y + row, b)
          }
        }
      }
      yield {
        x: 0,
        y,
        width,
        height: count,
        stride,
        data,
        format: 'rgb16',
        release: () => data.fill(255),
      }
    }
  }
  for (const temporaryFiles of [false, true]) {
    const runtime = createNodeRuntime({ temporaryFiles })
    for (const orientation of [2, 3, 4, 5, 6, 7, 8] as const) {
      const transform = createOrientationTransform(width, height, 'rgb16', orientation, runtime)
      const held: PixelBlock[] = []
      for await (const block of transform.apply(rows())) held.push(block)
      const expected = new Uint8Array(width * height * bytes)
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const ox =
            orientation === 2 || orientation === 3
              ? width - 1 - x
              : orientation === 4
                ? x
                : orientation === 6 || orientation === 7
                  ? height - 1 - y
                  : y
          const oy =
            orientation === 2
              ? y
              : orientation <= 4
                ? height - 1 - y
                : orientation === 7 || orientation === 8
                  ? width - 1 - x
                  : x
          for (let b = 0; b < bytes; b += 1)
            expected[(oy * transform.width + ox) * bytes + b] = pixelByte(x, y, b)
        }
      }
      expect(Buffer.concat(held.map((block) => block.data)).equals(expected)).toBe(true)
      for (const block of held) block.release?.()
    }
  }
})

it('recovers previously written orientation strips when the next file write fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orient-strips-'))
  const width = 31
  const height = 273
  const stride = width * 3
  const data = Uint8Array.from({ length: stride * height }, (_, i) => (i * 61 + (i >>> 7)) & 255)
  const blocks = async function* (): AsyncGenerator<PixelBlock> {
    yield { x: 0, y: 0, width, height, format: 'rgb8', stride, data }
  }
  const memoryRuntime = createNodeRuntime()
  let failures = 0
  try {
    for (const orientation of [3, 6] as const) {
      const runtime = {
        ...memoryRuntime,
        async createTemporaryStore() {
          const directory = await mkdtemp(join(root, 'store-'))
          const file = await open(join(directory, 'pixels'), 'w+')
          let writes = 0
          return new NodeTemporaryStore(
            directory,
            {
              close: () => file.close(),
              read: (buf, off, len, pos) => file.read(buf, off, len, pos),
              truncate: (length) => file.truncate(length),
              write: async (buf, off, len, pos) => {
                if (++writes === 2) {
                  failures += 1
                  throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
                }
                return file.write(buf, off, len, pos)
              },
            },
            data.length,
          )
        },
      }
      const collect = async (backend: typeof memoryRuntime) => {
        const transform = createOrientationTransform(width, height, 'rgb8', orientation, backend)
        const parts: Uint8Array[] = []
        for await (const block of transform.apply(blocks())) parts.push(block.data)
        return Buffer.concat(parts)
      }
      expect((await collect(runtime)).equals(await collect(memoryRuntime))).toBe(true)
      expect(await readdir(root)).toEqual([])
    }
    expect(failures).toBe(2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('preserves native deflate chunk boundaries when owned input writes overlap', async () => {
  let seed = 1
  const blocks = [1601, 1601, 115216, 115216, 115216, 115216, 8080, 131073, 200, 0, 16384, 3].map(
    (length) =>
      Uint8Array.from({ length }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed >>> 24
      }),
  )
  const expected: Uint8Array[] = []
  const native = createDeflate({ level: 6 })
  native.on('data', (chunk: Uint8Array) => expected.push(chunk))
  const done = new Promise<void>((resolve, reject) => {
    native.once('end', resolve)
    native.once('error', reject)
  })
  for (const block of blocks) {
    if (!native.write(block)) await once(native, 'drain')
  }
  native.end()
  await done

  const chunks: Uint8Array[] = []
  const encoder: DeflateEncoder = createNodeRuntime().createDeflateEncoder(
    { level: 6, strategy: 'default' },
    async (chunk) => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      chunks.push(chunk.slice())
    },
    230432,
  )
  const owned = encoder.ownedInput
  if (!owned) throw new Error('Expected Node to accept transferred PNG blocks')
  let reused = 0
  for (const block of blocks) {
    const scratch = owned.inputBuffer?.(block.length)
    if (scratch) {
      reused += 1
      scratch.set(block)
    }
    await owned.write(scratch ?? block.slice())
  }
  await owned.finish()
  await expect(owned.write(Uint8Array.of(1))).rejects.toThrow('already finished')
  expect(reused).toBeGreaterThan(0)
  expect(chunks.map((chunk) => chunk.length)).toEqual(expected.map((chunk) => chunk.length))
  expect(Buffer.concat(chunks).equals(Buffer.concat(expected))).toBe(true)
})

it('recycles filter blocks after a real drain and preserves their bytes', async () => {
  const limit = 512 * 1024 + 32
  // Two short writes together reach the high-water mark.
  const short = Math.ceil(getDefaultHighWaterMark(false) / 2)
  for (const length of [short, 154144, 256 * 1024, (3992 * 4 + 1) * 32, limit, limit + 1]) {
    const chunks: Uint8Array[] = []
    const encoder = createNodeRuntime().createDeflateEncoder(
      { level: 6, strategy: 'default' },
      async (chunk) => {
        chunks.push(chunk)
      },
      Math.max(length, 128 * 1024),
    )
    const owned = encoder.ownedInput
    if (!owned) throw new Error('Expected an owned-input writer')
    const expected = new Uint8Array(4 * length)
    let recycled = false
    for (let i = 0; i < 4; i += 1) {
      const scratch = owned.inputBuffer?.(length)
      if (scratch) recycled = true
      const block = scratch ?? new Uint8Array(length)
      block.fill(i)
      expected.set(block, i * length)
      await owned.write(block)
    }
    await owned.finish()
    expect(recycled).toBe(length <= limit)
    expect(inflateSync(Buffer.concat(chunks)).equals(expected)).toBe(true)
  }
})

it('propagates a sink failure while overlapping deflate writes are outstanding', async () => {
  const failure = new Error('cannot write compressed data')
  const encoder: DeflateEncoder = createNodeRuntime().createDeflateEncoder(
    { level: 6, strategy: 'default' },
    async () => {
      throw failure
    },
    230432,
  )
  const owned = encoder.ownedInput
  if (!owned) throw new Error('Expected Node to accept transferred PNG blocks')
  const run = async () => {
    for (let i = 0; i < 4; i += 1) await owned.write(new Uint8Array(115216))
    await owned.finish()
  }
  try {
    await expect(run()).rejects.toBe(failure)
  } finally {
    await owned.abort(failure)
  }
})

it('lets regular deflate callers reuse a backpressured input after write returns', async () => {
  const chunks: Uint8Array[] = []
  const encoder = createNodeRuntime().createDeflateEncoder(
    { level: 0, strategy: 'default' },
    async (chunk) => {
      chunks.push(chunk.slice())
    },
    230432,
  )
  const buffer = new Uint8Array(115216)
  const expected: Uint8Array[] = []
  for (let i = 0; i < 4; i += 1) {
    buffer.fill(i)
    expected.push(buffer.slice())
    await encoder.write(buffer)
  }
  buffer.fill(255)
  await encoder.finish()
  expect(inflateSync(Buffer.concat(chunks)).equals(Buffer.concat(expected))).toBe(true)
})
