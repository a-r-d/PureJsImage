import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { wasmPngAccelerator } from '../src/accelerator-entries/wasm-png-node.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createPngEncoder } from '../src/codecs/png-encode.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'

const runtime = { ...nodeRuntime, availableParallelism: () => 2 }
const platform = { ...nodePlatform, runtime }
const images = createImageLibraryForPlatform([pngCodec], platform)
const layout = { width: 257, height: 107, format: 'rgba8' } as const
const { width, height, format } = layout

const gradient = (w: number = width, h: number = height): Buffer => {
  const data = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      data[i] = x
      data[i + 1] = y
      data[i + 2] = (x + y) >>> 1
      data[i + 3] = 255
    }
  }
  return data
}

describe('opaque PNG output', () => {
  it('keeps the original RGBA stream on a single CPU', async () => {
    const single = createImageLibraryForPlatform([pngCodec], {
      ...nodePlatform,
      runtime: { ...nodeRuntime, availableParallelism: () => 1 },
    })
    const image = single.fromRaw(gradient(), layout)
    const output = await image.png().toBuffer()
    expect(output[25]).toBe(6)
    expect(output.equals(await image.png({ palette: false }).toBuffer())).toBe(true)
  })

  it('chooses a smaller RGB stream without changing a pixel, including with WASM and a sink', async () => {
    const pixels = gradient()
    const image = images.fromRaw(pixels, layout)
    const rgba = await image.png({ palette: false }).toBuffer()
    const rgb = await image.png().toBuffer()
    expect(rgba[25]).toBe(6)
    expect(rgb[25]).toBe(2)
    expect(rgb.length).toBeLessThan(rgba.length)
    expect(PNG.sync.read(rgb).data.equals(pixels)).toBe(true)
    const sink = new Uint8ArraySink()
    await image.png().toSink(sink)
    expect(rgb.equals(sink.toUint8Array())).toBe(true)
    const accelerated = createImageLibraryForPlatform(
      {
        codecs: [pngCodec],
        accelerators: [wasmPngAccelerator],
      },
      platform,
    )
    expect((await accelerated.fromRaw(pixels, layout).png().toBuffer()).equals(rgb)).toBe(true)
  })

  it.each([
    { colors: 16, colorType: 3 },
    { colors: 256, colorType: 2 },
  ])(
    'waits for both palette and RGB sizes on a $colors-color gradient',
    async ({ colors, colorType }) => {
      const pixels = Buffer.alloc(width * height * 4)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          pixels.fill((x + y) % colors, i, i + 3)
          pixels[i + 3] = 255
        }
      }
      const sink = new Uint8ArraySink()
      const encoder = await createPngEncoder(sink, {
        width,
        height,
        pixelFormat: format,
        options: {},
        runtime,
      })
      await encoder.write({ x: 0, y: 0, width, height, format, stride: width * 4, data: pixels })
      expect(sink.toUint8Array()).toHaveLength(0)
      await encoder.finish()
      const output = Buffer.from(sink.toUint8Array())
      const rgba = await images.fromRaw(pixels, layout).png({ palette: false }).toBuffer()
      expect(output[25]).toBe(colorType)
      expect(output.length).toBeLessThan(rgba.length)
      expect(PNG.sync.read(output).data.equals(pixels)).toBe(true)
    },
  )

  it.each([
    [0, 0, 0],
    [0, 31, 128],
    [1, 32, 1],
    [width - 1, 63, 254],
    [width - 1, height - 1, 0],
    [width - 1, height - 1, 254],
  ] as const)('preserves hidden RGB and alpha at (%i, %i) with alpha %i', async (x, y, alpha) => {
    const pixels = gradient()
    pixels.set([133, 217, 41, alpha], (y * width + x) * 4)
    const image = images.fromRaw(pixels, layout)
    const output = await image.png().toBuffer()
    expect(output[25]).toBe(6)
    expect(output.equals(await image.png({ palette: false }).toBuffer())).toBe(true)
    expect(PNG.sync.read(output).data.equals(pixels)).toBe(true)
  })

  it('retains late transparency after a smooth gradient turns into texture', async () => {
    const pixels = gradient()
    for (let y = 40; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        pixels[i] = x * 31 + y
        pixels[i + 1] = x * y * 7
      }
    }
    pixels.set([13, 127, 11, 0], (width * 82 - 1) * 4)
    const image = images.fromRaw(pixels, layout)
    const output = await image.png().toBuffer()
    expect(output.equals(await image.png({ palette: false }).toBuffer())).toBe(true)
    expect(PNG.sync.read(output).data.equals(pixels)).toBe(true)
  })

  it('preserves metadata and is independent of row boundaries, padding and buffer reuse', async () => {
    const pixels = gradient()
    const exif = Uint8Array.of(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0)
    const encode = async (rows: number) => {
      const sink = new Uint8ArraySink()
      const encoder = await createPngEncoder(sink, {
        width,
        height,
        pixelFormat: format,
        options: {},
        runtime,
        metadata: { exif },
      })
      const stride = width * 4 + 7
      const data = new Uint8Array(stride * rows)
      for (let y = 0; y < height; y += rows) {
        const count = Math.min(rows, height - y)
        for (let r = 0; r < count; r++) {
          const offset = (y + r) * width * 4
          data.set(pixels.subarray(offset, offset + width * 4), r * stride)
        }
        await encoder.write({ format, x: 0, y, width, height: count, stride, data })
        data.fill(0x71)
      }
      await encoder.finish()
      return Buffer.from(sink.toUint8Array())
    }
    const output = await encode(height)
    expect(output[25]).toBe(2)
    expect(output.toString('ascii', 37, 41)).toBe('eXIf')
    expect(output.subarray(41, 41 + exif.length).equals(exif)).toBe(true)
    expect((await encode(1)).equals(output)).toBe(true)
    expect((await encode(17)).equals(output)).toBe(true)
    expect(PNG.sync.read(output).data.equals(pixels)).toBe(true)
  })

  it('preserves all pixels when parallel deflate is enabled and the last pixel changes alpha', async () => {
    const w = 513,
      h = 197
    const pixels = gradient(w, h)
    for (const alpha of [255, 254]) {
      pixels[pixels.length - 1] = alpha
      const source = await images
        .fromRaw(pixels, { width: w, height: h, format })
        .png({ palette: false })
        .toBuffer()
      const image = await images.open(source, { threads: 2 })
      const output = await image.png().toBuffer()
      expect(output[25]).toBe(alpha === 255 ? 2 : 6)
      expect(PNG.sync.read(output).data.equals(pixels)).toBe(true)
    }
  })

  it('streams large metadata once without staging an alternative output', async () => {
    const pixels = gradient()
    const exif = new Uint8Array(65536)
    exif.set([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8])
    const sink = new Uint8ArraySink()
    const encoder = await createPngEncoder(sink, {
      width,
      height,
      pixelFormat: format,
      options: {},
      runtime,
      metadata: { exif },
    })
    await encoder.write({ width, height: 32, x: 0, y: 0, format, data: pixels, stride: width * 4 })
    expect(sink.toUint8Array().length).toBeGreaterThan(exif.length)
    await encoder.write({
      width,
      height: height - 32,
      x: 0,
      y: 32,
      format,
      data: pixels.subarray(32 * width * 4),
      stride: width * 4,
    })
    await encoder.finish()
    const output = Buffer.from(sink.toUint8Array())
    expect(output[25]).toBe(6)
    expect(output.subarray(41, 41 + exif.length).equals(exif)).toBe(true)
    expect(output.toString('ascii', 45 + exif.length + 4, 45 + exif.length + 8)).toBe('IDAT')
    expect(PNG.sync.read(output).data.equals(pixels)).toBe(true)
  })

  it.each([false, true])(
    'releases noisy output before the last block with a smooth center strip: %s',
    async (smoothCenter) => {
      const w = 513,
        h = 193,
        stride = w * 4
      const pixels = gradient(w, h)
      let state = 0x12345
      for (let i = 50 * stride; i < pixels.length; i += 4) {
        if (smoothCenter && Math.abs((i % stride) - (w >>> 1) * 4) <= 256) continue
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        pixels[i] = state >>> 24
        pixels[i + 1] = state >>> 16
        pixels[i + 2] = state >>> 8
      }
      const sink = new Uint8ArraySink()
      const encoder = await createPngEncoder(sink, {
        width: w,
        height: h,
        pixelFormat: format,
        options: {},
        runtime,
      })
      for (let y = 0; y < h; y += 32) {
        if (y === 192) expect(sink.toUint8Array().length).toBeGreaterThan(0)
        await encoder.write({
          x: 0,
          y,
          width: w,
          height: Math.min(32, h - y),
          format,
          stride,
          data: pixels.subarray(y * stride, (y + 32) * stride),
        })
      }
      await encoder.finish()
      const output = Buffer.from(sink.toUint8Array())
      expect(output[25]).toBe(6)
      expect(PNG.sync.read(output).data.equals(pixels)).toBe(true)
    },
  )

  it.each(['open', 'write', 'finish'])(
    'keeps the original output if optional compression fails during %s',
    async (failure) => {
      const pixels = gradient()
      let streams = 0
      const failingRuntime: ImageRuntime = {
        ...runtime,
        createDeflateEncoder(...args) {
          if (++streams !== 2) return nodeRuntime.createDeflateEncoder(...args)
          const error = new Error('optional deflater failed')
          if (failure === 'open') throw error
          return {
            async write() {
              if (failure === 'write') throw error
            },
            async finish() {
              throw error
            },
            async abort() {
              throw error
            },
          }
        },
      }
      const sink = new Uint8ArraySink()
      const encoder = await createPngEncoder(sink, {
        width,
        height,
        pixelFormat: format,
        options: {},
        runtime: failingRuntime,
      })
      await encoder.write({ width, height, x: 0, y: 0, data: pixels, format, stride: width * 4 })
      await encoder.finish()
      expect(streams).toBe(2)
      const original = await images.fromRaw(pixels, layout).png({ palette: false }).toBuffer()
      expect(original.equals(sink.toUint8Array())).toBe(true)
    },
  )

  it('reports sink failures while releasing the selected image', async () => {
    await expect(
      images
        .fromRaw(gradient(), layout)
        .png()
        .toSink({
          async write() {
            throw new Error('failed destination')
          },
          async close() {},
          async abort() {},
        }),
    ).rejects.toThrow('failed destination')
  })
})
