import { type AbortOptions, throwIfAborted } from './abort.ts'
import type { CompositeBlend } from './blend.ts'
import type { CodecRegistry } from './codec.ts'
import type { PixelColorSemantics } from './color.ts'
import { unsupportedOperation } from './errors.ts'
import { type ImageLimits, validateImageDimensions } from './limits.ts'
import { rec709Luma } from './luma.ts'
import type { PipelineOperation } from './pipeline.ts'
import { canvasColorSpace } from './pipeline-color.ts'
import {
  filterPixelRows,
  isByteColorFormat,
  normalizedPixelFormat,
  normalizePixelBlocks,
  orderedPixelBlocks,
  type PixelBlock,
  type PixelFormat,
  type PixelRowFilter,
  pixelStorage,
} from './pixel.ts'
import { encodeSrgbSample, srgb8ToLinear } from './resize.ts'
import { MemorySource } from './source.ts'

type CompositeOperation = Extract<PipelineOperation, { overlay: Uint8Array }>

const sample = (bytes: Uint8Array, index: number): number => bytes[index] ?? 0

const mixedChannel = (
  source: number,
  base: number,
  sourceWeight: number,
  baseWeight: number,
  alpha: number,
): number => Math.round((source * sourceWeight + base * baseWeight) / alpha)

// Straight alpha in encoded byte space. Transparent source pixels preserve even hidden base RGB.
export const blendRow = (
  row: Uint8Array,
  target: number,
  overlay: Uint8Array,
  opacity: number,
  channels: 1 | 3 | 4,
  sourceChannels: 1 | 3 | 4,
): void => {
  // A gray overlay supplies the same sample to all three color channels.
  const channelStep = sourceChannels === 1 ? 0 : 1
  for (let source = 0; source < overlay.length; source += sourceChannels, target += channels) {
    let sourceWeight = (sourceChannels === 4 ? sample(overlay, source + 3) : 255) * opacity
    if (sourceWeight === 0) continue
    let baseWeight = 1 - sourceWeight / 255
    let outputAlpha = 1
    if (channels === 4) {
      baseWeight *= sample(row, target + 3)
      outputAlpha = sourceWeight + baseWeight
      row[target + 3] = Math.round(outputAlpha)
    } else {
      sourceWeight /= 255
    }
    if (channels === 1) {
      const luma = rec709Luma(
        sample(overlay, source),
        sample(overlay, source + channelStep),
        sample(overlay, source + 2 * channelStep),
      )
      row[target] = Math.round(luma * sourceWeight + sample(row, target) * baseWeight)
    } else {
      row[target] = mixedChannel(
        sample(overlay, source),
        sample(row, target),
        sourceWeight,
        baseWeight,
        outputAlpha,
      )
      row[target + 1] = mixedChannel(
        sample(overlay, source + channelStep),
        sample(row, target + 1),
        sourceWeight,
        baseWeight,
        outputAlpha,
      )
      row[target + 2] = mixedChannel(
        sample(overlay, source + 2 * channelStep),
        sample(row, target + 2),
        sourceWeight,
        baseWeight,
        outputAlpha,
      )
    }
  }
}

export const compositeOffset = (gravity: string, space: number, start: string, end: string) =>
  gravity.includes(start) ? 0 : gravity.includes(end) ? space : space / 2

export function compositeBounds(
  { gravity, left, top }: CompositeOperation['options'],
  width: number,
  height: number,
  sourceWidth: number,
  sourceHeight: number,
) {
  left ??= Math.floor(compositeOffset(gravity, width - sourceWidth, 'west', 'east'))
  top ??= Math.floor(compositeOffset(gravity, height - sourceHeight, 'north', 'south'))
  return {
    left,
    top,
    x0: Math.max(0, left),
    y0: Math.max(0, top),
    x1: Math.min(width, left + sourceWidth),
    y1: Math.min(height, top + sourceHeight),
  }
}

interface OverlayPlan {
  filter: PixelRowFilter
  top: number
  bottom: number
}
export interface OverlayCache {
  remaining: number
  plans: Map<CompositeOperation, OverlayPlan>
}

const encodeByte = (value: number) => Math.round(255 * encodeSrgbSample(value))

// Convert only the clipped overlay. Alpha is coverage, independent of color.
const convertOverlay = (
  bytes: Uint8Array,
  channels: number,
  target: ReturnType<typeof canvasColorSpace>,
) => {
  if (typeof target === 'number') {
    const table = Uint8Array.from(srgb8ToLinear, (v) => Math.round(255 * v ** (1 / target)))
    const colors = Math.min(channels, 3)
    for (let i = 0; i < bytes.length; i += channels)
      for (let j = i; j < i + colors; j++) bytes[j] = table[sample(bytes, j)] ?? 0
  } else if (target === 'display-p3' && channels !== 1) {
    // Linear sRGB to Display P3 (D65). Both use the sRGB encoding curve.
    for (let i = 0; i < bytes.length; i += channels) {
      const r = srgb8ToLinear[sample(bytes, i)] ?? 0
      const g = srgb8ToLinear[sample(bytes, i + 1)] ?? 0
      const b = srgb8ToLinear[sample(bytes, i + 2)] ?? 0
      bytes[i] = encodeByte(0.822462 * r + 0.177538 * g)
      bytes[i + 1] = encodeByte(0.033194 * r + 0.966806 * g)
      bytes[i + 2] = encodeByte(0.017083 * r + 0.072397 * g + 0.91052 * b)
    }
  }
}

export async function* compositePixelBlocks(
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  operation: CompositeOperation,
  context: { registry: CodecRegistry; limits: ImageLimits; tolerantDecoding: boolean },
  abort: AbortOptions,
  canvasColor?: PixelColorSemantics,
  cache?: OverlayCache,
): AsyncGenerator<PixelBlock> {
  throwIfAborted(abort.signal)
  const saved = cache?.plans.get(operation)
  if (saved) {
    yield* filterPixelRows(
      blocks,
      width,
      height,
      format,
      0,
      saved.filter,
      abort.signal,
      saved.top,
      saved.bottom,
    )
    return
  }
  const { opacity } = operation.options
  const source = new MemorySource(operation.overlay)
  const codec = await context.registry.detect(source, abort)
  if (!codec.createDecoder) throw unsupportedOperation(`Cannot decode ${codec.format} overlay`)
  const target = canvasColorSpace(canvasColor)
  const managed = codec.format === 'png' || codec.format === 'jpegxl'
  const options = {
    ...abort,
    tolerantDecoding: context.tolerantDecoding,
    alphaOutput: 'straight' as const,
  }
  let decoder = await codec.createDecoder(source, context.limits, {
    ...options,
    ...(managed && target === 'srgb' && { colorOutput: 'srgb' }),
  })
  validateImageDimensions(decoder.width, decoder.height, 1, context.limits)
  const { left, top, x0, y0, x1, y1 } = compositeBounds(
    operation.options,
    width,
    height,
    decoder.width,
    decoder.height,
  )
  if (opacity === 0 || x0 >= x1 || y0 >= y1) {
    yield* blocks
    return
  }
  // Keep matching samples exact. For other tagged primaries or gamma,
  // request the codec's sRGB conversion before reading the first overlay row.
  const overlaySpace = canvasColorSpace(decoder.colorSemantics)
  const convert = (typeof target === 'number' || target === 'display-p3') && target !== overlaySpace
  if (convert && managed && overlaySpace !== 'srgb') {
    decoder = await codec.createDecoder(source, context.limits, { ...options, colorOutput: 'srgb' })
  }
  const overlayFormat = normalizedPixelFormat(decoder.pixelFormat)
  if (!isByteColorFormat(overlayFormat)) {
    throw unsupportedOperation(`Unsupported overlay pixels: ${decoder.pixelFormat}`)
  }
  if (decoder.colorSemantics?.alpha === 'premultiplied') {
    throw unsupportedOperation('Overlay requires straight alpha')
  }
  const sampleDepths = decoder.execution?.sampleBitDepths
  const storage = pixelStorage(decoder.pixelFormat)
  const nativeRanges =
    sampleDepths &&
    storage.sampleType === 'unsigned-integer' &&
    sampleDepths.some((depth) => depth !== storage.bytesPerSample * 8)
      ? sampleDepths.map((depth) => ({ black: 0, white: 2 ** depth - 1 }))
      : undefined
  const overlayBlocks = normalizePixelBlocks(
    orderedPixelBlocks(
      decoder.decode(abort),
      decoder.width,
      decoder.height,
      decoder.pixelFormat,
      abort.signal,
    ),
    decoder.pixelFormat,
    {
      ...abort,
      ...(nativeRanges && { displayRanges: nativeRanges }),
    },
  )
  // Keep only the clipped pixels and their original channel count. Copy before
  // releasing each decoder block, since the decoder may recycle its storage.
  const sourceChannels = pixelStorage(overlayFormat).channels
  const overlayStride = (x1 - x0) * sourceChannels
  const overlay = new Uint8Array(overlayStride * (y1 - y0))
  for await (const block of overlayBlocks) {
    try {
      throwIfAborted(abort.signal)
      const first = Math.max(block.y, y0 - top)
      const last = Math.min(block.y + block.height, y1 - top)
      for (let y = first; y < last; y++) {
        const source = (y - block.y) * block.stride + (x0 - left) * sourceChannels
        overlay.set(
          block.data.subarray(source, source + overlayStride),
          (y - (y0 - top)) * overlayStride,
        )
      }
    } finally {
      block.release?.()
    }
  }
  if (convert) convertOverlay(overlay, sourceChannels, target)
  const filter = overlayRowFilter(
    width,
    format,
    x0,
    y0,
    y1,
    opacity,
    sourceChannels,
    (y) => overlay.subarray(y * overlayStride, (y + 1) * overlayStride),
    operation.options.blend,
  )
  if (cache && overlay.length <= cache.remaining) {
    cache.remaining -= overlay.length
    cache.plans.set(operation, { filter, top: y0, bottom: y1 })
  }
  yield* filterPixelRows(blocks, width, height, format, 0, filter, abort.signal, y0, y1)
}

/** Blend one clipped source row into the existing filter's output row. */
export function overlayRowFilter(
  width: number,
  format: PixelFormat,
  left: number,
  top: number,
  bottom: number,
  opacity: number,
  sourceChannels: 1 | 3 | 4,
  row: (y: number) => Uint8Array,
  blend: CompositeBlend = blendRow,
): PixelRowFilter {
  const channels = pixelStorage(format).channels
  const stride = width * channels
  return (_taps, center, { data }, offset, y) => {
    data.set(center.data.subarray(0, stride), offset)
    if (y >= top && y < bottom) {
      blend(data, offset + left * channels, row(y - top), opacity, channels, sourceChannels)
    }
  }
}
