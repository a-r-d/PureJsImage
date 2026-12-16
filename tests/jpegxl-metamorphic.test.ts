import { deepStrictEqual } from 'node:assert/strict'
import { expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { inspectJpegXlSource, JpegXlCodestreamSource } from '../src/codecs/jpegxl-container.ts'
import { resolveJpegXlLimits } from '../src/codecs/jpegxl-limits.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { jpegXlArtworkPixels } from './helpers/jpegxl-artwork.ts'

// A thin strip reaches the next group with only a few thousand samples.
// Exercise the final column and final row separately, at both storage depths.
it.each([
  [1025, 5, 8, 1],
  [5, 1025, 16, 5],
  [1025, 3, 16, 7],
  [3, 1025, 8, 3],
] as const)(
  'keeps the %ix%i RGBA%i codestream at effort %i across row layouts and containers',
  async (width, height, depth, effort) => {
    const { pixels, format, sampleBytes } = jpegXlArtworkPixels({
      width,
      height,
      depth,
      alpha: 'hidden',
    })
    const rowBytes = width * 4 * sampleBytes
    // The artwork generator expands 8-bit levels to repeated bytes. Give the
    // high and low bytes distinct values so a byte swap cannot pass unnoticed.
    if (depth === 16) {
      const view = new DataView(pixels.buffer)
      for (let i = 0; i < width * height; i++) view.setUint16(i * 8, (i * 4093 + 1) & 65535)
    }
    const encode = async (container: boolean, stride: number, rows: number) => {
      const sink = new Uint8ArraySink()
      const encoder = await jpegxlCodec.createEncoder?.(sink, {
        width,
        height,
        pixelFormat: format,
        colorSemantics: {
          family: 'rgb',
          primaries: 'srgb',
          transfer: { kind: 'srgb' },
          matrix: 'identity',
          range: 'full',
          alpha: 'straight',
          provenance: 'assumed-default',
          renderingIntent: 'relative',
        },
        options: { mode: 'lossless', effort, container },
        limits: defaultImageLimits,
      })
      if (!encoder) throw new Error('Missing JPEG XL encoder')
      // Reuse a nonzero-offset view. Omit padding after the final row in each write.
      const scratch = new Uint8Array(3 + rows * stride).subarray(3)
      for (let y = 0; y < height; y += rows) {
        const count = Math.min(rows, height - y)
        scratch.fill(y ^ 0xa5)
        for (let row = 0; row < count; row++) {
          const start = (y + row) * rowBytes
          scratch.set(pixels.subarray(start, start + rowBytes), row * stride)
        }
        const data = scratch.subarray(0, (count - 1) * stride + rowBytes)
        await encoder.write({ x: 0, y, width, height: count, stride, format, data })
        scratch.fill(0)
      }
      await encoder.finish()
      return sink.toUint8Array()
    }
    const bare = await encode(false, rowBytes, height)
    const wrapped = new MemorySource(await encode(true, rowBytes + 7, 2))
    const structure = await inspectJpegXlSource(wrapped, resolveJpegXlLimits())
    expect(wrapped.size).toBeGreaterThan(bare.length)
    const stream = new JpegXlCodestreamSource(wrapped, structure)
    deepStrictEqual(await stream.read(0, stream.size), bare)

    // The same incorrect output in both encodes must still fail, including RGB under alpha zero.
    const decoder = await jpegxlCodec.createDecoder?.(wrapped, defaultImageLimits)
    if (!decoder) throw new Error('Missing JPEG XL decoder')
    let rows = 0
    for await (const block of decoder.decode()) {
      try {
        expect(block.y).toBe(rows)
        expect(block.format).toBe(format)
        for (let y = 0; y < block.height; y++) {
          deepStrictEqual(
            block.data.subarray(y * block.stride, y * block.stride + rowBytes),
            pixels.subarray(rows * rowBytes, (rows + 1) * rowBytes),
          )
          rows++
        }
      } finally {
        block.release?.()
      }
    }
    expect(rows).toBe(height)
  },
)
