import { throwIfAborted, waitForPromise } from '../abort.ts'
import type { EncodeRequest, ImageEncoder } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../limits.ts'
import { validateAvifTileSize } from '../pipeline.ts'
import { hasCompleteRows, type PixelBlock, pixelBytesPerPixel } from '../pixel.ts'
import type { AvifGridWorker } from '../runtime.ts'
import type { ImageSink } from '../sink.ts'
import {
  type AvifFrameEncoder,
  createAvifFrameEncoder,
  resolveAvifEncodeOptions,
} from './avif-encode.ts'
import { createAvifGridMux } from './avif-grid-mux.ts'

// Copy the final pixel or row, then double the replicated span on each pass.
const extend = (data: Uint8Array, end: number, limit: number, span: number): void => {
  while (end < limit) {
    const bytes = Math.min(span, limit - end)
    data.copyWithin(end, end - span, end - span + bytes)
    end += bytes
    span *= 2
  }
}

// Keep one padded row of cells for deterministic replay. Each worker receives
// one clone at a time. Never queue input or compressed output from future rows.
const parallelGrid = async (
  request: EncodeRequest,
  tile: EncodeRequest,
  columns: number,
  first: AvifFrameEncoder,
  mux: ReturnType<typeof createAvifGridMux>,
  rowBytes: number,
) => {
  const { width, height, runtime, threads, signal } = request
  const size = tile.width
  if (
    !runtime?.createAvifGridWorker ||
    !threads ||
    !Number.isSafeInteger(threads) ||
    threads < 2 ||
    columns < 2 ||
    size < 256 ||
    width * height < 8_000_000
  )
    return undefined
  const jobs = Math.min(columns, threads, 4)
  const bytes = pixelBytesPerPixel(tile.pixelFormat)
  const stride = bytes * size
  const extra = (columns + jobs - 1) * size * stride
  if (
    extra > 32 * 1024 * 1024 ||
    rowBytes + extra > (tile.limits ?? defaultImageLimits).maxDecodedBytes
  )
    return undefined
  const workers: AvifGridWorker[] = []
  const close = async () => {
    await Promise.all(workers.map((worker) => worker.close()))
    workers.length = 0
  }
  // Omit the runtime, metadata and abort signal from worker messages.
  const config = {
    width: size,
    height: size,
    pixelFormat: tile.pixelFormat,
    options: tile.options,
    ...(tile.limits && { limits: tile.limits }),
  }
  try {
    while (workers.length + 1 < jobs) {
      const worker = await runtime.createAvifGridWorker(config)
      if (!worker) break
      workers.push(worker)
    }
  } catch {
    await close()
    return undefined
  }
  if (!workers.length) return undefined
  const cells = Array.from({ length: columns }, () => new Uint8Array(size * stride))
  let initial: AvifFrameEncoder | undefined = first
  const local = async (data: Uint8Array) => {
    throwIfAborted(signal)
    const encoder = initial ?? (await createAvifFrameEncoder(tile, 'grid'))
    initial = undefined
    await encoder.write({
      x: 0,
      y: 0,
      width: size,
      height: size,
      format: tile.pixelFormat,
      stride,
      data,
    })
    return encoder.finishFrame()
  }
  return {
    close,
    async write(block: PixelBlock, start: number, y: number, count: number, complete: boolean) {
      for (let column = 0; column < columns; column++) {
        const cell = cells[column]
        if (!cell) throw invalidInput('Missing AVIF grid cell')
        const valid = Math.min(size, width - size * column) * bytes
        let dest = y * stride
        let source = start * block.stride + column * stride
        for (let row = 0; row < count; row++, dest += stride, source += block.stride) {
          cell.set(block.data.subarray(source, source + valid), dest)
          if (valid < stride) extend(cell, dest + valid, dest + stride, bytes)
        }
        if (complete && dest < cell.length) extend(cell, dest, cell.length, stride)
      }
      if (!complete) return
      for (let start = 0; start < columns; start += workers.length + 1) {
        throwIfAborted(signal)
        const data = cells[start]
        if (!data) throw invalidInput('Missing AVIF grid cell')
        const pending = workers.map((worker, index) => {
          const input = cells[start + index + 1]
          return input && worker.encode(input).catch(() => undefined)
        })
        // The caller handles the first cell in each batch while the rest run.
        await mux.append(await local(data))
        for (let i = 0; i < pending.length; i++) {
          const input = cells[start + i + 1]
          const result = pending[i]
          if (input && result)
            await mux.append((await waitForPromise(result, signal)) ?? (await local(input)))
        }
      }
    },
  }
}

export const createAvifGridEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
): Promise<ImageEncoder> => {
  const { width, height, pixelFormat: format, signal } = request
  const { metadata, ...input } = request
  throwIfAborted(signal)
  const limits = request.limits ?? defaultImageLimits
  validateImageDimensions(width, height, 1, limits, 1)
  const value = request.options
  const tileSize = validateAvifTileSize(
    value && typeof value === 'object' && 'tileSize' in value ? value.tileSize : undefined,
  )
  let options = resolveAvifEncodeOptions(value)
  // MIAF requires grid output dimensions aligned to the chroma subsampling.
  // Automatic lossy color can keep full chroma on an odd canvas.
  if ((width | height) & 1 && ((format !== 'gray8' && format !== 'gray16') || options.lossless)) {
    if (options.lossless === true || options.chromaSubsampling === '420')
      throw unsupportedOperation('AVIF 4:2:0 grids require even width and height')
    if (!options.lossless && !options.chromaSubsampling)
      options = { ...options, chromaSubsampling: '444' }
  }
  const columns = Math.ceil(width / tileSize)
  const rows = Math.ceil(height / tileSize)
  if (columns > 256 || rows > 256)
    throw limitExceeded('AVIF grid supports at most 256 columns and 256 rows')
  const bytes = pixelBytesPerPixel(format)
  const tileStride = tileSize * bytes
  const alpha = (format === 'rgba8' || format === 'rgba16') && options.background === undefined
  const sampleBytes = (options.bitDepth ?? 8) > 8 ? 2 : 1
  // Account for every active column including the right and bottom padding.
  const rowBytes = columns * tileSize * tileSize * sampleBytes * (alpha ? 4 : 3)
  if (rowBytes > limits.maxDecodedBytes)
    throw limitExceeded(
      `AVIF grid row needs ${rowBytes} decoded bytes; maxDecodedBytes is ${limits.maxDecodedBytes}`,
    )
  const mux = createAvifGridMux(sink, request, tileSize, columns, rows, alpha)
  const tileRequest = {
    ...input,
    options,
    limits,
    width: tileSize,
    height: tileSize,
  }
  // Validate metadata once. Only the grid container writes these payloads.
  const first = await createAvifFrameEncoder(
    { ...tileRequest, ...(metadata ? { metadata } : {}) },
    'grid',
  )
  const parallel = request.threads
    ? await parallelGrid(request, tileRequest, columns, first, mux, rowBytes)
    : undefined
  const active: (AvifFrameEncoder | undefined)[] = parallel ? [] : [first]
  const edge = new Uint8Array(
    !parallel && (width % tileSize || height % tileSize) ? 64 * tileStride : 0,
  )
  let received = 0
  let closed = false

  // Pass interior columns straight through, using the incoming row stride.
  // Only partial edges visit the shared, one-superblock-high scratch band.
  const writeTile = async (
    encoder: AvifFrameEncoder,
    block: PixelBlock,
    column: number,
    local: number,
    y: number,
    count: number,
  ) => {
    const x = column * tileSize
    const valid = Math.min(tileSize, width - x) * bytes
    const start = local * block.stride + x * bytes
    const bottom = received + count === height && y + count < tileSize
    if (valid === tileStride) {
      await encoder.write({
        x: 0,
        y,
        width: tileSize,
        height: count,
        format,
        stride: block.stride,
        data: block.data.subarray(start),
      })
    } else {
      for (let offset = 0; offset < count; offset += 64) {
        const n = Math.min(64, count - offset)
        for (let row = 0; row < n; row++) {
          const source = start + (offset + row) * block.stride
          const dest = row * tileStride
          edge.set(block.data.subarray(source, source + valid), dest)
          extend(edge, dest + valid, dest + tileStride, bytes)
        }
        await encoder.write({
          x: 0,
          y: y + offset,
          width: tileSize,
          height: n,
          format,
          stride: tileStride,
          data: edge,
        })
      }
    }
    if (!bottom) return
    const last = start + (count - 1) * block.stride
    edge.set(block.data.subarray(last, last + valid))
    extend(edge, valid, tileStride, bytes)
    extend(edge, tileStride, edge.length, tileStride)
    for (let row = y + count; row < tileSize; row += 64) {
      await encoder.write({
        x: 0,
        y: row,
        width: tileSize,
        height: Math.min(64, tileSize - row),
        format,
        stride: tileStride,
        data: edge,
      })
    }
  }

  return {
    async write(block) {
      throwIfAborted(signal)
      if (closed) throw invalidInput('AVIF grid encoder is closed')
      if (
        block.x !== 0 ||
        block.y !== received ||
        block.width !== width ||
        !Number.isSafeInteger(block.height) ||
        received + block.height > height ||
        !Number.isSafeInteger(block.stride) ||
        !hasCompleteRows(block, format, width * bytes)
      ) {
        throw invalidInput('AVIF grid encoder requires complete, ordered full-width rows')
      }
      let local = 0
      while (local < block.height) {
        const y = received % tileSize
        const count = Math.min(tileSize - y, block.height - local)
        const complete = y + count === tileSize || received + count === height
        if (parallel) {
          await parallel.write(block, local, y, count, complete)
        } else {
          for (let column = 0; column < columns; column++) {
            throwIfAborted(signal)
            const encoder = active[column] ?? (await createAvifFrameEncoder(tileRequest, 'grid'))
            active[column] = encoder
            await writeTile(encoder, block, column, local, y, count)
            if (complete) {
              await mux.append(await encoder.finishFrame())
              active[column] = undefined
            }
          }
        }
        received += count
        local += count
      }
    },
    async finish() {
      if (parallel) await parallel.close()
      throwIfAborted(signal)
      if (closed || received !== height) throw invalidInput('Incomplete AVIF grid')
      closed = true
      await mux.finish()
    },
    async abort(reason) {
      closed = true
      if (parallel) await parallel.close()
      for (const encoder of active) await encoder?.abort(reason)
      active.length = 0
    },
  }
}
