import { throwIfAborted } from './abort.ts'
import type { ImageLibrary } from './browser.ts'
import { ImageError, invalidInput, unsupportedOperation } from './errors.ts'
import { resolveLimits, validateImageDimensions, validateInputSize } from './limits.ts'
import type { RawInputOptions } from './raw-input.ts'
import type { RawPixels } from './raw-output.ts'

export type BrowserPixelOptions = Pick<
  RawInputOptions,
  'limits' | 'signal' | 'ownership' | 'threads'
>

export const browserPixels = (
  library: Pick<ImageLibrary, 'fromRaw'>,
): Pick<ImageLibrary, 'fromCanvas' | 'fromImageData'> => {
  const fromImageData = (input: ImageData, options: BrowserPixelOptions = {}) => {
    if (!input || !(input.data instanceof Uint8ClampedArray))
      throw invalidInput('Expected 8-bit ImageData')
    if (input.colorSpace && input.colorSpace !== 'srgb')
      throw unsupportedOperation('Convert ImageData to sRGB first')
    return library.fromRaw(input.data, {
      ...options,
      width: input.width,
      height: input.height,
      format: 'rgba8',
      alpha: 'straight',
    })
  }
  return {
    fromImageData,
    fromCanvas(canvas, options = {}) {
      throwIfAborted(options.signal)
      if (!canvas || typeof canvas.getContext !== 'function')
        throw invalidInput('Expected a canvas')
      const { width, height } = canvas
      const limits = resolveLimits(options.limits)
      validateImageDimensions(width, height, 1, limits)
      validateInputSize(width * height * 4, limits)
      let snapshot: ImageData
      try {
        const context = canvas.getContext('2d')
        if (!context) throw unsupportedOperation('Expected a 2D canvas')
        snapshot = context.getImageData(0, 0, width, height, { colorSpace: 'srgb' })
      } catch (cause) {
        if (cause instanceof ImageError) throw cause
        throw new ImageError(
          'UNSUPPORTED_OPERATION',
          'Could not read Canvas pixels. Check cross-origin permissions.',
          { cause },
        )
      }
      return fromImageData(snapshot, { ...options, ownership: 'borrow' })
    },
  }
}

export const imageDataFromPixels = (pixels: RawPixels): ImageData => {
  if (typeof ImageData === 'undefined') throw unsupportedOperation('ImageData is unavailable')
  const color = pixels.colorSemantics
  if (
    pixels.format !== 'rgba8' ||
    pixels.alpha !== 'straight' ||
    (color &&
      ((color.primaries !== 'srgb' && color.primaries !== 'unspecified') ||
        (color.transfer.kind !== 'srgb' && color.transfer.kind !== 'unspecified') ||
        color.range === 'limited'))
  )
    throw unsupportedOperation('ImageData requires straight sRGB pixels')
  return new ImageData(new Uint8ClampedArray(pixels.data.buffer), pixels.width, pixels.height)
}
