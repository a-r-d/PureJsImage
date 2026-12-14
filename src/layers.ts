import { blendRow, compositeBounds } from './composite.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import type { Image } from './image-core.ts'
import {
  type CompositeLayer,
  type CompositeOptions,
  compositePlacement,
  type PreparedLayer,
  prepareOverlay,
  type RowFilterPlan,
} from './pipeline.ts'
import { type PixelFormat, pixelStorage } from './pixel.ts'
import type { RawPixels } from './raw-output.ts'
import { snapshot } from './rgba-rows.ts'

export type PorterDuff =
  | 'clear'
  | 'source'
  | 'over'
  | 'in'
  | 'out'
  | 'atop'
  | 'dest'
  | 'dest-over'
  | 'dest-in'
  | 'dest-out'
  | 'dest-atop'
  | 'xor'
  | 'add'

export interface Layer extends CompositeOptions {
  readonly input: RawPixels | CompositeLayer
  /** Repeat the raw image from the selected origin in both directions. */
  readonly tile?: boolean
  /** Porter-Duff operations act on the entire RGBA canvas, including outside the overlay. */
  readonly operation?: PorterDuff
}

function compositePixel(
  dst: Uint8Array,
  d: number,
  source: Uint8Array,
  s: number,
  channels: number,
  opacity: number,
  op: PorterDuff,
) {
  const a = ((s < 0 ? 0 : channels === 4 ? Number(source[s + 3]) : 255) * opacity) / 255
  const b = Number(dst[d + 3]) / 255
  let src = a,
    base = b
  switch (op) {
    case 'clear':
      src = base = 0
      break
    case 'source':
      base = 0
      break
    case 'over':
      base *= 1 - a
      break
    case 'in':
      src *= b
      base = 0
      break
    case 'out':
      src *= 1 - b
      base = 0
      break
    case 'atop':
      src *= b
      base *= 1 - a
      break
    case 'dest':
      return
    case 'dest-over':
      src *= 1 - b
      break
    case 'dest-in':
      src = 0
      base *= a
      break
    case 'dest-out':
      src = 0
      base *= 1 - a
      break
    case 'dest-atop':
      src *= 1 - b
      base *= a
      break
    case 'xor':
      src *= 1 - b
      base *= 1 - a
      break
    case 'add':
      break
  }
  const coverage = Math.min(1, src + base)
  for (let k = 0; k < 3; k++) {
    const value = src ? Number(source[s + (channels === 1 ? 0 : k)]) * src : 0
    dst[d + k] = coverage
      ? Math.min(255, Math.round((value + Number(dst[d + k]) * base) / coverage))
      : 0
  }
  dst[d + 3] = Math.round(coverage * 255)
}

function rawPlan(
  pixels: ReturnType<typeof snapshot>,
  options: CompositeOptions,
  tile: boolean,
  operation?: PorterDuff,
): PreparedLayer {
  const placement = compositePlacement(options, 'northwest')
  const { opacity, blend } = placement
  if (
    operation !== undefined &&
    (blend ||
      ![
        'clear',
        'source',
        'over',
        'in',
        'out',
        'atop',
        'dest',
        'dest-over',
        'dest-in',
        'dest-out',
        'dest-atop',
        'xor',
        'add',
      ].includes(operation))
  )
    throw invalidInput('Invalid layer operation or conflicting blend')
  const { bytes, w, h, channels, pitch } = pixels
  const mix = blend ?? blendRow
  return {
    type: 'composite',
    checkFormat(format) {
      if (operation && format !== 'rgba8')
        throw unsupportedOperation('Porter-Duff operations require straight rgba8')
    },
    render(width, height, _limits, format) {
      const { left, top, x0, x1, y0, y1 } = compositeBounds(placement, width, height, w, h)
      if (!tile && !operation && (x1 <= x0 || y1 <= y0 || !opacity)) return undefined
      const count = pixelStorage(format).channels
      const stride = width * count
      const repeat = tile ? new Uint8Array(width * channels) : undefined
      const first = ((-left % w) + w) % w
      const full = !!operation || tile
      return {
        top: full ? 0 : y0,
        bottom: full ? height : y1,
        filter(_rows, center, { data }, offset, y) {
          data.set(center.data.subarray(0, stride), offset)
          const dy = tile ? (((y - (top % h)) % h) + h) % h : y - top
          if (repeat) {
            const start = dy * pitch + first * channels
            const n = Math.min(repeat.length, pitch - first * channels)
            repeat.set(bytes.subarray(start, start + n))
            if (n < repeat.length)
              repeat.set(
                bytes.subarray(
                  dy * pitch,
                  dy * pitch + Math.min(first * channels, repeat.length - n),
                ),
                n,
              )
            for (let i = pitch; i < repeat.length; i *= 2)
              repeat.copyWithin(i, 0, Math.min(i, repeat.length - i))
          }
          if (operation) {
            for (let x = 0; x < width; x++) {
              const s = repeat
                ? x * channels
                : y < y0 || y >= y1 || x < x0 || x >= x1
                  ? -1
                  : dy * pitch + (x - left) * channels
              compositePixel(data, offset + x * 4, repeat ?? bytes, s, channels, opacity, operation)
            }
          } else if (repeat) mix(data, offset, repeat, opacity, count, channels)
          else if (y >= y0 && y < y1) {
            const start = dy * pitch + (x0 - left) * channels
            mix(
              data,
              offset + x0 * count,
              bytes.subarray(start, start + (x1 - x0) * channels),
              opacity,
              count,
              channels,
            )
          }
        },
      }
    },
  }
}

/** Prepare a stack once and apply it in painter's order in a single pass over base rows. */
export function layers(items: readonly Layer[]): CompositeLayer {
  if (!Array.isArray(items) || !items.length || items.length > 256)
    throw invalidInput('Expected 1 to 256 layers')
  return {
    [prepareOverlay](opts, limits) {
      if (Object.keys(opts).length) throw invalidInput('Place each layer individually')
      let retained = 0
      const prepared = items.map((item: Layer) => {
        const { input, tile = false, operation, ...options } = item
        if (!input || typeof input !== 'object' || typeof tile !== 'boolean')
          throw invalidInput('Invalid layer')
        if (prepareOverlay in input) {
          if (tile || operation !== undefined)
            throw invalidInput('Tiling and Porter-Duff require raw pixels')
          return input[prepareOverlay](options, limits)
        }
        const pixels = snapshot(input, limits)
        retained += pixels.bytes.length
        if (retained > limits.maxDecodedBytes)
          throw limitExceeded('Layer stack exceeds maxDecodedBytes')
        return rawPlan(pixels, options, tile, operation)
      })
      return {
        type: 'composite',
        checkFormat(format) {
          for (const layer of prepared) layer.checkFormat?.(format)
        },
        render(width, height, limits, format) {
          const plans: RowFilterPlan[] = []
          let top = height,
            bottom = 0
          for (const layer of prepared) {
            const plan = layer.render(width, height, limits, format)
            if (!plan) continue
            if (plan.radius)
              throw unsupportedOperation('Apply neighborhood effects separately from a layer stack')
            top = Math.min(top, plan.top)
            bottom = Math.max(bottom, plan.bottom)
            plans.push(plan)
          }
          if (!plans.length) return undefined
          if (plans.length === 1) return plans[0]
          const data = new Uint8Array(width * pixelStorage(format).channels)
          const work = { data, view: new DataView(data.buffer) }
          return {
            top,
            bottom,
            filter(rows, center, out, offset, y) {
              data.set(center.data.subarray(0, data.length))
              for (const plan of plans)
                if (y >= plan.top && y < plan.bottom) plan.filter(rows, work, work, 0, y)
              out.data.set(data, offset)
            },
          }
        },
      }
    },
  }
}

type Channel = 'red' | 'green' | 'blue' | 'alpha'
/** Replace one byte channel with an equally sized grayscale plane. */
export function replaceChannel(channel: Channel, plane: RawPixels): CompositeLayer {
  const index = ['red', 'green', 'blue', 'alpha'].indexOf(channel)
  if (index < 0 || plane?.format !== 'gray8')
    throw invalidInput('Expected a channel and a gray8 plane')
  return {
    [prepareOverlay](opts, limits) {
      if (Object.keys(opts).length) throw invalidInput('Channel planes have no placement options')
      const { bytes, w, h } = snapshot(plane, limits)
      return {
        type: 'composite',
        checkFormat(format: PixelFormat) {
          if (pixelStorage(format).channels <= index)
            throw unsupportedOperation('Missing target channel')
        },
        render(width, height, _limits, format) {
          if (w !== width || h !== height) throw invalidInput('Channel dimensions must match')
          const channels = pixelStorage(format).channels
          return {
            top: 0,
            bottom: height,
            filter(_rows, center, { data }, offset, y) {
              data.set(center.data, offset)
              for (let x = 0; x < width; x++)
                data[offset + x * channels + index] = Number(bytes[y * w + x])
            },
          }
        },
      }
    },
  }
}

/** Add or replace alpha, or combine a gray red channel with green, blue and optional alpha. */
export function joinChannel<I, O extends Uint8Array>(
  image: Image<I, O>,
  planes: RawPixels | readonly [RawPixels, RawPixels, RawPixels?],
): Image<I, O> {
  if ('format' in planes) return image.ensureAlpha().composite(replaceChannel('alpha', planes))
  const [green, blue, alpha] = planes
  const rgb = alpha ? image.ensureAlpha() : image.removeAlpha()
  const items: Layer[] = [
    { input: replaceChannel('green', green) },
    { input: replaceChannel('blue', blue) },
  ]
  if (alpha) items.push({ input: replaceChannel('alpha', alpha) })
  return rgb.composite(layers(items))
}
