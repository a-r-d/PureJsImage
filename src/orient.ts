import type { PixelColorSemantics } from './color.ts'
import { ImageError, invalidInput, truncatedInput } from './errors.ts'
import { type PixelBlock, type PixelFormat, pixelBytesPerPixel } from './pixel.ts'
import type { ImageRuntime, TemporaryStore } from './runtime.ts'

export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

export interface OrientationTransform {
  readonly width: number
  readonly height: number
  apply(blocks: AsyncIterable<PixelBlock>): AsyncIterable<PixelBlock>
}

const outputBandRows = 32
const maximumStripBytes = 512 * 1024

const temporaryStorageError = (operation: string, error: unknown): ImageError => {
  if (error instanceof ImageError) return error
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  const capacityError = code === 'ENOSPC' || code === 'EDQUOT' || code === 'EFBIG'
  return new ImageError(
    capacityError ? 'LIMIT_EXCEEDED' : 'UNSUPPORTED_OPERATION',
    `Auto-orient temporary storage ${operation} failed${code ? ` (${code})` : ''}`,
    { cause: error },
  )
}

const transfer = async (
  store: TemporaryStore,
  operation: 'read' | 'write',
  data: Uint8Array,
  position: number,
): Promise<void> => {
  try {
    await store[operation](position, data)
  } catch (error) {
    throw temporaryStorageError(operation, error)
  }
}

const orderedBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  stride: number,
): AsyncGenerator<PixelBlock> {
  let receivedRows = 0
  for await (const block of blocks) {
    try {
      if (
        block.x !== 0 ||
        block.y !== receivedRows ||
        block.width !== width ||
        block.height < 1 ||
        block.y + block.height > height ||
        block.format !== format ||
        block.stride < stride ||
        block.data.byteLength < block.stride * (block.height - 1) + stride
      ) {
        throw invalidInput('Orientation requires ordered, full-width pixel blocks')
      }
      yield block
      receivedRows += block.height
    } finally {
      block.release?.()
    }
  }
  if (receivedRows !== height) {
    throw truncatedInput(`Orientation received ${receivedRows} of ${height} rows`)
  }
}

const blockMetadata = (
  displayRanges: PixelBlock['displayRanges'],
  colorSemantics: PixelBlock['colorSemantics'],
) => ({
  ...(displayRanges && { displayRanges }),
  ...(colorSemantics && { colorSemantics }),
})

const flipHorizontal = async function* (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
): AsyncGenerator<PixelBlock> {
  const bytesPerPixel = pixelBytesPerPixel(format)
  const stride = width * bytesPerPixel
  for await (const block of orderedBlocks(blocks, width, height, format, stride)) {
    const data = new Uint8Array(stride * block.height)
    copyPixels(
      block.data,
      data,
      stride - bytesPerPixel,
      -bytesPerPixel,
      block.stride,
      0,
      stride,
      width,
      block.height,
      bytesPerPixel,
    )
    yield {
      x: 0,
      y: block.y,
      width,
      height: block.height,
      stride,
      format,
      data,
      ...blockMetadata(block.displayRanges, block.colorSemantics),
    }
  }
}

const copyRgbTile = (
  pixels: Uint8Array,
  data: Uint8Array,
  first: number,
  stepX: number,
  stepY: number,
  targetStart: number,
  outputStride: number,
  width: number,
  height: number,
): void => {
  const input = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  const output = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let row = 0; row < height; row += 1) {
    let source = first + row * stepY
    let target = targetStart + row * outputStride
    let x = 0
    // Each word load ends at its RGB triplet. A leading byte must exist for every load.
    if (Math.min(source, source + (width - 1) * stepX) > 0) {
      for (; x + 2 <= width; x += 2) {
        const a = input.getUint32(source - 1, true) >>> 8
        const b = input.getUint32(source + stepX - 1, true) >>> 8
        output.setUint32(target, a | (b << 24), true)
        output.setUint16(target + 4, b >>> 8, true)
        source += 2 * stepX
        target += 6
      }
    }
    for (; x < width; x += 1) {
      output.setUint16(target, input.getUint16(source, true), true)
      output.setUint8(target + 2, input.getUint8(source + 2))
      target += 3
      source += stepX
    }
  }
}

const copyPixels = (
  source: Uint8Array,
  target: Uint8Array,
  first: number,
  stepX: number,
  stepY: number,
  targetStart: number,
  stride: number,
  width: number,
  height: number,
  bytes: number,
): void => {
  if (bytes === 3) {
    copyRgbTile(source, target, first, stepX, stepY, targetStart, stride, width, height)
    return
  }
  for (let y = 0; y < height; y += 1) {
    let input = first + y * stepY
    let output = targetStart + y * stride
    for (let x = 0; x < width; x += 1) {
      for (let byte = 0; byte < bytes; byte += 1) target[output++] = source[input + byte] ?? 0
      input += stepX
    }
  }
}

const orientedBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  orientation: ExifOrientation,
  runtime: ImageRuntime,
): AsyncGenerator<PixelBlock> {
  const bytes = pixelBytesPerPixel(format)
  const stride = width * bytes
  const transpose = orientation >= 5
  const reverseX = orientation === 3 || orientation === 6 || orientation === 7
  const reverseY = orientation === 3 || orientation === 4 || orientation === 7 || orientation === 8
  const outputWidth = transpose ? height : width
  const outputHeight = transpose ? width : height
  const outputStride = outputWidth * bytes
  const reverseSourceRows = transpose ? reverseX : reverseY
  const firstColumnOffset = (transpose ? reverseY : reverseX) ? (width - 1) * bytes : 0
  // Each strip contains consecutive source rows packed in their final orientation.
  // A transposed strip supplies one contiguous span per output row.
  const stripRows = Math.min(height, 128, Math.max(1, Math.floor(maximumStripBytes / stride)))
  let store: TemporaryStore
  try {
    store = await runtime.createTemporaryStore({
      expectedBytes: stride * height,
      prefix: 'purejsimage-orient-',
    })
  } catch (error) {
    throw temporaryStorageError('setup', error)
  }
  let cleanupError: ImageError | undefined
  try {
    const strip = new Uint8Array(stripRows * stride)
    let displayRanges: PixelBlock['displayRanges']
    let colorSemantics: PixelColorSemantics | undefined
    for await (const block of orderedBlocks(blocks, width, height, format, stride)) {
      displayRanges ??= block.displayRanges
      colorSemantics ??= block.colorSemantics
      const stepX = (transpose ? block.stride : bytes) * (reverseX ? -1 : 1)
      const stepY = (transpose ? bytes : block.stride) * (reverseY ? -1 : 1)
      for (let row = 0; row < block.height; ) {
        const sourceY = block.y + row
        const local = sourceY % stripRows
        const start = sourceY - local
        const size = Math.min(stripRows, height - start)
        const rows = Math.min(block.height - row, size - local)
        const firstRow = reverseSourceRows ? row + rows - 1 : row
        const target = reverseSourceRows ? size - local - rows : local
        copyPixels(
          block.data,
          strip,
          firstRow * block.stride + firstColumnOffset,
          stepX,
          stepY,
          target * (transpose ? bytes : stride),
          transpose ? size * bytes : stride,
          transpose ? rows : width,
          transpose ? width : rows,
          bytes,
        )
        row += rows
        if (local + rows === size) {
          const offset = !transpose && reverseY ? height - start - size : start
          await transfer(store, 'write', strip.subarray(0, size * stride), offset * stride)
        }
      }
    }
    const metadata = blockMetadata(displayRanges, colorSemantics)
    const bands = Math.ceil(outputHeight / outputBandRows)
    let spare: Uint8Array | undefined
    for (let band = 0; band < bands; band += 1) {
      const sourceBand = reverseY ? bands - 1 - band : band
      const bandStart = sourceBand * outputBandRows
      const blockHeight = Math.min(outputBandRows, outputHeight - bandStart)
      const outputY = reverseY ? outputHeight - bandStart - blockHeight : bandStart
      const length = outputStride * blockHeight
      const data: Uint8Array = spare?.length === length ? spare : new Uint8Array(length)
      spare = undefined
      if (!transpose) {
        await transfer(store, 'read', data, outputY * outputStride)
      } else {
        for (let start = 0; start < height; start += stripRows) {
          const rows = Math.min(stripRows, height - start)
          const spanBytes = rows * bytes
          const tile = strip.subarray(0, blockHeight * spanBytes)
          await transfer(store, 'read', tile, start * stride + outputY * spanBytes)
          const x = reverseX ? height - start - rows : start
          for (let row = 0; row < blockHeight; row += 1) {
            data.set(
              tile.subarray(row * spanBytes, (row + 1) * spanBytes),
              row * outputStride + x * bytes,
            )
          }
        }
      }
      let released = false
      yield {
        release() {
          if (released) return
          released = true
          spare = data
        },
        x: 0,
        y: outputY,
        width: outputWidth,
        height: blockHeight,
        stride: outputStride,
        format,
        data,
        ...metadata,
      }
    }
  } finally {
    try {
      await store.close()
    } catch (error) {
      cleanupError = temporaryStorageError('close', error)
    }
  }
  if (cleanupError) throw cleanupError
}

export const createOrientationTransform = (
  width: number,
  height: number,
  format: PixelFormat,
  orientation: ExifOrientation,
  runtime: ImageRuntime,
): OrientationTransform => {
  pixelBytesPerPixel(format)
  return {
    width: orientation >= 5 ? height : width,
    height: orientation >= 5 ? width : height,
    apply(blocks: AsyncIterable<PixelBlock>): AsyncIterable<PixelBlock> {
      if (orientation === 1) return blocks
      if (orientation === 2) return flipHorizontal(blocks, width, height, format)
      return orientedBlocks(blocks, width, height, format, orientation, runtime)
    },
  }
}
