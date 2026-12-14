import { compositeBounds, compositeOffset, overlayRowFilter } from './composite.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import { type ImageLimits, validateImageDimensions, validateInputSize } from './limits.ts'
import {
  type CompositeLayer,
  compositePlacement,
  type PreparedLayer,
  prepareOverlay,
} from './pipeline.ts'
import type { PixelFormat } from './pixel.ts'
import type { RawPixels } from './raw-output.ts'
import { decodeSrgbSample, encodeSrgbSample } from './resize.ts'

export const checkedRows = (pixels: RawPixels, channels: 1 | 3 | 4): Uint8Array => {
  const { width, height, stride, data, sampleBitDepths } = pixels
  if (
    !(data instanceof Uint8Array) ||
    !Number.isSafeInteger(width) ||
    width < 1 ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    !Number.isSafeInteger(stride) ||
    stride < width * channels ||
    (height - 1) * stride + width * channels > data.byteLength
  )
    throw invalidInput('Invalid raw pixel dimensions, stride or byte data')
  if (sampleBitDepths !== undefined) {
    if (!Array.isArray(sampleBitDepths) || sampleBitDepths.length !== channels)
      throw invalidInput('Expected one sample depth per channel')
    for (const depth of sampleBitDepths)
      if (depth !== 8) throw invalidInput('Expected full-range 8-bit samples')
  }
  return data
}

const requireAlpha = (format: PixelFormat) => {
  if (format !== 'rgba8')
    throw unsupportedOperation(
      "Masks require straight rgba8 pixels. For gray8 or rgb8 use .convertPixelFormat({ format: 'rgba8', alpha: 1 }) first.",
    )
}

// The in-place Jimp 1.x helper replaces alpha on the rim. A pipeline mask
// multiplies existing alpha by coverage, so hidden colors stay transparent.
export const circleRow = (
  data: Uint8Array,
  first: number,
  width: number,
  center: number,
  dy: number,
  radius: number,
  opacity?: number,
) => {
  const dySquared = dy * dy
  for (let col = 0, i = first; col < width; col++, i += 4) {
    const dx = col - center
    const coverage = radius - Math.sqrt(dx * dx + dySquared)
    if (coverage >= 1) continue
    const fraction = Math.max(0, coverage)
    data[i] =
      opacity === undefined
        ? fraction * 255
        : Math.round((data[i] ?? 0) * (1 - opacity + opacity * fraction))
  }
}

/**
 * Apply a circular mask without changing the canvas size. Use with image.composite().
 * The default circle is centered and touches the shorter edges. Placement controls
 * its bounding box. A zero radius clears the image at full opacity.
 */
export const circleMask = (options: Readonly<{ radius?: number }> = {}): CompositeLayer => {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected circle mask options')
  const { radius } = options
  if (
    radius !== undefined &&
    (!Number.isFinite(radius) || radius < 0 || radius > Number.MAX_SAFE_INTEGER)
  )
    throw invalidInput('Circle radius must be between 0 and Number.MAX_SAFE_INTEGER')
  return Object.freeze<CompositeLayer>({
    [prepareOverlay](placement) {
      const position = compositePlacement(placement, 'center')
      checkMaskBlend(position.blend)
      return Object.freeze<PreparedLayer>({
        type: 'composite',
        checkFormat: requireAlpha,
        render(width, height) {
          if (position.opacity === 0) return undefined
          const r = radius ?? Math.min(width, height) / 2
          const left =
            position.left ?? compositeOffset(position.gravity, width - 2 * r, 'west', 'east')
          const top =
            position.top ?? compositeOffset(position.gravity, height - 2 * r, 'north', 'south')
          // Sample at pixel centers. Keep half-pixel placement on odd dimensions.
          const cx = left + r - 0.5
          const cy = top + r - 0.5
          return {
            top: 0,
            bottom: height,
            filter(_rows, center, { data }, offset, y) {
              data.set(center.data, offset)
              circleRow(
                data,
                offset + 3,
                width,
                cx,
                y - cy,
                r === 0 ? 0 : r + 0.5,
                position.opacity,
              )
            },
          }
        },
      })
    },
  })
}

export type MaskChannel = 'alpha' | 'mean' | 'luminance'

export const checkMaskChannel = (channel: MaskChannel) => {
  if (channel !== 'alpha' && channel !== 'mean' && channel !== 'luminance')
    throw invalidInput('Unknown mask channel')
}

let linearSamples: Float64Array | undefined

export const maskSamples = (channel: MaskChannel, gray: boolean) => {
  if (gray) return channel === 'mean' ? 'gray-truncate' : 'gray'
  if (channel !== 'luminance') return channel
  linearSamples ??= Float64Array.from({ length: 256 }, (_, i) => decodeSrgbSample(i / 255))
  return linearSamples
}

export const maskRow = (
  data: Uint8Array,
  dst: number,
  count: number,
  input: Uint8Array,
  src: number,
  channel: ReturnType<typeof maskSamples>,
  opacity: number,
) => {
  if (channel === 'mean') {
    for (let col = 0; col < count; col++, dst += 4, src += 4) {
      const mean = ((input[src] ?? 0) + (input[src + 1] ?? 0) + (input[src + 2] ?? 0)) / 3
      data[dst] = (data[dst] ?? 0) * (1 - opacity + opacity * (mean / 255))
    }
  } else if (channel === 'gray-truncate') {
    for (let col = 0; col < count; col++, dst += 4, src++)
      data[dst] = (data[dst] ?? 0) * (1 - opacity + opacity * ((input[src] ?? 0) / 255))
  } else if (channel instanceof Float64Array) {
    // Keep the D50 luminance weights at seven decimals. Rounding them to
    // 16.16 first changes which way some encoded gray values round.
    for (let col = 0; col < count; col++, dst += 4, src += 4) {
      const luminance =
        0.2224879 * (channel[input[src] ?? 0] ?? 0) +
        0.7169038 * (channel[input[src + 1] ?? 0] ?? 0) +
        0.0606083 * (channel[input[src + 2] ?? 0] ?? 0)
      const gray = Math.round(255 * encodeSrgbSample(luminance))
      const coverage = (gray * (input[src + 3] ?? 0)) / (255 * 255)
      data[dst] = Math.round((data[dst] ?? 0) * (1 - opacity + opacity * coverage))
    }
  } else {
    const step = channel === 'gray' ? 1 : 4
    if (channel === 'alpha') src += 3
    for (let col = 0; col < count; col++, dst += 4, src += step) {
      const sample = input[src] ?? 0
      data[dst] = Math.round(((data[dst] ?? 0) * (255 - opacity * (255 - sample))) / 255)
    }
  }
}

function snapshot(pixels: RawPixels, limits: ImageLimits, mask?: MaskChannel) {
  const channels =
    pixels?.format === 'gray8' && pixels.alpha === 'none'
      ? 1
      : !mask && pixels?.format === 'rgb8' && pixels.alpha === 'none'
        ? 3
        : pixels?.format === 'rgba8' && pixels.alpha === 'straight'
          ? 4
          : undefined
  if (!channels)
    throw invalidInput(
      mask
        ? 'Expected a gray8 or straight rgba8 mask'
        : 'Expected a gray8, rgb8 or straight rgba8 overlay',
    )
  const input = checkedRows(pixels, channels)
  const { width: w, height: h, stride } = pixels
  validateImageDimensions(w, h, 1, limits, channels)
  const pitch = w * channels
  validateInputSize((h - 1) * stride + pitch, limits)
  // Snapshot at composite(), as for encoded overlays. Drop padding and
  // avoid retaining a second clipped rectangle during execution.
  const bytes = new Uint8Array(pitch * h)
  if (pitch === stride) bytes.set(input.subarray(0, bytes.length))
  else
    for (let row = 0; row < h; row++)
      bytes.set(input.subarray(row * stride, row * stride + pitch), row * pitch)
  return { bytes, channels, w, h, pitch } as const
}

// Only the packed snapshot can reach the lazy renderer. Original input views
// can cover a very small slice of a much larger caller-owned buffer.
function preparedPixels(
  position: ReturnType<typeof compositePlacement>,
  snapshotData: ReturnType<typeof snapshot>,
  mask?: MaskChannel,
): PreparedLayer {
  const { bytes, channels, w, h, pitch } = snapshotData
  return Object.freeze<PreparedLayer>({
    type: 'composite',
    ...(mask && { checkFormat: requireAlpha }),
    render(width, height, _limits, format) {
      const { left, top, x0, x1, y0, y1 } = compositeBounds(position, width, height, w, h)
      if (position.opacity === 0 || x0 >= x1 || y0 >= y1) return undefined
      const count = x1 - x0
      const start = (y0 - top) * pitch + (x0 - left) * channels
      if (!mask) {
        return {
          top: y0,
          bottom: y1,
          filter: overlayRowFilter(
            width,
            format,
            x0,
            y0,
            y1,
            position.opacity,
            channels,
            (y) => {
              const first = start + y * pitch
              return bytes.subarray(first, first + count * channels)
            },
            position.blend,
          ),
        }
      }
      const channel = maskSamples(mask, channels === 1)
      return {
        top: y0,
        bottom: y1,
        filter(_rows, center, { data }, offset, y) {
          data.set(center.data, offset)
          if (y >= y0 && y < y1)
            maskRow(
              data,
              offset + x0 * 4 + 3,
              count,
              bytes,
              start + (y - y0) * pitch,
              channel,
              position.opacity,
            )
        },
      }
    },
  })
}

function checkMaskBlend(blend: ReturnType<typeof compositePlacement>['blend']) {
  if (blend) throw invalidInput('Color blending requires an overlay, not a mask')
}

function rawLayer(pixels: RawPixels, mask?: MaskChannel): CompositeLayer {
  return Object.freeze<CompositeLayer>({
    [prepareOverlay](placement, limits) {
      const position = compositePlacement(placement, mask ? 'northwest' : 'southeast')
      if (mask) checkMaskBlend(position.blend)
      return preparedPixels(position, snapshot(pixels, limits, mask), mask)
    },
  })
}

/** Blend gray8, rgb8 or straight rgba8 pixels. image.composite() copies the supplied rows once. */
export const rawOverlay = (pixels: RawPixels): CompositeLayer => rawLayer(pixels)

/**
 * Multiply base alpha by gray8 or the alpha of a straight RGBA8 mask. Place
 * with image.composite(), defaulting to top left. 'mean' averages RGB and
 * ignores mask alpha, truncating like the in-place mask(). 'luminance'
 * combines sRGB luminance with mask alpha. All other modes round.
 */
export const pixelMask = (
  pixels: RawPixels,
  options: Readonly<{ channel?: MaskChannel }> = {},
): CompositeLayer => {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected pixel mask options')
  const { channel = 'alpha' } = options
  checkMaskChannel(channel)
  return rawLayer(pixels, channel)
}
