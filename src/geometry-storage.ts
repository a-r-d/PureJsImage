import { ImageError, invalidInput, truncatedInput } from './errors.ts'
import type { PixelBlock, PixelFormat } from './pixel.ts'
import type { TemporaryStore } from './runtime.ts'

export const tileSize = 32

export const temporaryStorageError = (
  label: string,
  operation: string,
  error: unknown,
): ImageError => {
  if (error instanceof ImageError) return error
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  const capacityError =
    code === 'LIMIT_EXCEEDED' || code === 'ENOSPC' || code === 'EDQUOT' || code === 'EFBIG'
  return new ImageError(
    capacityError ? 'LIMIT_EXCEEDED' : 'UNSUPPORTED_OPERATION',
    `${label} temporary storage ${operation} failed${code ? ` (${code})` : ''}`,
    { cause: error },
  )
}

export const transfer = async (
  label: string,
  store: TemporaryStore,
  operation: 'read' | 'write',
  data: Uint8Array,
  position: number,
): Promise<void> => {
  try {
    await store[operation](position, data)
  } catch (error) {
    throw temporaryStorageError(label, operation, error)
  }
}

export const orderedBlocks = async function* (
  label: string,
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
        !Number.isSafeInteger(block.height) ||
        !Number.isSafeInteger(block.stride) ||
        block.height < 1 ||
        block.y + block.height > height ||
        block.format !== format ||
        block.stride < stride ||
        block.data.byteLength < block.stride * (block.height - 1) + stride
      ) {
        throw invalidInput(`${label} requires ordered, full-width pixel blocks`)
      }
      yield block
      receivedRows += block.height
    } finally {
      block.release?.()
    }
  }
  if (receivedRows !== height) {
    throw truncatedInput(`${label} received ${receivedRows} of ${height} rows`)
  }
}

export const spoolTiles = async (
  label: string,
  store: TemporaryStore,
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  channelCount: number,
  trimTransparent: boolean,
  signal?: AbortSignal,
): Promise<{ left: number; right: number; top: number; bottom: number }> => {
  let left = trimTransparent ? width : 0
  let right = trimTransparent ? -1 : width - 1
  let top = trimTransparent ? height : 0
  let bottom = trimTransparent ? -1 : height - 1
  const sourceStride = width * channelCount
  const tileStride = tileSize * channelCount
  const tileBytes = tileStride * tileSize
  const tilesAcross = Math.ceil(width / tileSize)
  const tileRow = new Uint8Array(tilesAcross * tileBytes)
  let receivedRows = 0
  let tileY = 0
  for await (const block of orderedBlocks(label, blocks, width, height, format, sourceStride)) {
    for (let row = 0; row < block.height; row += 1) {
      signal?.throwIfAborted()
      // The caller enables trimming only when source and canvas transparency agree.
      if (trimTransparent) {
        const rowStart = row * block.stride + 3
        let first = 0
        while (first < width && block.data[rowStart + first * 4] === 0) first += 1
        if (first < width) {
          let last = width - 1
          while (last > right && block.data[rowStart + last * 4] === 0) last -= 1
          left = Math.min(left, first)
          right = Math.max(right, last)
          top = Math.min(top, receivedRows)
          bottom = receivedRows
        }
      }
      const tileRowY = receivedRows % tileSize
      for (let tileX = 0; tileX < tilesAcross; tileX += 1) {
        const sourceX = tileX * tileSize
        const pixels = Math.min(tileSize, width - sourceX)
        tileRow.set(
          block.data.subarray(
            row * block.stride + sourceX * channelCount,
            row * block.stride + (sourceX + pixels) * channelCount,
          ),
          tileX * tileBytes + tileRowY * tileStride,
        )
      }
      receivedRows += 1
      if (receivedRows % tileSize === 0) {
        await transfer(label, store, 'write', tileRow, tileY * tileRow.byteLength)
        tileRow.fill(0)
        tileY += 1
      }
    }
  }
  if (receivedRows % tileSize !== 0)
    await transfer(label, store, 'write', tileRow, tileY * tileRow.byteLength)
  return { left, right, top, bottom }
}
