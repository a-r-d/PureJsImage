import { animationOptions } from '../animation-options.ts'
import type { ImageCodec } from '../codec.ts'
import { unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import type { AvifGainMapDecoderComponents } from './avif-decode.ts'
import type { AvifBitstreamInspection } from './avif-metadata.ts'
import { detectIsobmffBrands } from './isobmff-brands.ts'

export type { AvifGainMapDecoderComponents } from './avif-decode.ts'
export type {
  AvifAlphaAssociation,
  AvifBitstreamInspection,
  AvifCodedImageInspection,
  AvifGainMapGridInspection,
  AvifGainMapInspection,
  AvifGainMapMetadata,
  AvifGridDescription,
  NclxColor,
} from './avif-metadata.ts'
export { validateAvifFrameDimensions, validateAvifWorkingBytes } from './avif-validation.ts'
export const inspectAvifBitstreams = async (
  source: ImageSource,
): Promise<AvifBitstreamInspection> => {
  const implementation = await import('./avif-metadata.ts')
  return implementation.inspectAvifBitstreams(source)
}
export const createAvifGainMapDecoderComponents = async (
  source: ImageSource,
  limits: ImageLimits,
): Promise<AvifGainMapDecoderComponents> => {
  const implementation = await import('./avif-gain-map-decode.ts')
  return implementation.createAvifGainMapDecoderComponents(source, limits)
}

export const detectAvif = (header: Uint8Array): boolean =>
  detectIsobmffBrands(header).some((brand) => brand === 'avif' || brand === 'avis')

const gridRequested = (options: unknown) =>
  typeof options === 'object' &&
  options !== null &&
  'tileSize' in options &&
  options.tileSize !== undefined

export const avifCodec: ImageCodec = {
  format: 'avif',
  mimeTypes: ['image/avif'],
  minimumBytes: 32,
  encoderPixelFormats: ['gray8', 'rgb8', 'rgba8', 'gray16', 'rgb16', 'rgba16'],
  selection: { frames: true, resolutionLevels: false },
  detect: detectAvif,
  animationOptions,
  async createAnimationDecoder(source, limits, options) {
    const { createAvifAnimationDecoder } = await import('./avif-decode.ts')
    return createAvifAnimationDecoder(source, limits, options)
  },
  async createAnimationEncoder(sink, request) {
    if (gridRequested(request.options))
      throw unsupportedOperation('AVIF tileSize is only supported for still images')
    const { createAvifAnimationEncoder } = await import('./avif-animation-encode.ts')
    return createAvifAnimationEncoder(sink, request)
  },
  async metadata(source, limits, options) {
    const { inspectAvif } = await import('./avif-metadata.ts')
    return inspectAvif(source, limits, options)
  },
  async preservedMetadata(source, limits, options) {
    const { preservedAvifMetadata } = await import('./avif-metadata.ts')
    return preservedAvifMetadata(source, limits, options)
  },
  // The AV1 encoder loads on first encode, so registering this codec does not load it.
  async createEncoder(sink, request) {
    const { options } = request
    if (
      options &&
      typeof options === 'object' &&
      'keyFrameInterval' in options &&
      options.keyFrameInterval !== undefined
    )
      throw unsupportedOperation('AVIF keyFrameInterval is only supported for animation')
    if (gridRequested(request.options)) {
      const { createAvifGridEncoder } = await import('./avif-grid-encode.ts')
      return createAvifGridEncoder(sink, request)
    }
    const { createAvifEncoder } = await import('./avif-encode.ts')
    return createAvifEncoder(sink, request)
  },
  async createDecoder(source, limits, options) {
    const { createAvifDecoder } = await import('./avif-decode.ts')
    return createAvifDecoder(source, limits, options)
  },
}
