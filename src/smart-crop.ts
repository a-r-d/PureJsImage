import { type AbortOptions, throwIfAborted } from './abort.ts'
import { plannedDecodeScale } from './decode-scale.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import { imageExecutionPlanInput } from './execution-plan-contract.ts'
import { orientationValue } from './executor.ts'
import type { Image } from './image-core.ts'
import { validateImageDimensions } from './limits.ts'
import type { CropOptions, ResizePosition } from './pipeline.ts'
import {
  type Background,
  createResizeOperation,
  metadataSelection,
  parseBackground,
  readPixels,
  validBackground,
} from './pipeline.ts'
import {
  isByteColorFormat,
  normalizedPixelFormat,
  normalizePixelBlocks,
  orderedPixelBlocks,
  pixelBytesPerPixel,
} from './pixel.ts'
import { positionOffset } from './resize.ts'
import { bindImageSourceSignal, withSourceSession } from './source.ts'
import { trimScanner } from './trim-bounds.ts'

export interface SmartCropOptions extends AbortOptions {
  readonly width: number
  readonly height: number
  /** Attention scores the oriented preview. Explicit positions skip the preview. */
  readonly position?: ResizePosition | 'attention' | 'entropy'
}

export interface TrimOptions extends AbortOptions {
  /** Keep samples whose 8-bit alpha is strictly greater than this value. */
  readonly threshold?: number
}

const previewSide = 128
const scaleFor = (width: number, height: number) => {
  const side = Math.max(width, height)
  return side >= 8 * previewSide ? 8 : side >= 4 * previewSide ? 4 : side >= 2 * previewSide ? 2 : 1
}

// Work in display coordinates, then invert the EXIF mirror and transpose.
const sourceRect = (rect: CropOptions, w: number, h: number, orientation: number): CropOptions => {
  const x =
    orientation === 2 || orientation === 3 || orientation === 6 || orientation === 7
      ? w - rect.x - rect.width
      : rect.x
  const y =
    orientation === 3 || orientation === 4 || orientation === 7 || orientation === 8
      ? h - rect.y - rect.height
      : rect.y
  return orientation >= 5
    ? { x: y, y: x, width: rect.height, height: rect.width }
    : { ...rect, x, y }
}

// A cover crop moves on just one axis. Project local contrast and chroma onto
// that axis. Favor windows that keep strong features away from the cut edges.
const attentionOffset = (
  preview: Float32Array,
  w: number,
  h: number,
  horizontal: boolean,
  extent: number,
  size: number,
) => {
  const length = horizontal ? w : h
  const scores = new Float32Array(length)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3
      const axis = horizontal ? x : y
      const r = preview[i] ?? 0,
        g = preview[i + 1] ?? 0,
        b = preview[i + 2] ?? 0
      let score = (Math.max(r, g, b) - Math.min(r, g, b)) * 0.25
      for (let c = 0; c < 3; c++) {
        const value = preview[i + c] ?? 0
        if (x) score += Math.abs(value - (preview[i + c - 3] ?? 0))
        if (y) score += Math.abs(value - (preview[i + c - w * 3] ?? 0))
      }
      // Give smooth warm foreground colors some weight alongside fine detail.
      if (r > g && g > b && g > 100 && r - b > 30 && r - b < 130) score += 80
      // Discount repetitive texture at the edges. A distinct subject on
      // a quiet background can still win right up against the boundary.
      const dx = (2 * x + 1) / w - 1,
        dy = (2 * y + 1) / h - 1
      const weight = Math.exp(-3 * (dx * dx + dy * dy))
      scores[axis] = (scores[axis] ?? 0) + Math.min(240, score) * weight
    }
  const span = (length * extent) / size
  const travel = length - span
  let best = -1
  let offset = 0
  const steps = Math.max(2, 2 * Math.ceil(travel))
  for (let i = 0; i <= steps; i++) {
    const start = (i * travel) / steps
    let score = 0
    for (let j = 0; j < length; j++) {
      const d = Math.abs(j + 0.5 - start - span / 2) / Math.max(0.5, span / 2)
      if (d <= 1) score += (scores[j] ?? 0) * (1 - 0.65 * d * d)
    }
    if (
      score > best ||
      (score === best && Math.abs(i - steps / 2) < Math.abs(offset - steps / 2))
    ) {
      best = score
      offset = i
    }
  }
  return Math.round((offset * (size - extent)) / steps)
}

// Slide a fixed-width luma histogram along the long axis of the bounded preview.
function entropyOffset(
  preview: Float32Array,
  w: number,
  h: number,
  horizontal: boolean,
  extent: number,
  size: number,
) {
  const length = horizontal ? w : h
  const span = Math.max(1, Math.round((length * extent) / size))
  const steps = length - span
  if (!steps) return Math.round((size - extent) / 2)
  const bins = new Uint16Array(256)
  const update = (axis: number, delta: number) => {
    const stride = horizontal ? w : 1
    for (let i = horizontal ? axis : axis * w, j = 0; j < (horizontal ? h : w); j++, i += stride) {
      const p = i * 3
      const v = Math.round(
        0.2126 * Number(preview[p]) +
          0.7152 * Number(preview[p + 1]) +
          0.0722 * Number(preview[p + 2]),
      )
      bins[v] = Number(bins[v]) + delta
    }
  }
  for (let i = 0; i < span; i++) update(i, 1)
  let best = Infinity,
    offset = 0
  for (let i = 0; i <= steps; i++) {
    if (i) {
      update(i - 1, -1)
      update(i + span - 1, 1)
    }
    let cost = 0
    for (const count of bins) if (count) cost += count * Math.log2(count)
    if (
      cost < best - 1e-8 ||
      (Math.abs(cost - best) < 1e-8 && Math.abs(2 * i - steps) < Math.abs(2 * offset - steps))
    ) {
      best = cost
      offset = i
    }
  }
  return Math.round((offset * (size - extent)) / steps)
}

const inspect = async <Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: SmartCropOptions | TrimOptions,
) => {
  const { context, operations } = image[imageExecutionPlanInput]()
  if (
    context.outputMode !== 'pixels' ||
    operations.some((op) => op.type !== 'keepExif' && op.type !== 'keepIcc')
  )
    throw unsupportedOperation('Start with a still image before orientation and transforms')
  const { codec, limits } = context
  const { signal } = options
  throwIfAborted(signal)
  const source = bindImageSourceSignal(context.source, signal)
  return withSourceSession(source, async () => {
    if ('width' in options) validateImageDimensions(options.width, options.height, 1, limits)
    const selection = metadataSelection(context, signal)
    const meta = await codec.metadata(source, limits, selection)
    const orientation = orientationValue(meta.orientation)
    const transpose = orientation >= 5
    const width = transpose ? meta.height : meta.width
    const height = transpose ? meta.width : meta.height
    validateImageDimensions(width, height, 1, limits)
    const crop = 'width' in options
    const region = { x: 0, y: 0, width, height }
    if (crop) {
      const aspect = options.width / options.height
      region.width = Math.min(width, Math.max(1, Math.round(height * aspect)))
      region.height = Math.min(height, Math.max(1, Math.round(width / aspect)))
      if (
        (options.position && options.position !== 'attention' && options.position !== 'entropy') ||
        (width === region.width && height === region.height)
      ) {
        const position =
          options.position === 'attention' || options.position === 'entropy'
            ? 'center'
            : options.position
        region.x = positionOffset(width, region.width, position, true)
        region.y = positionOffset(height, region.height, position, false)
        return { region: sourceRect(region, width, height, orientation), empty: false }
      }
    } else if (meta.hasAlpha === false && options.threshold !== 255)
      return { region: { x: 0, y: 0, width: meta.width, height: meta.height }, empty: false }
    if (!codec.createDecoder) throw unsupportedOperation('Cropping requires a pixel decoder')
    const decoder = await codec.createDecoder(source, limits, {
      ...selection,
      tolerantDecoding: context.tolerantDecoding,
      alphaOutput: 'straight',
      preserveIcc: operations.some((op) => op.type === 'keepIcc'),
      ...(context.colorOutput && { colorOutput: context.colorOutput }),
      ...(context.hdrOutput && { hdrOutput: context.hdrOutput }),
      ...(crop && codec.format === 'jpeg' && { [plannedDecodeScale]: scaleFor }),
    })
    if (decoder.width !== meta.width || decoder.height !== meta.height)
      throw invalidInput('Image dimensions changed during crop planning')
    const scale =
      crop && codec.format === 'jpeg' && decoder.capabilities.scaledDecode
        ? scaleFor(width, height)
        : 1
    const sw = Math.ceil(meta.width / scale),
      sh = Math.ceil(meta.height / scale)
    const format = normalizedPixelFormat(decoder.pixelFormat)
    if (!isByteColorFormat(format))
      throw unsupportedOperation('Cropping requires interleaved pixels')
    const channels = pixelBytesPerPixel(format)
    const pixels = normalizePixelBlocks(
      decoder.decode({ ...selection, scaleDenominator: scale }),
      decoder.pixelFormat,
      signal ? { signal } : {},
    )
    const factor = Math.min(1, previewSide / Math.max(sw, sh))
    const pw = Math.max(1, Math.round(sw * factor)),
      ph = Math.max(1, Math.round(sh * factor))
    const preview = new Float64Array(crop ? pw * ph * 4 : 0)
    const xBins = new Uint8Array(crop ? sw : 0)
    if (crop) for (let x = 0; x < sw; x++) xBins[x] = Math.floor((x * pw) / sw)
    let left = sw,
      top = sh,
      right = 0,
      bottom = 0
    const threshold = crop ? 0 : (options.threshold ?? 0)
    for await (const block of orderedPixelBlocks(pixels, sw, sh, format, signal)) {
      try {
        for (let row = 0; row < block.height; row++) {
          const y = row + block.y
          let j = row * block.stride
          if (!crop) {
            for (let x = 0; x < sw; x++, j += channels) {
              if ((channels === 4 ? (block.data[j + 3] ?? 0) : 255) <= threshold) continue
              left = Math.min(left, x)
              right = Math.max(right, x + 1)
              top = Math.min(top, y)
              bottom = y + 1
            }
            continue
          }
          const base = Math.floor((y * ph) / sh) * pw
          for (let x = 0; x < sw; x++, j += channels) {
            const i = (base + (xBins[x] ?? 0)) * 4
            const alpha = channels === 4 ? (block.data[j + 3] ?? 0) / 255 : 1
            for (let c = 0; c < 3; c++)
              preview[i + c] =
                (preview[i + c] ?? 0) +
                128 +
                ((block.data[channels === 1 ? j : j + c] ?? 0) - 128) * alpha
            preview[i + 3] = (preview[i + 3] ?? 0) + 1
          }
        }
      } finally {
        block.release?.()
      }
    }
    throwIfAborted(signal)
    if (!crop) {
      const empty = right === 0
      return {
        region: empty
          ? { x: 0, y: 0, width: 1, height: 1 }
          : { x: left, y: top, width: right - left, height: bottom - top },
        empty,
      }
    }
    const dw = transpose ? ph : pw,
      dh = transpose ? pw : ph
    const oriented = new Float32Array(pw * ph * 3)
    for (let y = 0; y < dh; y++)
      for (let x = 0; x < dw; x++) {
        const sx =
          orientation === 2 || orientation === 3 || orientation === 6 || orientation === 7
            ? dw - 1 - x
            : x
        const sy =
          orientation === 3 || orientation === 4 || orientation === 7 || orientation === 8
            ? dh - 1 - y
            : y
        const index = (transpose ? sx * pw + sy : sy * pw + sx) * 4
        for (let c = 0; c < 3; c++)
          oriented[(y * dw + x) * 3 + c] = (preview[index + c] ?? 0) / (preview[index + 3] || 1)
      }
    const horizontal = region.width < width
    const score = options.position === 'entropy' ? entropyOffset : attentionOffset
    if (horizontal) region.x = score(oriented, dw, dh, true, region.width, width)
    else region.y = score(oriented, dw, dh, false, region.height, height)
    return { region: sourceRect(region, width, height, orientation), empty: false }
  })
}

export async function smartCrop<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: SmartCropOptions,
) {
  if (!options || !Number.isSafeInteger(options.width) || !Number.isSafeInteger(options.height))
    throw invalidInput('Provide both crop dimensions')
  const { width, height, position = 'attention' } = options
  const validated = createResizeOperation({
    width,
    height,
    ...(position !== 'attention' && position !== 'entropy' && { position }),
  })
  const { region } = await inspect(image, {
    width,
    height,
    position: validated.position ?? position,
    ...(options.signal && { signal: options.signal }),
  })
  return { region, image: image.crop(region).autoOrient().resize({ width, height, fit: 'fill' }) }
}

export async function trimTransparent<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: TrimOptions = {},
) {
  const { threshold = 0 } = options
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255)
    throw invalidInput('Alpha threshold must be an integer from 0 to 255')
  const { region, empty } = await inspect(image, {
    threshold,
    ...(options.signal && { signal: options.signal }),
  })
  return { region, empty, image: image.crop(region).autoOrient() }
}

export interface BackgroundTrimOptions extends AbortOptions {
  /** Omit to sample the top left pixel of the current image. */
  readonly background?: Background
  /** Inclusive tolerance in alpha and premultiplied color bytes. Default zero. */
  readonly threshold?: number
  /** Keep this many extra pixels on each edge, clipped to the canvas. */
  readonly padding?: number
  readonly preserve?: readonly ('top' | 'bottom' | 'left' | 'right')[]
}

/** Measure the current still pipeline and return a lazy crop in those coordinates.
 * An entirely matching image keeps its dimensions and sets empty to true. */
export async function trim<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<BackgroundTrimOptions> = {},
) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected trim options')
  const { background, threshold = 0, padding = 0, signal } = options
  const preserve = options.preserve ?? []
  if (
    !Array.isArray(preserve) ||
    preserve.length > 4 ||
    preserve.some((s) => !['top', 'bottom', 'left', 'right'].includes(s))
  )
    throw invalidInput('Invalid preserved edges')
  const sides = new Set(preserve)
  validBackground(background)
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255)
    throw invalidInput('Trim threshold must be an integer from 0 to 255')
  if (!Number.isSafeInteger(padding) || padding < 0)
    throw invalidInput('Expected a nonnegative integer padding')
  const color = background === undefined ? undefined : Uint8Array.from(parseBackground(background))
  let measured: { region: CropOptions; empty: boolean } | undefined
  await image[readPixels](
    signal ? { signal } : {},
    async (blocks, width, height, format, limits, _options, semantics, depths) => {
      if (
        !isByteColorFormat(format) ||
        depths?.some((d) => d !== 8) ||
        semantics?.alpha === 'premultiplied'
      )
        throw unsupportedOperation('Trim requires full-range gray8, rgb8 or straight rgba8 pixels')
      const step = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
      validateImageDimensions(width, height, 1, limits, step)
      const scan = trimScanner(width, height, step, threshold, padding, color)
      for await (const block of orderedPixelBlocks(blocks, width, height, format, signal)) {
        try {
          for (let y = 0; y < block.height; y++) {
            throwIfAborted(signal)
            scan.row(block.data, y * block.stride, y + block.y)
          }
        } finally {
          block.release?.()
        }
      }
      measured = scan.result()
      const r = measured.region
      if (sides.has('left')) {
        r.width += r.x
        r.x = 0
      }
      if (sides.has('top')) {
        r.height += r.y
        r.y = 0
      }
      if (sides.has('right')) r.width = width - r.x
      if (sides.has('bottom')) r.height = height - r.y
    },
  )
  if (!measured) throw invalidInput('Missing trim measurements')
  const { region, empty } = measured
  return { image: empty ? image : image.crop(region), region, empty }
}
