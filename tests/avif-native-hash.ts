import { createHash } from 'node:crypto'
import type { Av1DecodedFrame } from '../src/codecs/av1-intra.ts'

// FFmpeg rawvideo writes active high-bit-depth samples in little-endian order.
export const nativeHash = (frame: Av1DecodedFrame, alpha: boolean): string => {
  const hash = createHash('sha256')
  const row = Buffer.alloc(frame.width * 2)
  for (const [data, stride, width, height] of [
    [frame.y, frame.yStride, frame.width, frame.height],
    [frame.u, frame.chromaStride, frame.chromaWidth, frame.chromaHeight],
    [frame.v, frame.chromaStride, frame.chromaWidth, frame.chromaHeight],
  ] as const) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) row.writeUInt16LE(data[y * stride + x] ?? 0, 2 * x)
      hash.update(row.subarray(0, 2 * width))
    }
    if (alpha) break
  }
  return hash.digest('hex')
}
