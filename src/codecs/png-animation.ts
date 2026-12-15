import { throwIfAborted } from '../abort.ts'
import type { DecodeRequest, ImageAnimationDecoder, ImageDecoder } from '../codec.ts'
import { convertedPixelColorSemantics } from '../convert.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import type { PixelBlock } from '../pixel.ts'
import type { PngAnimationIndex, PngFrame } from './png-animation-index.ts'
import { canvasBlocks, canvasRegion } from './rgba-frame.ts'

type Samples = Uint8Array | Uint16Array

// Straight alpha. Keep both weights unrounded until the final division.
// Even 16-bit samples times the combined weight fit exactly in a JS number.
const drawRow = (
  canvas: Samples,
  target: number,
  row: Samples,
  channels: number,
  over: boolean,
  max: number,
): void => {
  if (channels === 4 && !over) {
    canvas.set(row, target)
    return
  }
  if (channels === 1) {
    for (let i = 0; i < row.length; i++) {
      const gray = row[i] ?? 0
      canvas[target++] = gray
      canvas[target++] = gray
      canvas[target++] = gray
      canvas[target++] = max
    }
    return
  }
  if (channels === 3) {
    for (let i = 0; i < row.length; i += 3) {
      canvas[target++] = row[i] ?? 0
      canvas[target++] = row[i + 1] ?? 0
      canvas[target++] = row[i + 2] ?? 0
      canvas[target++] = max
    }
    return
  }
  for (let i = 0; i < row.length; i += 4, target += 4) {
    const alpha = row[i + 3] ?? 0
    if (alpha === 0) continue
    const front = alpha * max
    const back = (canvas[target + 3] ?? 0) * (max - alpha)
    const weight = front + back
    for (let c = 0; c < 3; c += 1) {
      canvas[target + c] = Math.round(
        ((row[i + c] ?? 0) * front + (canvas[target + c] ?? 0) * back) / weight,
      )
    }
    canvas[target + 3] = Math.round(weight / max)
  }
}

const drawBlock = (
  canvas: Samples,
  width: number,
  frame: PngFrame,
  block: PixelBlock,
  deepRow: Uint16Array | undefined,
): void => {
  const channels = block.format.startsWith('gray') ? 1 : block.format.startsWith('rgba') ? 4 : 3
  const samples = frame.width * channels
  const view =
    deepRow && new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
  for (let row = 0; row < block.height; row++) {
    const target = ((frame.y + block.y + row) * width + frame.x) * 4
    const offset = row * block.stride
    if (deepRow && view) {
      for (let i = 0; i < samples; i++) deepRow[i] = view.getUint16(offset + 2 * i)
      drawRow(canvas, target, deepRow.subarray(0, samples), channels, frame.over, 65535)
    } else {
      drawRow(
        canvas,
        target,
        block.data.subarray(offset, offset + samples),
        channels,
        frame.over,
        255,
      )
    }
  }
}

export const composePngAnimation = (
  width: number,
  height: number,
  deep: boolean,
  animation: PngAnimationIndex,
  limits: ImageLimits,
  decodeFrame: (frame: PngFrame) => ImageDecoder,
  renderCanvas?: (decoder: ImageDecoder) => ImageDecoder,
  lastIndex = animation.frames.length - 1,
): ImageAnimationDecoder => {
  const first = animation.frames[0]
  if (!first) throw invalidInput('APNG has no frames')
  const firstDecoder = decodeFrame(first)
  const pixelFormat = deep ? 'rgba16' : 'rgba8'
  const display = renderCanvas ? renderCanvas(firstDecoder) : firstDecoder
  const colorSemantics = convertedPixelColorSemantics(display.colorSemantics, pixelFormat)
  return {
    width,
    height,
    pixelFormat,
    ...(colorSemantics && { colorSemantics }),
    frameCount: lastIndex + 1,
    loop: animation.loop,
    loopIncludesFirstPlay: true,
    async *frames(signal) {
      throwIfAborted(signal)
      const ArrayType = deep ? Uint16Array : Uint8Array
      const canvasSize = width * height * 4
      // Allocate one restore buffer for the largest PREVIOUS rectangle.
      let savedSize = 0
      for (const [index, frame] of animation.frames.entries()) {
        if (index === lastIndex) break
        if (frame.disposal === 2) savedSize = Math.max(savedSize, frame.width * frame.height * 4)
      }
      const bytes = (canvasSize + savedSize) * ArrayType.BYTES_PER_ELEMENT
      if (!Number.isSafeInteger(bytes) || bytes > limits.maxDecodedBytes)
        throw limitExceeded(
          `APNG canvas and disposal need ${bytes} bytes; maxDecodedBytes is ${limits.maxDecodedBytes}`,
        )
      const canvas = new ArrayType(canvasSize)
      const saved = new ArrayType(savedSize)
      const deepRow = deep ? new Uint16Array(width * 4) : undefined
      const rows = (request?: DecodeRequest) =>
        canvasBlocks(
          canvas,
          width,
          canvasRegion(width, height, request, 'APNG'),
          request?.signal ?? signal,
        )
      const rendered = renderCanvas?.({
        width,
        height,
        pixelFormat,
        capabilities: firstDecoder.capabilities,
        decode: rows,
      })
      const decode = rendered ? (request?: DecodeRequest) => rendered.decode(request) : rows
      for (const [index, frame] of animation.frames.entries()) {
        throwIfAborted(signal)
        const last = index === lastIndex
        const start = (frame.y * width + frame.x) * 4
        const stride = frame.width * 4
        if (frame.disposal === 2 && !last) {
          for (let y = 0; y < frame.height; y++) {
            const offset = start + y * width * 4
            saved.set(canvas.subarray(offset, offset + stride), y * stride)
          }
        }
        const decoder = index === 0 ? firstDecoder : decodeFrame(frame)
        for await (const block of decoder.decode(signal ? { signal } : {})) {
          try {
            throwIfAborted(signal)
            drawBlock(canvas, width, frame, block, deepRow)
          } finally {
            block.release?.()
          }
        }
        yield { index, durationMs: frame.durationMs, decode }
        if (last) return
        if (frame.disposal === 0) continue
        for (let y = 0; y < frame.height; y++) {
          const offset = start + y * width * 4
          if (frame.disposal === 1) canvas.fill(0, offset, offset + stride)
          else canvas.set(saved.subarray(y * stride, (y + 1) * stride), offset)
        }
      }
    },
  }
}

export const selectPngFrame = (animation: ImageAnimationDecoder, index: number): ImageDecoder => ({
  width: animation.width,
  height: animation.height,
  pixelFormat: animation.pixelFormat,
  ...(animation.colorSemantics && { colorSemantics: animation.colorSemantics }),
  capabilities: { sequential: true, regionDecode: false, scaledDecode: false, progressive: false },
  async *decode(request) {
    for await (const frame of animation.frames(request?.signal)) {
      if (frame.index === index) {
        yield* frame.decode(request)
        return
      }
    }
    throw invalidInput('PNG frame does not exist')
  },
})
