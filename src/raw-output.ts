import type { AbortOptions } from './abort.ts'
import type { PixelColorSemantics } from './color.ts'
import {
  convertedPixelColorSemantics,
  convertPixelBlocks,
  isConvertiblePixelFormat,
} from './convert.ts'
import { invalidInput, unsupportedOperation } from './errors.ts'
import { type ImageLimits, validateImageDimensions } from './limits.ts'
import { orderedPixelBlocks, type PixelBlock, type PixelFormat, pixelStorage } from './pixel.ts'
import { swapSampleBytes } from './sample-bytes.ts'

export type RawPixels = {
  readonly width: number
  readonly height: number
  readonly stride: number
  readonly alpha: 'none' | 'straight' | 'premultiplied' | 'unspecified'
  readonly colorSemantics?: PixelColorSemantics
  readonly sampleBitDepths?: readonly number[]
} & (
  | { readonly format: 'gray8' | 'rgb8' | 'rgba8'; readonly data: Uint8Array<ArrayBuffer> }
  | { readonly format: 'gray16' | 'rgb16' | 'rgba16'; readonly data: Uint16Array<ArrayBuffer> }
  | { readonly format: 'grayf32' | 'rgbf32' | 'rgbaf32'; readonly data: Float32Array<ArrayBuffer> }
)

export class RawOutput {
  result?: RawPixels
  readonly format: 'rgba8' | undefined

  constructor(format?: 'rgba8', consume?: RawOutput['collect']) {
    this.format = format
    if (consume) this.collect = consume
  }

  async collect(
    blocks: AsyncIterable<PixelBlock>,
    width: number,
    height: number,
    format: PixelFormat,
    limits: ImageLimits,
    options: AbortOptions,
    colorSemantics?: PixelColorSemantics,
    sampleBitDepths?: readonly number[],
  ) {
    if (!isConvertiblePixelFormat(format))
      throw unsupportedOperation('Use an explicit pixel conversion before raw output')
    if (this.format === 'rgba8' && format !== 'rgba8') {
      if (format.endsWith('f32'))
        throw invalidInput('Use convertPixelFormat with a range for float input')
      const hasAlpha = pixelStorage(format).channels === 4
      blocks = convertPixelBlocks(
        blocks,
        format,
        { format: 'rgba8', ...(!hasAlpha && { alpha: 1 }) },
        options,
        sampleBitDepths,
        (format === 'gray8' || format === 'rgb8') &&
          (sampleBitDepths === undefined || sampleBitDepths.every((depth) => depth === 8)),
      )
      format = 'rgba8'
      sampleBitDepths = undefined
      colorSemantics = convertedPixelColorSemantics(colorSemantics, format)
    }
    const { channels, bytesPerSample } = pixelStorage(format)
    const bpp = channels * bytesPerSample
    validateImageDimensions(width, height, 1, limits, bpp)
    const stride = width * bpp
    const data = new Uint8Array(stride * height)
    for await (const block of orderedPixelBlocks(blocks, width, height, format, options.signal)) {
      try {
        if (block.stride === stride)
          data.set(block.data.subarray(0, block.height * stride), block.y * stride)
        else
          for (let y = 0; y < block.height; y++)
            data.set(
              block.data.subarray(y * block.stride, y * block.stride + stride),
              (block.y + y) * stride,
            )
      } finally {
        block.release?.()
      }
    }
    const alpha: RawPixels['alpha'] =
      colorSemantics?.alpha ?? (channels === 4 ? 'straight' : 'none')
    const info = {
      width,
      height,
      stride,
      alpha,
      ...(colorSemantics && { colorSemantics }),
      ...(sampleBitDepths && { sampleBitDepths }),
    }
    swapSampleBytes(data, bytesPerSample)
    if (format === 'gray8' || format === 'rgb8' || format === 'rgba8')
      this.result = { ...info, format, data }
    else if (format === 'gray16' || format === 'rgb16' || format === 'rgba16')
      this.result = { ...info, format, data: new Uint16Array(data.buffer) }
    else if (format === 'grayf32' || format === 'rgbf32' || format === 'rgbaf32')
      this.result = { ...info, format, data: new Float32Array(data.buffer) }
  }
}
