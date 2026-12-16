import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

const images = createImageLibrary([jpegCodec])

it.each(['420', '422'] as const)(
  'matches single-column JPEG crops to paired chroma interpolation at every scale (%s)',
  async (chromaSubsampling) => {
    // End on an MCU boundary so the final odd pixel must repeat the last
    // chroma column. A one-column crop uses the edge path for either parity.
    const width = 32
    const height = 19
    const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 73 + (i >> 2))
    const source = images.fromRaw(pixels, { width, height, format: 'rgb8' })
    for (const progressive of [false, true]) {
      const input = await source
        .jpeg({ chromaSubsampling, progressive, quality: 91, restartInterval: 2 })
        .toBuffer()
      const decoder = await jpegCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
      if (!decoder) throw new Error('JPEG decoder is unavailable')
      for (const scaleDenominator of [1, 2, 4, 8] as const) {
        const w = width / scaleDenominator
        const h = Math.ceil(height / scaleDenominator)
        const decode = async (step: number) => {
          const output = new Uint8Array(w * h * 3)
          for (let x = 0; x < w; x += step) {
            for await (const block of decoder.decode({
              x,
              width: step,
              height: h,
              scaleDenominator,
            })) {
              for (let y = 0; y < block.height; y++) {
                const row = y * block.stride
                output.set(block.data.subarray(row, row + step * 3), ((block.y + y) * w + x) * 3)
              }
              block.release?.()
            }
          }
          return output
        }
        expect(await decode(1)).toEqual(await decode(w))
      }
    }
  },
)
