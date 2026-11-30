import { PNG } from 'pngjs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { createWasmWebpAccelerator } from '../src/accelerator-entries/wasm-webp-node.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { Uint8ArraySink } from '../src/sink.ts'

const reference = createNodeImageLibrary([pngCodec, webpCodec])
const accelerated = createNodeImageLibrary([
  pngCodec,
  createWasmWebpAccelerator({ minimumPixels: 1, minimumEncodePixels: 1 }).accelerate(webpCodec),
])

it('resets the frame model between tiny, sparse and dense interleaved encodes', async () => {
  const cases = [
    { width: 1, height: 17, quality: 100 },
    { width: 159, height: 73, quality: 1 },
    { width: 341, height: 255, quality: 90 },
  ]
  await Promise.all(
    cases.map(async ({ width, height, quality }) => {
      const png = new PNG({ width, height })
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          const texture = width > 160 || x < width / 4 ? (x * y + 19 * x + 23 * y) & 255 : 40
          png.data[i] = texture
          png.data[i + 1] = (5 * texture) & 255
          png.data[i + 2] = (3 * texture) & 255
          png.data[i + 3] = x < width / 3 ? 127 : 255
        }
      }
      const input = PNG.sync.write(png)
      const encoded = await (await reference.open(input)).webp({ quality }).toBuffer()
      const wasm = await (await accelerated.open(input)).webp({ quality }).toBuffer()
      expect(Buffer.compare(encoded, wasm)).toBe(0)
      const oracle = await sharp(encoded).ensureAlpha().raw().toBuffer()
      for (const lib of [reference, accelerated]) {
        const decoded = PNG.sync.read(await (await lib.open(encoded)).png().toBuffer())
        expect(Buffer.compare(oracle, decoded.data)).toBe(0)
      }
    }),
  )
})

it('keeps hidden colors out of lossy chroma at transparent run edges', async () => {
  const width = 73
  const height = 37
  const encode = async (hidden: number) => {
    const input = new PNG({ width, height })
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x)
        const visible = y > 3 && y < 32 && ((x > 8 && x < 22) || (x > 38 && x < 65))
        input.data[i] = visible ? 196 : (hidden + x * y) & 255
        input.data[i + 1] = visible ? 55 : (hidden + y) & 255
        input.data[i + 2] = visible ? 36 : hidden
        input.data[i + 3] = visible ? (x < 22 ? 1 : 231) : 0
      }
    }
    const png = PNG.sync.write(input)
    const encoded = await (await reference.open(png)).webp({ quality: 75 }).toBuffer()
    expect(
      Buffer.compare(await (await accelerated.open(png)).webp({ quality: 75 }).toBuffer(), encoded),
    ).toBe(0)
    const decoded = await sharp(encoded).ensureAlpha().raw().toBuffer()
    expect(
      Buffer.compare(
        decoded,
        PNG.sync.read(await (await reference.open(encoded)).png().toBuffer()).data,
      ),
    ).toBe(0)
    const alpha = (_: number, i: number) => i % 4 === 3
    expect(decoded.filter(alpha)).toEqual(input.data.filter(alpha))

    const sink = new Uint8ArraySink()
    const encoder = await webpCodec.createEncoder?.(sink, {
      width,
      height,
      pixelFormat: 'rgba8',
      options: { quality: 75 },
      metadata: {},
    })
    if (!encoder) throw new Error('Missing WebP encoder')
    const stride = 4 * width + 3
    const padded = new Uint8Array(height * stride).fill(255)
    for (let y = 0; y < height; y++)
      padded.set(input.data.subarray(4 * width * y, 4 * width * (y + 1)), stride * y)
    const original = padded.slice()
    for (let y = 0; y < height; y += 17) {
      const rows = Math.min(17, height - y)
      await encoder.write({
        data: padded.subarray(y * stride),
        x: 0,
        y,
        width,
        height: rows,
        stride,
        format: 'rgba8',
      })
    }
    await encoder.finish()
    expect(Buffer.compare(sink.toUint8Array(), encoded)).toBe(0)
    expect(padded).toEqual(original)
    return encoded
  }
  expect(Buffer.compare(await encode(0), await encode(217))).toBe(0)
})
