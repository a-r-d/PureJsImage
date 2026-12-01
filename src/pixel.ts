import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import type { PixelColorSemantics } from './color.ts'
import { invalidInput } from './errors.ts'

export type PixelFormat =
  | 'gray8'
  | 'gray16'
  | 'gray32'
  | 'gray64'
  | 'grayi8'
  | 'grayi16'
  | 'grayf16'
  | 'grayf32'
  | 'grayf64'
  | 'yf32'
  | 'xyzf32'
  | 'rgb8'
  | 'rgba8'
  | 'rgb16'
  | 'rgba16'
  | 'rgb32'
  | 'rgb64'
  | 'rgbi8'
  | 'rgbi16'
  | 'rgbf16'
  | 'rgbf32'
  | 'rgbaf32'
  | 'rgbf64'
  | 'yuv420p8'
  | 'yuv420p10'

export interface PixelSampleDisplayRange {
  readonly black: number
  readonly white: number
}

export interface PixelBlock {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly stride: number
  readonly format: PixelFormat
  readonly data: Uint8Array
  readonly colorSemantics?: PixelColorSemantics
  readonly displayRanges?: readonly PixelSampleDisplayRange[]
  readonly release?: () => void
}

export const isByteColorFormat = (format: PixelFormat): format is 'gray8' | 'rgb8' | 'rgba8' =>
  format === 'gray8' || format === 'rgb8' || format === 'rgba8'

const hasCompleteRows = (block: PixelBlock, format: PixelFormat, rowBytes: number): boolean =>
  block.format === format &&
  block.height >= 1 &&
  block.stride >= rowBytes &&
  block.data.byteLength >= block.stride * (block.height - 1) + rowBytes

/** Transfer ordered blocks to the consumer. A rejected block is still ours to release. */
export async function* orderedPixelBlocks(
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  signal?: AbortSignal,
): AsyncGenerator<PixelBlock> {
  const rowBytes = width * pixelBytesPerPixel(format)
  let y = 0
  for await (const block of blocks) {
    try {
      throwIfAborted(signal)
      if (
        block.x !== 0 ||
        block.y !== y ||
        block.width !== width ||
        y + block.height > height ||
        !Number.isSafeInteger(block.height) ||
        !Number.isSafeInteger(block.stride) ||
        !hasCompleteRows(block, format, rowBytes)
      ) {
        throw invalidInput('Expected complete, ordered pixel rows')
      }
    } catch (error) {
      block.release?.()
      throw error
    }
    y += block.height
    yield block
  }
  if (y !== height) throw invalidInput('Incomplete pixel rows')
}

export interface PixelStorageDescriptor {
  readonly format: PixelFormat
  readonly layout: 'interleaved' | 'planar'
  readonly sampleType: 'unsigned-integer' | 'signed-integer' | 'floating-point'
  readonly channels: 1 | 3 | 4
  readonly bytesPerSample: 1 | 2 | 4 | 8
  readonly endianness: 'not-applicable' | 'big-endian'
}

const storage = (
  format: PixelFormat,
  layout: PixelStorageDescriptor['layout'],
  sampleType: PixelStorageDescriptor['sampleType'],
  channels: PixelStorageDescriptor['channels'],
  bytesPerSample: PixelStorageDescriptor['bytesPerSample'],
): PixelStorageDescriptor =>
  Object.freeze({
    format,
    layout,
    sampleType,
    channels,
    bytesPerSample,
    endianness: bytesPerSample === 1 ? 'not-applicable' : 'big-endian',
  })

export const pixelStorage = (format: PixelFormat): PixelStorageDescriptor => {
  if (format === 'gray8') return storage(format, 'interleaved', 'unsigned-integer', 1, 1)
  if (format === 'rgb8') return storage(format, 'interleaved', 'unsigned-integer', 3, 1)
  if (format === 'rgba8') return storage(format, 'interleaved', 'unsigned-integer', 4, 1)
  if (format === 'gray16') return storage(format, 'interleaved', 'unsigned-integer', 1, 2)
  if (format === 'rgb16') return storage(format, 'interleaved', 'unsigned-integer', 3, 2)
  if (format === 'rgba16') return storage(format, 'interleaved', 'unsigned-integer', 4, 2)
  if (format === 'gray32') return storage(format, 'interleaved', 'unsigned-integer', 1, 4)
  if (format === 'rgb32') return storage(format, 'interleaved', 'unsigned-integer', 3, 4)
  if (format === 'gray64') return storage(format, 'interleaved', 'unsigned-integer', 1, 8)
  if (format === 'rgb64') return storage(format, 'interleaved', 'unsigned-integer', 3, 8)
  if (format === 'grayi8') return storage(format, 'interleaved', 'signed-integer', 1, 1)
  if (format === 'rgbi8') return storage(format, 'interleaved', 'signed-integer', 3, 1)
  if (format === 'grayi16') return storage(format, 'interleaved', 'signed-integer', 1, 2)
  if (format === 'rgbi16') return storage(format, 'interleaved', 'signed-integer', 3, 2)
  if (format === 'grayf16') return storage(format, 'interleaved', 'floating-point', 1, 2)
  if (format === 'rgbf16') return storage(format, 'interleaved', 'floating-point', 3, 2)
  if (format === 'grayf32' || format === 'yf32') {
    return storage(format, 'interleaved', 'floating-point', 1, 4)
  }
  if (format === 'rgbaf32') return storage(format, 'interleaved', 'floating-point', 4, 4)
  if (format === 'rgbf32' || format === 'xyzf32') {
    return storage(format, 'interleaved', 'floating-point', 3, 4)
  }
  if (format === 'grayf64') return storage(format, 'interleaved', 'floating-point', 1, 8)
  if (format === 'rgbf64') return storage(format, 'interleaved', 'floating-point', 3, 8)
  if (format === 'yuv420p8') return storage(format, 'planar', 'unsigned-integer', 3, 1)
  return storage(format, 'planar', 'unsigned-integer', 3, 2)
}

export const pixelBytesPerPixel = (format: PixelFormat): number => {
  const descriptor = pixelStorage(format)
  if (descriptor.layout !== 'interleaved') {
    throw invalidInput(`${format} does not have a fixed interleaved bytes-per-pixel value`)
  }
  return descriptor.channels * descriptor.bytesPerSample
}
export const resumePixelBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  firstOutputRow: number,
): AsyncGenerator<PixelBlock> {
  for await (const block of blocks) {
    const blockEnd = block.y + block.height
    if (blockEnd <= firstOutputRow) {
      block.release?.()
      continue
    }
    if (block.y < firstOutputRow) {
      const skippedRows = firstOutputRow - block.y
      yield {
        ...block,
        y: firstOutputRow,
        height: block.height - skippedRows,
        data: block.data.subarray(skippedRows * block.stride),
      }
      continue
    }
    yield block
  }
}
const normalizedFormat = (format: PixelFormat): PixelFormat => {
  if (
    format === 'gray16' ||
    format === 'gray32' ||
    format === 'gray64' ||
    format === 'grayi8' ||
    format === 'grayi16' ||
    format === 'grayf16' ||
    format === 'grayf32' ||
    format === 'grayf64'
  ) {
    return 'gray8'
  }
  if (
    format === 'rgb16' ||
    format === 'rgb32' ||
    format === 'rgb64' ||
    format === 'rgbi8' ||
    format === 'rgbi16' ||
    format === 'rgbf16' ||
    format === 'rgbf32' ||
    format === 'rgbf64'
  ) {
    return 'rgb8'
  }
  if (format === 'yf32') return 'gray8'
  if (format === 'xyzf32') return 'rgb8'
  if (format === 'rgba16' || format === 'rgbaf32') return 'rgba8'
  return format
}

export const normalizedPixelFormat = (format: PixelFormat): PixelFormat => normalizedFormat(format)

interface NumericFormat {
  readonly channels: 1 | 3 | 4
  readonly bytesPerSample: 1 | 2 | 4 | 8
  readonly read: (data: Uint8Array, view: DataView, offset: number) => number
}

const halfFloat = (bits: number): number => {
  const sign = (bits & 0x8000) === 0 ? 1 : -1
  const exponent = (bits >>> 10) & 0x1f
  const fraction = bits & 0x03ff
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024)
  if (exponent === 0x1f) return fraction === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024)
}

const numericFormat = (format: PixelFormat): NumericFormat | undefined => {
  if (format === 'gray8') {
    return {
      channels: 1,
      bytesPerSample: 1,
      read: (data, _view, offset) => data[offset] ?? 0,
    }
  }
  if (format === 'gray16' || format === 'rgb16' || format === 'rgba16') {
    return {
      channels: format === 'gray16' ? 1 : format === 'rgb16' ? 3 : 4,
      bytesPerSample: 2,
      read: (data, _view, offset) => ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0),
    }
  }
  if (format === 'gray32' || format === 'rgb32') {
    return {
      channels: format === 'gray32' ? 1 : 3,
      bytesPerSample: 4,
      read: (_data, view, offset) => view.getUint32(offset, false),
    }
  }
  if (format === 'gray64' || format === 'rgb64') {
    return {
      channels: format === 'gray64' ? 1 : 3,
      bytesPerSample: 8,
      read: (_data, view, offset) =>
        view.getUint32(offset, false) * 4_294_967_296 + view.getUint32(offset + 4, false),
    }
  }
  const channels = format.startsWith('gray')
    ? 1
    : format === 'rgbaf32'
      ? 4
      : format.startsWith('rgb')
        ? 3
        : undefined
  if (channels === undefined) return undefined
  if (format === 'grayi8' || format === 'rgbi8') {
    return {
      channels,
      bytesPerSample: 1,
      read: (data, _view, offset) => ((data[offset] ?? 0) << 24) >> 24,
    }
  }
  if (format === 'grayi16' || format === 'rgbi16') {
    return {
      channels,
      bytesPerSample: 2,
      read: (data, _view, offset) =>
        ((((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0)) << 16) >> 16,
    }
  }
  if (format === 'grayf16' || format === 'rgbf16') {
    return {
      channels,
      bytesPerSample: 2,
      read: (data, _view, offset) =>
        halfFloat(((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0)),
    }
  }
  if (format === 'grayf32' || format === 'rgbf32' || format === 'rgbaf32') {
    return {
      channels,
      bytesPerSample: 4,
      read: (_data, view, offset) => view.getFloat32(offset, false),
    }
  }
  if (format === 'grayf64' || format === 'rgbf64') {
    return {
      channels,
      bytesPerSample: 8,
      read: (_data, view, offset) => view.getFloat64(offset, false),
    }
  }
  return undefined
}

const defaultDisplayRange = (format: PixelFormat): PixelSampleDisplayRange => {
  if (format === 'gray8') return { black: 0, white: 255 }
  if (format === 'gray32' || format === 'rgb32') {
    return { black: 0, white: 4_294_967_295 }
  }
  if (format === 'gray64' || format === 'rgb64') {
    return { black: 0, white: 2 ** 64 }
  }
  if (format === 'grayi8' || format === 'rgbi8') return { black: -128, white: 127 }
  if (format === 'grayi16' || format === 'rgbi16') return { black: -32_768, white: 32_767 }
  if (
    format === 'grayf16' ||
    format === 'rgbf16' ||
    format === 'grayf32' ||
    format === 'rgbf32' ||
    format === 'rgbaf32' ||
    format === 'grayf64' ||
    format === 'rgbf64'
  ) {
    return { black: 0, white: 1 }
  }
  return { black: 0, white: 65_535 }
}

type DisplayRounding = 'nearest' | 'quantum' | 'floor'

const displayByte = (
  value: number,
  range: PixelSampleDisplayRange,
  rounding: DisplayRounding,
): number => {
  if (Number.isNaN(value)) return 0
  const scaled = (value - range.black) / (range.white - range.black)
  if (scaled <= 0) return 0
  if (scaled >= 1) return 255
  if (rounding === 'nearest') return Math.round(scaled * 255)
  if (rounding === 'floor') return Math.floor(scaled * 255)
  return Math.floor(Math.round(scaled * 65_535) / 257)
}

const xyzDisplayByte = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 1) return 255
  return Math.floor(256 * Math.sqrt(value))
}

const normalizeYF32Blocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  options: Readonly<AbortOptions>,
): AsyncGenerator<PixelBlock> {
  const bytesPerPixel = 4
  for await (const block of blocks) {
    throwIfAborted(options.signal)
    const rowBytes = block.width * bytesPerPixel
    if (!hasCompleteRows(block, 'yf32', rowBytes) || block.displayRanges !== undefined) {
      block.release?.()
      throw invalidInput('CIE Y normalization received an invalid pixel block')
    }
    const outputStride = block.width
    const output = new Uint8Array(outputStride * block.height)
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let row = 0; row < block.height; row += 1) {
      throwIfAborted(options.signal)
      let source = row * block.stride
      let target = row * outputStride
      const end = source + rowBytes
      while (source < end) {
        output[target] = xyzDisplayByte(view.getFloat32(source, false))
        source += bytesPerPixel
        target += 1
      }
    }
    block.release?.()
    yield {
      x: block.x,
      y: block.y,
      width: block.width,
      height: block.height,
      stride: outputStride,
      format: 'gray8',
      data: output,
    }
  }
}

const normalizeXyzF32Blocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  options: Readonly<AbortOptions>,
): AsyncGenerator<PixelBlock> {
  const bytesPerPixel = 12
  for await (const block of blocks) {
    throwIfAborted(options.signal)
    const rowBytes = block.width * bytesPerPixel
    if (!hasCompleteRows(block, 'xyzf32', rowBytes) || block.displayRanges !== undefined) {
      block.release?.()
      throw invalidInput('XYZ normalization received an invalid pixel block')
    }
    const outputStride = block.width * 3
    const output = new Uint8Array(outputStride * block.height)
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let row = 0; row < block.height; row += 1) {
      throwIfAborted(options.signal)
      let source = row * block.stride
      let target = row * outputStride
      const end = source + rowBytes
      while (source < end) {
        const x = view.getFloat32(source, false)
        const y = view.getFloat32(source + 4, false)
        const z = view.getFloat32(source + 8, false)
        output[target] = xyzDisplayByte(2.69 * x - 1.276 * y - 0.414 * z)
        output[target + 1] = xyzDisplayByte(-1.022 * x + 1.978 * y + 0.044 * z)
        output[target + 2] = xyzDisplayByte(0.061 * x - 0.224 * y + 1.163 * z)
        source += bytesPerPixel
        target += 3
      }
    }
    block.release?.()
    yield {
      x: block.x,
      y: block.y,
      width: block.width,
      height: block.height,
      stride: outputStride,
      format: 'rgb8',
      data: output,
    }
  }
}

export interface NormalizePixelOptions extends AbortOptions {
  readonly displayRanges?: readonly PixelSampleDisplayRange[]
}

const invalidDisplayRanges = (
  ranges: readonly PixelSampleDisplayRange[] | undefined,
  channels: number,
): boolean =>
  ranges !== undefined &&
  (ranges.length !== channels ||
    ranges.some(
      ({ black, white }) => !Number.isFinite(black) || !Number.isFinite(white) || black === white,
    ))

export const normalizePixelBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  format: PixelFormat,
  options: Readonly<NormalizePixelOptions> = {},
): AsyncGenerator<PixelBlock> {
  const normalized = normalizedFormat(format)
  if (normalized === format && options.displayRanges === undefined) {
    yield* blocks
    return
  }
  if (format === 'yf32') {
    yield* normalizeYF32Blocks(blocks, options)
    return
  }
  if (format === 'xyzf32') {
    yield* normalizeXyzF32Blocks(blocks, options)
    return
  }
  const numeric = numericFormat(format)
  if (!numeric) throw invalidInput(`Normalization does not support ${format} pixels`)
  if (invalidDisplayRanges(options.displayRanges, numeric.channels)) {
    throw invalidInput('Numeric normalization display ranges are invalid')
  }
  const sourceRowBytes = (width: number): number =>
    width * numeric.channels * numeric.bytesPerSample
  const fallbackRange = defaultDisplayRange(format)
  const rounding: DisplayRounding =
    format === 'gray16' || format === 'rgb16' || format === 'rgba16'
      ? 'nearest'
      : format === 'gray32' || format === 'gray64' || format === 'rgb32' || format === 'rgb64'
        ? 'floor'
        : 'quantum'
  for await (const block of blocks) {
    throwIfAborted(options.signal)
    const rowBytes = sourceRowBytes(block.width)
    if (
      !hasCompleteRows(block, format, rowBytes) ||
      invalidDisplayRanges(block.displayRanges, numeric.channels)
    ) {
      block.release?.()
      throw invalidInput('Numeric normalization received an invalid pixel block')
    }
    const outputStride = block.width * numeric.channels
    const output = new Uint8Array(outputStride * block.height)
    const sourceView = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let row = 0; row < block.height; row += 1) {
      throwIfAborted(options.signal)
      let source = row * block.stride
      let target = row * outputStride
      const end = source + rowBytes
      let channel = 0
      while (source < end) {
        const range =
          options.displayRanges?.[channel] ?? block.displayRanges?.[channel] ?? fallbackRange
        output[target] = displayByte(numeric.read(block.data, sourceView, source), range, rounding)
        source += numeric.bytesPerSample
        target += 1
        channel = (channel + 1) % numeric.channels
      }
    }
    block.release?.()
    yield {
      x: block.x,
      y: block.y,
      width: block.width,
      height: block.height,
      stride: outputStride,
      format: normalized,
      data: output,
    }
  }
}

const defaultSizeClasses = [65_536, 262_144, 1_048_576, 4_194_304] as const

export class BufferPool {
  readonly #classes: readonly number[]
  readonly #buffers = new Map<number, Uint8Array[]>()
  readonly #maxPerClass: number

  constructor(options: { sizeClasses?: readonly number[]; maxPerClass?: number } = {}) {
    this.#classes = [...(options.sizeClasses ?? defaultSizeClasses)].sort(
      (left, right) => left - right,
    )
    this.#maxPerClass = options.maxPerClass ?? 2
    if (this.#classes.some((size) => !Number.isSafeInteger(size) || size < 1)) {
      throw invalidInput('Buffer pool size classes must be positive safe integers')
    }
    if (!Number.isSafeInteger(this.#maxPerClass) || this.#maxPerClass < 0) {
      throw invalidInput('maxPerClass must be a non-negative safe integer')
    }
  }

  acquire(minimumBytes: number): Uint8Array {
    if (!Number.isSafeInteger(minimumBytes) || minimumBytes < 0) {
      throw invalidInput('Buffer size must be a non-negative safe integer')
    }
    const size = this.#classes.find((candidate) => candidate >= minimumBytes) ?? minimumBytes
    return this.#buffers.get(size)?.pop() ?? new Uint8Array(size)
  }

  release(buffer: Uint8Array): void {
    if (!this.#classes.includes(buffer.byteLength)) return
    const buffers = this.#buffers.get(buffer.byteLength) ?? []
    if (buffers.length >= this.#maxPerClass) return
    buffers.push(buffer)
    this.#buffers.set(buffer.byteLength, buffers)
  }

  clear(): void {
    this.#buffers.clear()
  }
}

interface ByteRowBuffer {
  readonly data: Uint8Array
  readonly view: DataView
}

const byteRowBuffer = (size: number): ByteRowBuffer => {
  const data = new Uint8Array(size)
  return { data, view: new DataView(data.buffer) }
}

export type PixelRowFilter = (
  taps: readonly DataView[],
  center: ByteRowBuffer,
  output: ByteRowBuffer,
  offset: number,
  y: number,
) => void

/** Apply a row filter in bounded blocks. A zero-radius filter can pass through
 * untouched blocks outside its vertical range. */
export async function* filterPixelRows(
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  radius: number,
  filter: PixelRowFilter,
  signal?: AbortSignal,
  first = 0,
  last = height,
): AsyncGenerator<PixelBlock> {
  const stride = width * pixelStorage(format).channels
  const rowBytes = Math.ceil(stride / 4) * 4
  const taps = new Array<DataView>(2 * radius + 1)
  type Metadata = Pick<PixelBlock, 'colorSemantics' | 'displayRanges'>
  const ring = Array.from({ length: Math.min(height, taps.length) }, () => {
    const properties: Metadata = {}
    return { ...byteRowBuffer(rowBytes), end: 0, properties }
  })
  const rowAt = (y: number) => {
    const row = ring[Math.min(height - 1, Math.max(0, y)) % ring.length]
    if (!row) throw invalidInput('Missing source row')
    return row
  }
  const capacity = Math.min(height, 16, Math.max(1, Math.floor(65536 / rowBytes)))
  let output = byteRowBuffer(capacity * rowBytes)
  let nextY = 0
  let outputRows = 0
  for await (const block of orderedPixelBlocks(blocks, width, height, format, signal)) {
    if (block.y + block.height <= first || block.y >= last) {
      nextY = block.y + block.height
      yield block
      continue
    }
    try {
      const properties = {
        ...(block.colorSemantics && { colorSemantics: block.colorSemantics }),
        ...(block.displayRanges && { displayRanges: block.displayRanges }),
      }
      for (let r = 0; r < block.height; r++) {
        throwIfAborted(signal)
        const received = block.y + r + 1
        const row = rowAt(received - 1)
        row.end = block.y + block.height
        row.properties = properties
        row.data.set(block.data.subarray(r * block.stride, r * block.stride + stride))
        while (nextY < height && (nextY + radius < received || received === height)) {
          throwIfAborted(signal)
          for (let k = 0; k < taps.length; k++) taps[k] = rowAt(nextY + k - radius).view
          const center = rowAt(nextY)
          filter(taps, center, output, outputRows * rowBytes, nextY)
          nextY++
          outputRows++
          if (outputRows === capacity || nextY === center.end) {
            let released = false
            yield {
              x: 0,
              y: nextY - outputRows,
              width,
              height: outputRows,
              stride: rowBytes,
              format,
              data: output.data.subarray(0, outputRows * rowBytes),
              ...center.properties,
              release: () => {
                released = true
              },
            }
            if (!released && nextY < height) output = byteRowBuffer(capacity * rowBytes)
            outputRows = 0
          }
        }
      }
    } finally {
      block.release?.()
    }
  }
}
