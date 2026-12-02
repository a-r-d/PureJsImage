import type { ImageMetadata, PreservedMetadata } from '../codec.ts'
import type { ImageSink } from '../sink.ts'
import type { ImageSource } from '../source.ts'
import { unsupportedOperation } from '../errors.ts'
import { validateImageDimensions, type ImageLimits } from '../limits.ts'
import { normalizedRotation, type PipelineOperation } from '../pipeline.ts'

// Flags describe the source-to-output transform: transpose first, then mirror output X/Y.
const orientationFlags = [0, 0, 1, 3, 2, 4, 5, 7, 6] as const

export const jpegCoefficientPlan = (
  source: ImageMetadata,
  operations: readonly PipelineOperation[],
  limits: ImageLimits,
) => {
  const sampling = source.chromaSubsampling
  if (
    source.bitDepth !== 8 ||
    !sampling ||
    sampling === '411' ||
    (source.colorSpace !== 'gray' && source.colorSpace !== 'ycbcr')
  )
    throw unsupportedOperation(
      'JPEG preserveCoefficients requires 8-bit grayscale or YCbCr with supported chroma sampling',
    )
  let flags = 0
  let auto = false
  let trimEdges = false
  let encoded = false
  let oriented = false
  for (const op of operations) {
    let next = 0
    if (op.type === 'autoOrient') {
      if (auto) throw unsupportedOperation('Multiple auto-orient stages are not supported')
      auto = true
      next = orientationFlags[source.orientation ?? 1] ?? 0
    } else if (op.type === 'flip') next = 2
    else if (op.type === 'flop') next = 1
    else if (op.type === 'rotate' && op.degrees % 90 === 0)
      next = [0, 5, 3, 6][normalizedRotation(op.degrees) / 90] ?? 0
    else if (
      op.type === 'encode' &&
      !encoded &&
      op.format === 'jpeg' &&
      op.options.preserveCoefficients
    ) {
      trimEdges = op.options.trimEdges === true
      encoded = true
      continue
    } else if (op.type === 'keepExif' || op.type === 'keepIcc') continue
    else
      throw unsupportedOperation(
        'JPEG preserveCoefficients allows only autoOrient, quarter turns, flip and flop with a single JPEG output',
      )
    oriented = true
    if (next & 4) flags = (flags & 4) | ((flags & 1) << 1) | ((flags & 2) >> 1)
    flags ^= next
  }
  const transpose = Boolean(flags & 4)
  const mirrorX = Boolean(flags & 1)
  const mirrorY = Boolean(flags & 2)
  const horizontal = sampling === '420' || sampling === '422' ? 2 : 1
  const vertical = sampling === '420' || sampling === '440' ? 2 : 1
  const dropX = (transpose ? mirrorY : mirrorX) ? source.width % (8 * horizontal) : 0
  const dropY = (transpose ? mirrorX : mirrorY) ? source.height % (8 * vertical) : 0
  if ((dropX || dropY) && !trimEdges)
    throw unsupportedOperation(
      'JPEG transform would move a partial edge MCU to the left or top. Set trimEdges: true to drop that edge.',
    )
  const sourceWidth = source.width - dropX
  const sourceHeight = source.height - dropY
  if (!sourceWidth || !sourceHeight)
    throw unsupportedOperation('JPEG edge trimming would remove the whole image')
  const width = transpose ? sourceHeight : sourceWidth
  const height = transpose ? sourceWidth : sourceHeight
  validateImageDimensions(width, height, 1, limits)
  const transposed = sampling === '422' ? '440' : sampling === '440' ? '422' : sampling
  const metadata: ImageMetadata = {
    ...source,
    width,
    height,
    frames: 1,
    chromaSubsampling: transpose ? transposed : sampling,
    ...(oriented && source.orientation !== undefined ? { orientation: 1 } : {}),
  }
  const plan = {
    transpose,
    mirrorX,
    mirrorY,
    horizontal,
    vertical,
    inputWidth: source.width,
    inputHeight: source.height,
    metadata,
  }
  return {
    metadata,
    async write(
      source: ImageSource,
      preserved: PreservedMetadata,
      sink: ImageSink,
      signal?: AbortSignal,
    ) {
      const { writeOrientedJpeg } = await import('./jpeg-lossless-transform.ts')
      await writeOrientedJpeg(source, limits, plan, preserved, sink, signal)
    },
  }
}
