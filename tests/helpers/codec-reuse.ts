import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import { MemorySource } from '../../src/source.ts'

export { openGifAnimation } from '../../src/codec-entries/gif.ts'

// ImageSource promises each view only until the next read. Bypass library read-ahead
// so every codec read invalidates the previous one.
export async function decode(format: 'jpeg' | 'png', bytes: Uint8Array, scratch?: Uint8Array) {
  const codec = format === 'jpeg' ? jpegCodec : pngCodec
  const source = scratch
    ? {
        size: bytes.length,
        async read(offset: number, length: number) {
          scratch.fill(0)
          scratch.set(bytes.subarray(offset, offset + length))
          return scratch.subarray(0, length)
        },
      }
    : new MemorySource(bytes)
  const decoder = await codec.createDecoder?.(source, defaultImageLimits)
  if (!decoder) throw new Error('Missing decoder')
  const pixels: number[] = []
  for await (const block of decoder.decode()) {
    pixels.push(...block.data.subarray(0, block.height * block.stride))
    block.release?.()
  }
  return pixels
}
