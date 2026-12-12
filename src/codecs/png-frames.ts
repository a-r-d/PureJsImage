import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateAnimationPixels,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import type { ImageRuntime } from '../runtime.ts'
import { createPngAnimationEncoder } from './png-animation-encode.ts'

export interface PngAnimationInputFrame {
  /** Full, tightly packed RGBA8 canvas, including transparent pixels. */
  readonly data: Uint8Array | Uint8ClampedArray
  readonly durationMs: number
}

export interface EncodePngAnimationOptions {
  readonly width: number
  readonly height: number
  /** The acTL header must precede all frames. */
  readonly frameCount: number
  /** Total plays, including the first. Zero (default) repeats forever. */
  readonly loop?: number
  /** maxPixels applies per canvas. maxAnimationPixels and maxFrames limit the sequence. */
  readonly limits?: ImageLimitOptions
  readonly signal?: AbortSignal
}

export const pngAnimationEncoder = (runtime: ImageRuntime) =>
  async function* encodePngAnimation(
    frames: AsyncIterable<PngAnimationInputFrame> | Iterable<PngAnimationInputFrame>,
    options: EncodePngAnimationOptions,
  ): AsyncGenerator<Uint8Array> {
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw invalidInput('Expected APNG options')
    if (
      !frames ||
      (typeof frames !== 'object' && typeof frames !== 'function') ||
      (!(Symbol.iterator in frames) && !(Symbol.asyncIterator in frames))
    )
      throw invalidInput('Expected an iterable of APNG frames')
    const { width, height, frameCount, signal, loop = 0 } = options
    throwIfAborted(signal)
    const limits = resolveLimits(options.limits)
    validateImageDimensions(width, height, frameCount, limits)
    validateAnimationPixels(width, height, frameCount, limits)
    const stride = width * 4
    const bytes = stride * height
    validateInputSize(bytes, limits)

    // Queue only the current frame's compressed chunks. The encoder can reuse
    // the underlying buffers as soon as each sink write completes.
    const chunks: Uint8Array[] = []
    const encoder = await createPngAnimationEncoder(
      {
        async write(chunk) {
          if (chunk.byteLength) chunks.push(Uint8Array.from(chunk))
        },
      },
      {
        width,
        height,
        frameCount,
        loop,
        loopIncludesFirstPlay: true,
        pixelFormat: 'rgba8',
        options: {},
        runtime,
        limits,
        ...(signal && { signal }),
      },
    )
    try {
      for await (const frame of frames) {
        throwIfAborted(signal)
        const data = frame?.data
        if (
          !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
          data.byteLength !== bytes
        )
          throw invalidInput(`APNG frame must hold ${bytes} RGBA8 bytes`)
        const writer = await encoder.frame({ durationMs: frame.durationMs })
        await writer.write({
          x: 0,
          y: 0,
          width,
          height,
          stride,
          format: 'rgba8',
          data: new Uint8Array(data.buffer, data.byteOffset, bytes),
        })
        await writer.finish()
        for (const chunk of chunks) {
          throwIfAborted(signal)
          yield chunk
        }
        chunks.length = 0
        throwIfAborted(signal)
      }
      throwIfAborted(signal)
      await encoder.finish()
      for (const chunk of chunks) {
        throwIfAborted(signal)
        yield chunk
      }
    } catch (error) {
      await encoder.abort?.(error)
      throw error
    }
  }
