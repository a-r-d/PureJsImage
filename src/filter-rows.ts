import { unsupportedOperation } from './errors.ts'
import { rec709Luma } from './luma.ts'
import type { ImageFilter } from './pipeline.ts'
import type { PixelRowFilter } from './pixel.ts'

export type Channels = 1 | 3 | 4
type CreateFilter = (width: number, channels: Channels) => PixelRowFilter

// Each pipeline execution gets its own scratch space, even when a filter is reused.
export function rows(
  type: ImageFilter['type'],
  radius: number,
  create: CreateFilter,
  checkFormat?: ImageFilter['checkFormat'],
): ImageFilter {
  return Object.freeze<ImageFilter>({
    type,
    ...(checkFormat === requireAlpha && { requiresAlpha: true }),
    ...(checkFormat && { checkFormat }),
    render(width, height, _limits, format) {
      const channels = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
      return { top: 0, bottom: height, radius, filter: create(width, channels) }
    },
  })
}

export const requireAlpha: NonNullable<ImageFilter['checkFormat']> = (format) => {
  if (format !== 'rgba8') throw unsupportedOperation('This filter requires rgba8 pixels')
}

export const byte = (value: number) => Math.min(255, Math.max(0, Math.round(value)))

// Use the same bins when measuring and applying a threshold.
export const luma = (r: number, g: number, b: number) => Math.round(rec709Luma(r, g, b))

// Each table is private to the prepared filter. The caller can reuse the
// same immutable operation on multiple pipelines, including concurrently.
export function channelCurves(
  type: 'normalize' | 'adjust',
  red: Uint8Array,
  green = red,
  blue = red,
  alpha?: Uint8Array,
): ImageFilter {
  return rows(
    type,
    0,
    (width, channels) => {
      const stride = width * channels
      if (channels === 1 || (channels === 3 && red === green && red === blue)) {
        return (_rowAt, { data: source }, { data }, target) => {
          for (let p = 0; p < stride; p++) data[target + p] = Number(red[Number(source[p])])
        }
      }
      if (channels === 3) {
        return (_rowAt, { data: source }, { data }, target) => {
          for (let p = 0; p < stride; p += 3) {
            data[target + p] = Number(red[Number(source[p])])
            data[target + p + 1] = Number(green[Number(source[p + 1])])
            data[target + p + 2] = Number(blue[Number(source[p + 2])])
          }
        }
      }
      return (_rowAt, { data: source }, { data }, target) => {
        for (let p = 0; p < stride; p += 4) {
          data[target + p] = Number(red[Number(source[p])])
          data[target + p + 1] = Number(green[Number(source[p + 1])])
          data[target + p + 2] = Number(blue[Number(source[p + 2])])
          const a = Number(source[p + 3])
          data[target + p + 3] = alpha ? Number(alpha[a]) : a
        }
      }
    },
    alpha
      ? requireAlpha
      : red === green && red === blue
        ? undefined
        : (format) => {
            if (format === 'gray8')
              throw unsupportedOperation('Separate color curves require rgb8 or rgba8 pixels')
          },
  )
}
