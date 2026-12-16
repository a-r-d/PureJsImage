import { type AbortOptions, throwIfAborted } from './abort.ts'
import type { ImageCodec } from './codec.ts'
import type { ConvertiblePixelFormat } from './convert.ts'
import { invalidInput } from './errors.ts'
import {
  type ImageLimitOptions,
  type ImageLimits,
  validateImageDimensions,
  validateInputSize,
} from './limits.ts'
import { pixelStorage } from './pixel.ts'
import { littleEndian, swapSampleBytes } from './sample-bytes.ts'
import { MemorySource } from './source.ts'

export type RawData = Uint8Array | Uint8ClampedArray | Uint16Array | Float32Array

export interface RawInputOptions extends AbortOptions {
  readonly width: number
  readonly height: number
  readonly format: ConvertiblePixelFormat
  /** Distance in bytes between successive rows. Defaults to packed rows. */
  readonly stride?: number
  /** Borrowed samples must remain available and unchanged during execution. */
  readonly ownership?: 'copy' | 'borrow'
  readonly alpha?: 'straight' | 'premultiplied'
  readonly limits?: ImageLimitOptions
  /** See ImageOpenOptions.threads. Large effort-1 JPEG XL tiles can use up to
   * three extra workers, reserving 16 MiB each for lossy or 128 MiB each
   * for lossless output within maxWorkingBytes. */
  readonly threads?: number
}

const straighten = (data: Uint8Array): void => {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] ?? 0
    if (a === 255) continue
    for (let c = i; c < i + 3; c++) {
      data[c] = a === 0 ? 0 : Math.min(255, Math.round(((data[c] ?? 0) * 255) / a))
    }
  }
}

export const rawInput = (
  input: RawData,
  options: RawInputOptions,
  limits: ImageLimits,
  solid = false,
) => {
  const { width, height, format, ownership = 'copy', alpha } = options
  if (ownership !== 'copy' && ownership !== 'borrow')
    throw invalidInput('Invalid raw pixel ownership')
  if (
    alpha !== undefined &&
    !(
      alpha === 'straight' &&
      (format === 'rgba8' || format === 'rgba16' || format === 'rgbaf32')
    ) &&
    !(alpha === 'premultiplied' && format === 'rgba8')
  )
    throw invalidInput('Specify straight alpha for RGBA or premultiplied alpha for rgba8')
  if (
    !(
      ((format === 'gray8' || format === 'rgb8' || format === 'rgba8') &&
        (input instanceof Uint8Array || input instanceof Uint8ClampedArray)) ||
      ((format === 'gray16' || format === 'rgb16' || format === 'rgba16') &&
        input instanceof Uint16Array) ||
      ((format === 'grayf32' || format === 'rgbf32' || format === 'rgbaf32') &&
        input instanceof Float32Array)
    )
  )
    throw invalidInput('Raw pixel format and typed array must match')
  const { channels, bytesPerSample, sampleType } = pixelStorage(format)
  const bpp = channels * bytesPerSample
  validateImageDimensions(width, height, 1, limits, bpp)
  const rowBytes = width * bpp
  const { stride = rowBytes } = options
  if (!Number.isSafeInteger(stride) || stride < rowBytes || stride % bytesPerSample !== 0)
    throw invalidInput('Raw stride must fit one row and align to whole samples')
  const span = solid ? bpp : (height - 1) * stride + rowBytes
  validateInputSize(span, limits)
  if (input.byteLength < span) throw invalidInput('Raw input does not contain all pixel rows')
  const view = new Uint8Array(input.buffer, input.byteOffset, span)
  const pitch = ownership === 'copy' ? rowBytes : stride
  let bytes = view
  if (!solid && ownership === 'copy') {
    bytes = new Uint8Array(rowBytes * height)
    if (stride === rowBytes) bytes.set(view)
    else
      for (let y = 0; y < height; y++)
        bytes.set(view.subarray(y * stride, y * stride + rowBytes), y * rowBytes)
  }
  const mimeType = 'application/octet-stream'
  const codec: ImageCodec = {
    format: 'raw',
    minimumBytes: 0,
    mimeTypes: [mimeType],
    detect: () => false,
    async metadata() {
      return {
        width,
        height,
        format: 'raw',
        mimeType,
        hasAlpha: channels === 4,
        channels,
        bitDepth: bytesPerSample * 8,
        sampleFormat: sampleType,
      }
    },
    async createDecoder(source) {
      if (bytes.byteLength < source.size) throw invalidInput('Borrowed raw buffer is unavailable')
      return {
        width,
        height,
        pixelFormat: format,
        capabilities: {
          sequential: true,
          regionDecode: true,
          scaledDecode: false,
          progressive: false,
        },
        async *decode({ x = 0, y = 0, width: w = width, height: h = height, signal } = {}) {
          const length = w * bpp
          // A generated canvas owns a single pixel. Repeat a bounded band of
          // that pixel for the selected rectangle, independent of canvas height.
          if (solid) {
            const rows = Math.min(h, Math.max(1, Math.floor(65536 / length)))
            const data = new Uint8Array(rows * length)
            data.set(bytes)
            const pixels = new Uint32Array(data.buffer)
            pixels.fill(pixels[0] ?? 0)
            for (let row = 0; row < h; row += rows) {
              throwIfAborted(signal)
              const count = Math.min(rows, h - row)
              yield {
                x: 0,
                y: row,
                width: w,
                height: count,
                stride: length,
                format,
                data: count === rows ? data : data.subarray(0, count * length),
              }
            }
            return
          }
          const convert = (littleEndian && bytesPerSample > 1) || alpha === 'premultiplied'
          for (let row = 0; row < h; row += 16) {
            throwIfAborted(signal)
            const rows = Math.min(16, h - row)
            const count = (rows - 1) * pitch + length
            const start = (y + row) * pitch + x * bpp
            const chunk = await source.read(start, count)
            if (chunk.byteLength !== count) throw invalidInput('Borrowed raw buffer is unavailable')
            let data = chunk
            if (convert) {
              data = new Uint8Array(rows * length)
              for (let i = 0; i < rows; i++)
                data.set(chunk.subarray(i * pitch, i * pitch + length), i * length)
              swapSampleBytes(data, bytesPerSample)
              if (alpha === 'premultiplied') straighten(data)
            }
            yield {
              x: 0,
              y: row,
              width: w,
              height: rows,
              stride: convert ? length : pitch,
              format,
              data,
            }
          }
        },
      }
    },
  }
  return { source: new MemorySource(bytes), codec }
}
