import type { DecoderOptions } from './codec.ts'
import type { PixelColorSemantics } from './color.ts'
import type { PipelineOperation } from './pipeline.ts'

// A display window maps source samples itself. Alpha is coverage and never
// inherits the color channels' transfer curve or ICC profile.
export const replacesSourceColor = (op: PipelineOperation): boolean =>
  op.type === 'window' || (op.type === 'extractChannel' && op.channel === 3)

// Use the same decoder request for planning, stills, animations and variants.
// JPEG XL normally requires an explicit request to convert structured color.
export function decodeColorOptions(
  source: string,
  operations: readonly PipelineOperation[],
  colorOutput: DecoderOptions['colorOutput'],
  destination?: string,
): Pick<DecoderOptions, 'colorOutput' | 'outputFormat' | 'displayWindow'> {
  const displayWindow =
    (source === 'png' || source === 'jpegxl') && operations.some((op) => op.type === 'window')
  if (source === 'png')
    return {
      outputFormat:
        destination ?? operations.findLast((op) => op.type === 'encode')?.format ?? 'png',
      displayWindow,
      ...(colorOutput && { colorOutput }),
    }
  if (displayWindow && (colorOutput === undefined || colorOutput === 'srgb'))
    return { colorOutput: 'preserve' }
  return colorOutput === undefined ? {} : { colorOutput }
}

export const renderSrgb = ({ colorOutput, outputFormat }: Readonly<DecoderOptions>): boolean =>
  colorOutput === 'srgb' ||
  outputFormat === 'jpeg' ||
  outputFormat === 'webp' ||
  outputFormat === 'avif' ||
  outputFormat === 'gif'

// Untagged bytes use sRGB. A numeric value is the exponent for decoding
// a single power curve, including linear light (1).
export const canvasColorSpace = (color?: PixelColorSemantics) => {
  if (!color) return 'srgb'
  const { primaries, transfer } = color
  if (transfer.kind === 'unspecified') return 'srgb'
  if (transfer.kind === 'srgb') return primaries
  if (primaries === 'srgb' || primaries === 'unspecified') {
    if (transfer.kind === 'linear') return 1
    if (transfer.kind === 'gamma') return transfer.exponent
  }
}
