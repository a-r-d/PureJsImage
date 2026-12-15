import type { AbortOptions } from './abort.ts'
import { convertPixelBlocks, isConvertiblePixelFormat } from './convert.ts'
import {
  isByteColorFormat,
  normalizePixelBlocks,
  orderedPixelBlocks,
  type PixelBlock,
  type PixelFormat,
  pixelStorage,
} from './pixel.ts'

// A decoder can hand us an entire frame. Borrow slices of that frame until the
// converter has consumed them, retaining ownership of the original release hook.
async function* bands(
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  signal?: AbortSignal,
): AsyncGenerator<PixelBlock> {
  const rows = Math.max(1, Math.floor(65536 / (width * pixelStorage(format).channels)))
  for await (const block of orderedPixelBlocks(blocks, width, height, format, signal)) {
    const { release, ...source } = block
    try {
      for (let row = 0; row < block.height; row += rows) {
        const count = Math.min(rows, block.height - row)
        yield {
          ...source,
          y: block.y + row,
          height: count,
          data: block.data.subarray(row * block.stride, (row + count) * block.stride),
        }
      }
    } finally {
      release?.()
    }
  }
}

export function displayByteBlocks(
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  output: PixelFormat,
  depths: readonly number[] | undefined,
  options: AbortOptions = {},
): AsyncIterable<PixelBlock> {
  const storage = pixelStorage(format)
  // Native JPEG XL can store e.g. 10-bit color and 12-bit alpha in 16-bit slots.
  // Wider integer samples carry their display ranges on the blocks for normalization.
  if (
    storage.sampleType === 'unsigned-integer' &&
    depths?.some((bits) => bits !== storage.bytesPerSample * 8) &&
    isConvertiblePixelFormat(format) &&
    isByteColorFormat(output)
  ) {
    return convertPixelBlocks(
      bands(blocks, width, height, format, options.signal),
      format,
      { format: output },
      options,
      depths,
    )
  }
  if (format === output) return blocks
  return normalizePixelBlocks(bands(blocks, width, height, format, options.signal), format, options)
}
