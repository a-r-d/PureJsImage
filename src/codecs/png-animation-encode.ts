import { throwIfAborted } from '../abort.ts'
import type { AnimationEncodeRequest, ImageAnimationEncoder } from '../codec.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../limits.ts'
import type { ImageSink } from '../sink.ts'
import { bytesPerPixel, scanlineBlockRows } from './png-common.ts'
import {
  nativePngColorSignal,
  PngEncoder,
  writeChunk,
  writeHeader,
  writePalette,
} from './png-encode.ts'
import { encoderOptions } from './png-options.ts'
import { collectIndexed, type Palette } from './png-quantize.ts'
import { animationPlayCount } from './rgba-frame.ts'

// APNG uses a fraction of a second with two unsigned 16-bit fields.
// Keep common millisecond delays and exact source fractions, including 1/3 s.
const writeDelay = (view: DataView, ms: number) => {
  if (!Number.isFinite(ms) || ms < 0 || ms > 65535000)
    throw invalidInput('Invalid APNG frame delay')
  let numerator = 0
  let denominator = 1
  let error = Infinity
  if (Number.isInteger(ms) && ms <= 65535) {
    numerator = ms
    denominator = 1000
  } else {
    for (let d = 1; d <= 65535; d++) {
      const n = Math.round((ms * d) / 1000)
      if (n > 65535) break
      const delta = Math.abs((1000 * n) / d - ms)
      if (delta < error) {
        numerator = n
        denominator = d
        error = delta
        if (!delta) break
      }
    }
  }
  view.setUint16(20, numerator)
  view.setUint16(22, denominator)
}

export const createPngAnimationEncoder = async (
  sink: Pick<ImageSink, 'write'>,
  request: AnimationEncodeRequest,
  indexed?: Palette,
): Promise<ImageAnimationEncoder> => {
  const { width, height, pixelFormat, frameCount, runtime, signal } = request
  if (!runtime) throw unsupportedOperation('APNG requires a compression provider')
  if (frameCount === undefined || frameCount > 0x7fff_ffff)
    throw invalidInput('APNG needs a known frame count')
  const { level, quantize, optimize } = encoderOptions(request.options)
  if (optimize) throw unsupportedOperation('PNG optimize requires a still image')
  const bpp = bytesPerPixel(pixelFormat)
  const depth = pixelFormat.endsWith('16') ? 16 : 8
  const color = pixelFormat.startsWith('gray') ? 0 : pixelFormat.startsWith('rgba') ? 6 : 2
  validateImageDimensions(width, height, frameCount, request.limits ?? defaultImageLimits, bpp)
  const plays = animationPlayCount(request)
  if (plays > 0x7fff_ffff) throw invalidInput('Invalid APNG play count')
  throwIfAborted(signal)
  if (quantize)
    return collectIndexed(
      request,
      frameCount,
      quantize,
      (colors) =>
        createPngAnimationEncoder(
          sink,
          { ...request, pixelFormat: 'gray8', options: { compressionLevel: level } },
          colors,
        ),
      true,
    )
  const stride = width * bpp
  const canvas = new Uint8Array(stride * height)
  const colorSignal = nativePngColorSignal(request.colorSemantics)
  await writeHeader(
    sink,
    width,
    height,
    depth,
    indexed ? 3 : color,
    colorSignal ? [colorSignal] : [],
  )
  if (indexed) await writePalette(sink, indexed)
  const control = new Uint8Array(8)
  const view = new DataView(control.buffer)
  view.setUint32(0, frameCount)
  view.setUint32(4, plays)
  await writeChunk(sink, 'acTL', control)

  let sequence = 0
  let count = 0
  let active = false
  let finished = false
  return {
    async frame({ durationMs }) {
      throwIfAborted(signal)
      if (finished || active || count >= frameCount) throw invalidInput('Unexpected APNG frame')
      active = true
      const first = count === 0
      let left = first ? 0 : width
      let top = first ? 0 : height
      let right = first ? width : 0
      let bottom = first ? height : 0
      let y = 0
      let closed = false
      const header = new Uint8Array(26)
      const fields = new DataView(header.buffer)
      writeDelay(fields, durationMs)
      return {
        async write(block) {
          throwIfAborted(signal)
          if (
            closed ||
            finished ||
            block.format !== pixelFormat ||
            block.x !== 0 ||
            block.width !== width ||
            block.y !== y ||
            !Number.isSafeInteger(block.height) ||
            block.height < 1 ||
            y + block.height > height ||
            !Number.isSafeInteger(block.stride) ||
            block.stride < stride ||
            block.data.length < (block.height - 1) * block.stride + stride
          )
            throw invalidInput('APNG requires complete, ordered pixel rows')
          // Compare before replacing each row. The same canvas holds the new frame.
          for (let row = 0; row < block.height; row++, y++) {
            const start = row * block.stride
            const offset = y * stride
            if (!first) {
              let lo = 0
              while (lo < stride && block.data[start + lo] === canvas[offset + lo]) lo++
              if (lo === stride) continue
              let hi = stride - 1
              while (hi > lo && block.data[start + hi] === canvas[offset + hi]) hi--
              left = Math.min(left, Math.floor(lo / bpp))
              right = Math.max(right, Math.floor(hi / bpp) + 1)
              top = Math.min(top, y)
              bottom = y + 1
            }
            canvas.set(block.data.subarray(start, start + stride), offset)
          }
        },
        async finish() {
          if (closed || finished || y !== height) throw invalidInput('Incomplete APNG frame')
          closed = true
          throwIfAborted(signal)
          // Repeating a single unchanged pixel retains a duplicate frame's delay.
          if (right === 0) {
            left = top = 0
            right = bottom = 1
          }
          const w = right - left
          const h = bottom - top
          fields.setUint32(0, sequence++)
          fields.setUint32(4, w)
          fields.setUint32(8, h)
          fields.setUint32(12, left)
          fields.setUint32(16, top)
          // NONE disposal, SOURCE blend. This also replaces newly transparent pixels.
          await writeChunk(sink, 'fcTL', header)
          const deflater = runtime.createDeflateEncoder(
            { level, strategy: 'default' },
            async (data) => {
              if (first) return writeChunk(sink, 'IDAT', data)
              await writeChunk(sink, 'fdAT', data, sequence++)
            },
          )
          const encoder = new PngEncoder(
            undefined,
            deflater,
            w,
            h,
            pixelFormat,
            !indexed && level !== 0,
            undefined,
          )
          try {
            for (let row = 0; row < h; row += scanlineBlockRows) {
              throwIfAborted(signal)
              const rows = Math.min(scanlineBlockRows, h - row)
              const start = (top + row) * stride + left * bpp
              await encoder.write({
                x: 0,
                y: row,
                width: w,
                height: rows,
                stride,
                format: pixelFormat,
                data: canvas.subarray(start, start + (rows - 1) * stride + w * bpp),
              })
            }
            await encoder.finish()
          } catch (error) {
            await encoder.abort(error)
            throw error
          }
          count++
          active = false
        },
      }
    },
    async finish() {
      if (finished || active || count !== frameCount)
        throw invalidInput('Incomplete APNG animation')
      finished = true
      await writeChunk(sink, 'IEND', new Uint8Array())
    },
    async abort() {
      finished = true
    },
  }
}
