import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { expect, it } from 'vitest'

import { createWasmPngAcceleratorWithLoaders } from '../src/accelerators/wasm/png.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { defaultImageLimits } from '../src/limits.ts'
import type { PixelBlock } from '../src/pixel.ts'
import { MemorySource } from '../src/source.ts'

it.each([
  { width: 2048, rows: 32, variant: 'scalar' },
  { width: 2049, rows: 7, variant: 'simd' },
  { width: 4000, rows: 4, variant: 'scalar' },
  { width: 10_000, rows: 1, variant: 'simd' },
  { width: 17_000, rows: 1, variant: 'scalar' },
])(
  'bounds and reuses $variant PNG blocks at width $width before resuming in TS',
  async ({ width, rows, variant }) => {
    const height = rows * 3 + 1
    const image = new PNG({ width, height })
    for (let y = 0; y < height; y++) image.data.fill(y, y * width * 4, (y + 1) * width * 4)
    const input = PNG.sync.write(image, { filterType: 2 })
    const blocks: PixelBlock[] = []
    let failed = false
    const load = async () => {
      const artifact = variant === 'simd' ? 'png-codec-simd.wasm' : 'png-codec.wasm'
      const bytes = await readFile(
        new URL(`../src/accelerator-entries/${artifact}`, import.meta.url),
      )
      const { instance } = await WebAssembly.instantiate(bytes)
      const unfilter = instance.exports.png_unfilter_rows
      if (typeof unfilter !== 'function') throw new Error('Missing PNG unfilter kernel')
      return {
        exports: {
          ...instance.exports,
          png_unfilter_rows(...args: number[]) {
            if (blocks.length === 3) {
              failed = true
              throw new Error('Lost PNG kernel before the last row')
            }
            const status: unknown = unfilter(...args)
            return status
          },
        },
      }
    }
    const codec = createWasmPngAcceleratorWithLoaders(
      variant === 'simd' ? { simdDecoder: load } : { decoder: load },
      { minimumPixels: 1 },
    ).accelerate(pngCodec)
    const decoder = await codec.createDecoder?.(new MemorySource(input), defaultImageLimits)
    if (!decoder) throw new Error('Missing PNG decoder')
    for await (const block of decoder.decode()) {
      expect(block.y).toBe(blocks.length * rows)
      expect(block.data.byteLength).toBe(block.height * width * 4)
      const start = block.y * block.stride
      expect(image.data.subarray(start, start + block.data.length).equals(block.data)).toBe(true)
      blocks.push(block)
      // Releasing the same block again must not invalidate its successor.
      if (blocks.length <= 2) blocks[0]?.release?.()
    }
    expect(failed).toBe(true)
    expect(blocks.map((block) => block.height)).toEqual([rows, rows, rows, 1])
    expect(blocks[0]?.data).toBe(blocks[1]?.data)
    expect(blocks[1]?.data).not.toBe(blocks[2]?.data)
    expect(blocks[1]?.data[0]).toBe(rows)
  },
)
