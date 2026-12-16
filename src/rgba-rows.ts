import { fromSrgb, srgb8ToLinear, toSrgb } from './canvas-color.ts'
import type { PixelColorSemantics } from './color.ts'
import { compositeBounds, compositeOffset, overlayRowFilter } from './composite.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import { type ImageLimits, validateImageDimensions, validateInputSize } from './limits.ts'
import {
  type CompositeLayer,
  compositePlacement,
  type PreparedLayer,
  prepareOverlay,
} from './pipeline.ts'
import { canvasColorSpace } from './pipeline-color.ts'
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

// The in-place helper truncates fractional alpha. The pipeline mask rounds it.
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
        ? fraction * (data[i] ?? 0)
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

export function snapshot(pixels: RawPixels, limits: ImageLimits, mask?: MaskChannel) {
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
  return { bytes, channels, w, h, pitch, space: canvasColorSpace(pixels.colorSemantics) } as const
}

const displayByte = (v: number) => Math.round(255 * encodeSrgbSample(Math.min(1, Math.max(0, v))))

function p3ToSrgb(bytes: Uint8Array, channels: number) {
  for (let i = 0; i < bytes.length; i += channels) {
    const r = srgb8ToLinear[Number(bytes[i])] ?? 0
    const g = srgb8ToLinear[Number(bytes[i + 1])] ?? 0
    const b = srgb8ToLinear[Number(bytes[i + 2])] ?? 0
    bytes[i] = displayByte(1.22494 * r - 0.22494 * g)
    bytes[i + 1] = displayByte(-0.042057 * r + 1.042057 * g)
    bytes[i + 2] = displayByte(-0.019638 * r - 0.078636 * g + 1.098274 * b)
  }
}

// A snapshot can be reused on different canvases. Convert at most one clipped
// row at a time, leaving the original data and matching samples untouched.
export function overlayReader(
  { bytes, channels, w, space }: ReturnType<typeof snapshot>,
  color?: PixelColorSemantics,
  width = w,
) {
  const target = canvasColorSpace(color)
  const length = width * channels
  if (space === target) return (start: number) => bytes.subarray(start, start + length)
  const read =
    typeof space === 'number'
      ? toSrgb(channels, space)
      : space === 'display-p3' && channels !== 1
        ? (row: Uint8Array) => p3ToSrgb(row, channels)
        : undefined
  const write = fromSrgb(channels, target)
  const row = new Uint8Array(length)
  return (start: number) => {
    row.set(bytes.subarray(start, start + length))
    read?.(row)
    write?.(row)
    return row
  }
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
    render(width, height, _limits, format, color) {
      const { left, top, x0, x1, y0, y1 } = compositeBounds(position, width, height, w, h)
      if (position.opacity === 0 || x0 >= x1 || y0 >= y1) return undefined
      const count = x1 - x0
      const start = (y0 - top) * pitch + (x0 - left) * channels
      if (!mask) {
        const read = overlayReader(snapshotData, color, count)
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
            (y) => read(start + y * pitch),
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

export type CornerRadii = Readonly<{
  topLeft?: number
  topRight?: number
  bottomLeft?: number
  bottomRight?: number
}>

const cornerCoverage = (radius: number, x: number, dySquared: number) => {
  if (x >= radius) return 1
  const dx = radius - x
  return Math.max(0, Math.min(1, radius + 0.5 - Math.sqrt(dx * dx + dySquared)))
}

export function cornerRadii(options: Readonly<{ radius: number | CornerRadii }>) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected rounded corner options')
  const { radius } = options
  if (
    typeof radius !== 'number' &&
    (!radius || typeof radius !== 'object' || Array.isArray(radius))
  )
    throw invalidInput('Expected a corner radius or individual corner radii')
  const {
    topLeft = 0,
    topRight = 0,
    bottomLeft = 0,
    bottomRight = 0,
  } = typeof radius === 'number'
    ? { topLeft: radius, topRight: radius, bottomLeft: radius, bottomRight: radius }
    : radius
  for (const r of [topLeft, topRight, bottomLeft, bottomRight])
    if (!Number.isFinite(r) || r < 0 || r > Number.MAX_SAFE_INTEGER)
      throw invalidInput('Corner radii must be between 0 and Number.MAX_SAFE_INTEGER')
  return { topLeft, topRight, bottomLeft, bottomRight }
}

export function prepareCorners(
  width: number,
  height: number,
  radii: Required<CornerRadii>,
  opacity = 1,
) {
  const { topLeft, topRight, bottomLeft, bottomRight } = radii
  if (!topLeft && !topRight && !bottomLeft && !bottomRight) return undefined
  const scale = Math.min(
    1,
    width / Math.max(topLeft + topRight, bottomLeft + bottomRight),
    height / Math.max(topLeft + bottomLeft, topRight + bottomRight),
  )
  const tl = topLeft * scale
  const tr = topRight * scale
  const bl = bottomLeft * scale
  const br = bottomRight * scale
  return (data: Uint8Array, start: number, y: number) => {
    const top = y + 0.5
    const bottom = height - top
    const left = top < tl ? tl : bottom < bl ? bl : 0
    const right = top < tr ? tr : bottom < br ? br : 0
    if (!left && !right) return
    const leftDySquared = (left - (top < tl ? top : bottom)) ** 2
    const rightDySquared = (right - (top < tr ? top : bottom)) ** 2
    // Skip the straight span. Opposite corners can overlap, so apply coverage just once.
    const leftWidth = Math.ceil(left)
    const skip = Math.max(0, width - leftWidth - Math.ceil(right))
    for (let i = 0; i < width - skip; i++) {
      const x = i < leftWidth ? i : i + skip
      const coverage = Math.min(
        cornerCoverage(left, x + 0.5, leftDySquared),
        cornerCoverage(right, width - x - 0.5, rightDySquared),
      )
      if (coverage === 1) continue
      const offset = start + x * 4 + 3
      data[offset] = Math.round(
        (data[offset] ?? 0) * (opacity === 1 ? coverage : 1 - opacity + coverage * opacity),
      )
    }
  }
}

/** Multiply straight RGBA8 coverage at the corners of the current canvas. */
export function roundedMask(options: Readonly<{ radius: number | CornerRadii }>): CompositeLayer {
  const radii = cornerRadii(options)
  return Object.freeze<CompositeLayer>({
    [prepareOverlay](placement) {
      const { opacity, blend, left, top } = compositePlacement(placement, 'center')
      checkMaskBlend(blend)
      if (left || top) throw invalidInput('Rounded corners cover the entire canvas')
      return Object.freeze<PreparedLayer>({
        type: 'composite',
        checkFormat: requireAlpha,
        render(width, height) {
          if (opacity === 0) return undefined
          const round = prepareCorners(width, height, radii, opacity)
          if (!round) return undefined
          return {
            top: 0,
            bottom: height,
            filter(_rows, center, { data }, offset, y) {
              data.set(center.data, offset)
              round(data, offset, y)
            },
          }
        },
      })
    },
  })
}
