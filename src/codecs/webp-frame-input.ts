import { throwIfAborted } from '../abort.ts'
import type { DecodeRequest, ImageDecoder } from '../codec.ts'
import { invalidInput, truncatedInput, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import type { PixelBlock } from '../pixel.ts'
import { canvasBlocks, canvasRegion } from './rgba-frame.ts'
import {
  createWebpBitstreamDecoder,
  type ParsedWebp,
  type WebpAcceleration,
  type WebpChunk,
} from './webp-input.ts'

export interface WebpFrameDescriptor {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly durationMs: number
  /** Alpha-blend over the canvas; otherwise the frame replaces its rectangle. */
  readonly blend: boolean
  /** Clear the rectangle to transparent before the next frame. */
  readonly dispose: boolean
  readonly image: WebpChunk
  readonly alpha: WebpChunk | undefined
}

const uint24 = (data: Uint8Array, offset: number): number =>
  (data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8) | ((data[offset + 2] ?? 0) << 16)

const chunkType = (data: Uint8Array, offset: number): string =>
  String.fromCharCode(
    data[offset] ?? 0,
    data[offset + 1] ?? 0,
    data[offset + 2] ?? 0,
    data[offset + 3] ?? 0,
  )

/** Reads every ANMF frame header and finds each frame's bitstream chunks. */
export const webpFrames = (data: Uint8Array, parsed: ParsedWebp): WebpFrameDescriptor[] => {
  const frames: WebpFrameDescriptor[] = []
  for (const chunk of parsed.frameChunks) {
    if (chunk.length < 16) throw truncatedInput('WebP ANMF chunk is truncated')
    const base = chunk.offset
    const left = uint24(data, base) * 2
    const top = uint24(data, base + 3) * 2
    const width = uint24(data, base + 6) + 1
    const height = uint24(data, base + 9) + 1
    const flags = data[base + 15] ?? 0
    if (left + width > parsed.width || top + height > parsed.height) {
      throw invalidInput(
        `WebP frame ${left},${top} ${width}x${height} exceeds ${parsed.width}x${parsed.height}`,
      )
    }
    let image: WebpChunk | undefined
    let alpha: WebpChunk | undefined
    let offset = base + 16
    const end = base + chunk.length
    while (offset < end) {
      if (offset + 8 > end) throw truncatedInput('WebP frame chunk header is truncated')
      const type = chunkType(data, offset)
      const length =
        ((data[offset + 4] ?? 0) |
          ((data[offset + 5] ?? 0) << 8) |
          ((data[offset + 6] ?? 0) << 16) |
          ((data[offset + 7] ?? 0) << 24)) >>>
        0
      const payload = offset + 8
      if (payload + length > end) throw truncatedInput(`WebP frame ${type} chunk is truncated`)
      if (type === 'ALPH') {
        if (alpha || image) throw invalidInput('WebP frame alpha chunk is duplicated or late')
        alpha = { type, offset: payload, length }
      } else if (type === 'VP8 ' || type === 'VP8L') {
        if (image) throw invalidInput('WebP frame contains multiple bitstreams')
        image = { type, offset: payload, length }
      }
      offset = payload + length + (length & 1)
    }
    if (!image) throw invalidInput('WebP frame bitstream is missing')
    if (alpha && image.type !== 'VP8 ') throw invalidInput('WebP frame alpha needs a VP8 bitstream')
    frames.push({
      left,
      top,
      width,
      height,
      durationMs: uint24(data, base + 12),
      blend: (flags & 2) === 0,
      dispose: (flags & 1) === 1,
      image,
      alpha,
    })
  }
  if (frames.length === 0) throw invalidInput('Animated WebP contains no frames')
  return frames
}

/** Composites frames in order on one RGBA8 canvas, applying each frame's disposal. */
export class WebpCompositor {
  readonly #data: Uint8Array
  readonly #width: number
  readonly #frames: readonly WebpFrameDescriptor[]
  readonly #limits: ImageLimits
  readonly #accelerations: readonly WebpAcceleration[] | undefined
  readonly canvas: Uint8Array
  #next = 0
  #pendingDisposal: WebpFrameDescriptor | undefined

  constructor(
    data: Uint8Array,
    width: number,
    height: number,
    frames: readonly WebpFrameDescriptor[],
    limits: ImageLimits,
    accelerations?: readonly WebpAcceleration[],
  ) {
    this.#data = data
    this.#width = width
    this.#frames = frames
    this.#limits = limits
    this.#accelerations = accelerations
    this.canvas = new Uint8Array(width * height * 4)
  }

  get nextFrame(): number {
    return this.#next
  }

  /** Starts at the last frame up to `frame` that replaces the whole canvas without blending. */
  skipTo(frame: number, height: number): void {
    for (let index = frame; index > this.#next; index -= 1) {
      const candidate = this.#frames[index]
      if (
        candidate &&
        !candidate.blend &&
        candidate.left === 0 &&
        candidate.top === 0 &&
        candidate.width === this.#width &&
        candidate.height === height
      ) {
        this.#next = index
        this.#pendingDisposal = undefined
        return
      }
    }
  }

  async drawNext(signal?: AbortSignal): Promise<WebpFrameDescriptor> {
    const frame = this.#frames[this.#next]
    if (!frame) throw invalidInput('WebP has no more frames')
    const canvas = this.canvas
    const canvasWidth = this.#width
    const owed = this.#pendingDisposal
    if (owed?.dispose === true) {
      for (let y = 0; y < owed.height; y += 1) {
        const start = ((owed.top + y) * canvasWidth + owed.left) * 4
        canvas.fill(0, start, start + owed.width * 4)
      }
    }
    const decoder = await createWebpBitstreamDecoder(
      this.#data,
      frame.image,
      frame.alpha,
      this.#limits,
      this.#accelerations,
    )
    if (decoder.width !== frame.width || decoder.height !== frame.height) {
      throw invalidInput('WebP frame and bitstream dimensions do not match')
    }
    const rowBytes = frame.width * 4
    for await (const block of decoder.decode()) {
      throwIfAborted(signal)
      const data = block.data
      for (let row = 0; row < block.height; row += 1) {
        const source = row * block.stride
        let target = ((frame.top + block.y + row) * canvasWidth + frame.left) * 4
        if (!frame.blend) {
          canvas.set(data.subarray(source, source + rowBytes), target)
          continue
        }
        const end = source + rowBytes
        for (let index = source; index < end; index += 4, target += 4) {
          const alpha = data[index + 3] ?? 0
          if (alpha === 255) {
            canvas[target] = data[index] ?? 0
            canvas[target + 1] = data[index + 1] ?? 0
            canvas[target + 2] = data[index + 2] ?? 0
            canvas[target + 3] = 255
          } else if (alpha !== 0) {
            // Non-premultiplied "over", in the integer form browsers use for WebP frames.
            const coverage = ((canvas[target + 3] ?? 0) * (256 - alpha)) >> 8
            const total = alpha + coverage
            const scale = Math.floor(16_777_216 / total)
            for (let channel = 0; channel < 3; channel += 1) {
              const mixed =
                (data[index + channel] ?? 0) * alpha + (canvas[target + channel] ?? 0) * coverage
              canvas[target + channel] = Math.floor((mixed * scale) / 16_777_216)
            }
            canvas[target + 3] = total
          }
        }
      }
      block.release?.()
    }
    this.#pendingDisposal = frame
    this.#next += 1
    return frame
  }
}

const canvasCapabilities = Object.freeze({
  sequential: true,
  regionDecode: true,
  scaledDecode: false,
  progressive: false,
})

class WebpCanvasDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat = 'rgba8' as const
  readonly capabilities = canvasCapabilities
  readonly #canvas: Uint8Array

  constructor(canvas: Uint8Array, width: number, height: number) {
    this.#canvas = canvas
    this.width = width
    this.height = height
  }

  decode(request: DecodeRequest = {}): AsyncIterable<PixelBlock> {
    return canvasBlocks(
      this.#canvas,
      this.width,
      canvasRegion(this.width, this.height, request, 'WebP'),
      request.signal,
    )
  }
}

export const rejectProfile = (parsed: ParsedWebp): void => {
  if (parsed.colorTransform) {
    throw unsupportedOperation('Animated WebP with an ICC profile is not supported')
  }
}

/** One composited frame of an animated WebP, as a viewer shows it. */
export const decodeWebpAnimationFrame = async (
  data: Uint8Array,
  parsed: ParsedWebp,
  frame: number,
  limits: ImageLimits,
  accelerations?: readonly WebpAcceleration[],
): Promise<ImageDecoder> => {
  rejectProfile(parsed)
  const frames = webpFrames(data, parsed)
  if (frame >= frames.length) {
    throw invalidInput(`WebP frame ${frame} does not exist; the file has ${frames.length} frames`)
  }
  const compositor = new WebpCompositor(
    data,
    parsed.width,
    parsed.height,
    frames,
    limits,
    accelerations,
  )
  compositor.skipTo(frame, parsed.height)
  while (compositor.nextFrame <= frame) await compositor.drawNext()
  return new WebpCanvasDecoder(compositor.canvas, parsed.width, parsed.height)
}
