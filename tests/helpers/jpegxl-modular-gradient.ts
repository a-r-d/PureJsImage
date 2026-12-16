import { jpegXlNativeUnsignedPlanes, openJpegXlSequence } from '../../src/jpegxl.ts'

// A 3 × 2 binary32 image from the native writer with its single predictor set
// to clamped gradient (5). The signed residuals are [INT_MAX, 1, INT_MIN] and
// [1, -1, -1]. Both rows cross the signed boundary in opposite directions.
const gradient = new Uint8Array([
  0, 0, 0, 12, 74, 88, 76, 32, 13, 10, 135, 10, 0, 0, 0, 20, 102, 116, 121, 112, 106, 120, 108, 32,
  0, 0, 0, 0, 106, 120, 108, 32, 0, 0, 0, 9, 106, 120, 108, 108, 10, 0, 0, 0, 46, 106, 120, 108, 99,
  255, 10, 8, 0, 4, 144, 3, 138, 27, 1, 8, 6, 1, 0, 88, 0, 137, 68, 128, 82, 161, 66, 4, 136, 23,
  25, 64, 192, 197, 253, 255, 255, 255, 253, 255, 255, 255, 15,
])

export const decodeGradientExtremes = async () => {
  const sequence = await openJpegXlSequence(gradient)
  try {
    for await (const layer of sequence.layers())
      return Array.from(jpegXlNativeUnsignedPlanes(layer)[0] ?? [])
    throw new Error('Missing JPEG XL gradient layer')
  } finally {
    await sequence.close()
  }
}
