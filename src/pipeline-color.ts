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
  if (source === 'png')
    return {
      outputFormat:
        destination ?? operations.findLast((op) => op.type === 'encode')?.format ?? 'png',
      displayWindow: operations.some((op) => op.type === 'window'),
      ...(colorOutput && { colorOutput }),
    }
  if (
    source === 'jpegxl' &&
    (colorOutput === undefined || colorOutput === 'srgb') &&
    operations.some((op) => op.type === 'window')
  )
    return { colorOutput: 'preserve' }
  return colorOutput === undefined ? {} : { colorOutput }
}

export const renderSrgb = ({ colorOutput, outputFormat }: Readonly<DecoderOptions>): boolean =>
  colorOutput === 'srgb' ||
  outputFormat === 'jpeg' ||
  outputFormat === 'webp' ||
  outputFormat === 'avif' ||
  outputFormat === 'gif'

// Untagged byte canvases use the ordinary sRGB overlay path.
export const canvasTransfer = (color?: PixelColorSemantics) => {
  if (!color || color.transfer.kind === 'unspecified') return 'srgb'
  if (color.primaries === 'srgb') return color.transfer.kind
}
