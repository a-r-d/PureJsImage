import type { DecoderOptions, ImageCodec, ImageDecoder } from '../codec.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import type { PngAcceleration, PngInflater } from './png.ts'
import { isPng, signature } from './png-common.ts'

export interface PngDecoding {
  readonly accelerations: readonly PngAcceleration[]
  readonly native16?: boolean
  readonly recoverPalette: boolean
  readonly maxExtraInflatedBytes: number
}

export const defaultDecoding: PngDecoding = {
  accelerations: [],
  recoverPalette: false,
  maxExtraInflatedBytes: 0,
}

export const decodePng = async (
  source: ImageSource,
  limits: ImageLimits,
  options?: Readonly<DecoderOptions>,
  decoding?: PngDecoding,
  inflate?: PngInflater,
): Promise<ImageDecoder> => {
  const { createPngDecoder } = await import('./png-decode.ts')
  return createPngDecoder(source, limits, options, decoding, inflate)
}

// The scientific reader exposes the default PNG raster as a single dataset.
export const pngRasterInput: ImageCodec = {
  format: 'png',
  mimeTypes: ['image/png'],
  minimumBytes: signature.length,
  detect: isPng,
  async metadata(source, limits, options) {
    const { readPngMetadata } = await import('./png-metadata.ts')
    return readPngMetadata(source, limits, options?.frame)
  },
  createDecoder: (source, limits, options) =>
    decodePng(source, limits, options, { ...defaultDecoding, native16: true }),
}
