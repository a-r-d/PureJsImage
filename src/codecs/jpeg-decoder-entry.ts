import type { DecoderOptions, ImageDecoder } from '../codec.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import type { JpegAcceleration } from './jpeg.ts'

export const decodeJpeg = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> = {},
  accelerations: readonly JpegAcceleration[] = [],
): Promise<ImageDecoder> => {
  const { createJpegDecoder } = await import('./jpeg-decode.ts')
  return createJpegDecoder(source, limits, options, accelerations)
}
