import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import type { PixelColorSemantics } from './color.ts'
import { invalidInput } from './errors.ts'
import { halfFloat } from './float16.ts'

const formats = [
  'gray8',
  'gray16',
  'gray32',
  'gray64',
  'grayi8',
  'grayi16',
  'grayf16',
  'grayf32',
  'grayf64',
  'yf32',
  'xyzf32',
  'rgb8',
  'rgba8',
  'rgb16',
  'rgba16',
  'rgb32',
  'rgb64',
  'rgbi8',
  'rgbi16',
  'rgbf16',
  'rgbf32',
  'rgbaf32',
  'rgbf64',
  'yuv420p8',
  'yuv420p10',
] as const
export type PixelFormat = (typeof formats)[number]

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

/** A view can end at its last pixel, without the padding between rows. */
export const hasCompleteRows = (
  block: PixelBlock,
  format: PixelFormat,
  rowBytes: number,
): boolean =>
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

// One immutable descriptor per format. The numeric suffix is sample depth,
// with 10-bit planar samples stored in two bytes.
function describeStorage(format: PixelFormat): PixelStorageDescriptor {
  const planar = format.startsWith('yuv')
  const channels =
    format.startsWith('gray') || format === 'yf32' ? 1 : format.startsWith('rgba') ? 4 : 3
  const bytesPerSample = format.endsWith('8')
    ? 1
    : format.endsWith('32')
      ? 4
      : format.endsWith('64')
        ? 8
        : 2
  return Object.freeze<PixelStorageDescriptor>({
    format,
    layout: planar ? 'planar' : 'interleaved',
    sampleType: format.includes('f')
      ? 'floating-point'
      : format.includes('i')
        ? 'signed-integer'
        : 'unsigned-integer',
    channels,
    bytesPerSample,
    endianness: bytesPerSample === 1 ? 'not-applicable' : 'big-endian',
  })
}

const descriptors = new Map<PixelFormat, PixelStorageDescriptor>()
export function pixelStorage(format: PixelFormat): PixelStorageDescriptor {
  const cached = descriptors.get(format)
  if (cached) return cached
  if (!formats.includes(format)) throw invalidInput('Unknown pixel format')
  const descriptor = describeStorage(format)
  descriptors.set(format, descriptor)
  return descriptor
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
export const normalizedPixelFormat = (format: PixelFormat): PixelFormat => {
  if (isByteColorFormat(format)) return format
  const descriptor = pixelStorage(format)
  if (descriptor.layout === 'planar') return format
  return descriptor.channels === 1 ? 'gray8' : descriptor.channels === 4 ? 'rgba8' : 'rgb8'
}

// Select the reader once per pipeline, outside the sample loop. DataView
// defaults to big endian, including for unaligned rows and subarray inputs.
type SampleReader = (view: DataView, offset: number) => number
function sampleReader({ sampleType, bytesPerSample }: PixelStorageDescriptor): SampleReader {
  if (sampleType === 'floating-point') {
    if (bytesPerSample === 2) return (view, pos) => halfFloat(view.getUint16(pos))
    if (bytesPerSample === 4) return (view, pos) => view.getFloat32(pos)
    return (view, pos) => view.getFloat64(pos)
  }
  if (sampleType === 'signed-integer')
    return bytesPerSample === 1
      ? (view, pos) => view.getInt8(pos)
      : (view, pos) => view.getInt16(pos)
  if (bytesPerSample === 1) return (view, pos) => view.getUint8(pos)
  if (bytesPerSample === 2) return (view, pos) => view.getUint16(pos)
  if (bytesPerSample === 4) return (view, pos) => view.getUint32(pos)
  return (view, pos) => view.getUint32(pos) * 4_294_967_296 + view.getUint32(pos + 4)
}

function defaultDisplayRange({
  sampleType,
  bytesPerSample,
}: PixelStorageDescriptor): PixelSampleDisplayRange {
  if (sampleType === 'floating-point') return { black: 0, white: 1 }
  const levels = 2 ** (8 * bytesPerSample)
  return sampleType === 'signed-integer'
    ? { black: -levels / 2, white: levels / 2 - 1 }
    : { black: 0, white: levels - 1 }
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
  readonly expandedGrayMax?: number | undefined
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
  const normalized = normalizedPixelFormat(format)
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
  const numeric = pixelStorage(format)
  if (numeric.layout === 'planar' || format === 'rgb8' || format === 'rgba8')
    throw invalidInput(`Normalization does not support ${format} pixels`)
  if (invalidDisplayRanges(options.displayRanges, numeric.channels)) {
    throw invalidInput('Numeric normalization display ranges are invalid')
  }
  const sourceRowBytes = (width: number): number =>
    width * numeric.channels * numeric.bytesPerSample
  const fallbackRange = defaultDisplayRange(numeric)
  const sample = sampleReader(numeric)
  // Recover the integer before windowing. Scaling the thresholds instead loses
  // the midpoint of narrow windows when the expanded samples were rounded.
  const scale = (options.expandedGrayMax ?? fallbackRange.white) / fallbackRange.white
  const read: SampleReader =
    scale === 1 ? sample : (view, offset) => Math.round(sample(view, offset) * scale)
  const rounding: DisplayRounding =
    numeric.sampleType !== 'unsigned-integer' || numeric.bytesPerSample === 1
      ? 'quantum'
      : numeric.bytesPerSample === 2
        ? 'nearest'
        : 'floor'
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
        output[target] = displayByte(read(sourceView, source), range, rounding)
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
  rowAt: (y: number) => ByteRowBuffer,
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
  grayOutput?: 'gray8',
): AsyncGenerator<PixelBlock> {
  const stride = width * pixelStorage(format).channels
  const rowBytes = Math.ceil(stride / 4) * 4
  const outputStride = grayOutput ? width : rowBytes
  type Metadata = Pick<PixelBlock, 'colorSemantics' | 'displayRanges'>
  const ring = Array.from({ length: Math.min(height, 2 * radius + 1) }, () => {
    const properties: Metadata = {}
    return { ...byteRowBuffer(rowBytes), end: 0, properties }
  })
  const rowAt = (y: number) => {
    const row = ring[Math.min(height - 1, Math.max(0, y)) % ring.length]
    if (!row) throw invalidInput('Missing source row')
    return row
  }
  const capacity = Math.min(height, 16, Math.max(1, Math.floor(65536 / outputStride)))
  let output = byteRowBuffer(capacity * outputStride)
  let nextY = 0
  let outputRows = 0
  for await (const block of orderedPixelBlocks(blocks, width, height, format, signal)) {
    if (block.y + block.height <= first || block.y >= last) {
      nextY = block.y + block.height
      yield block
      continue
    }
    try {
      const properties: Metadata = grayOutput
        ? block.colorSemantics
          ? { colorSemantics: { ...block.colorSemantics, family: 'gray', alpha: 'none' } }
          : {}
        : {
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
          const center = rowAt(nextY)
          filter(rowAt, center, output, outputRows * outputStride, nextY)
          nextY++
          outputRows++
          if (outputRows === capacity || nextY === center.end) {
            let released = false
            yield {
              x: 0,
              y: nextY - outputRows,
              width,
              height: outputRows,
              stride: outputStride,
              format: grayOutput ?? format,
              data: output.data.subarray(0, outputRows * outputStride),
              ...center.properties,
              release: () => {
                released = true
              },
            }
            if (!released && nextY < height) output = byteRowBuffer(capacity * outputStride)
            outputRows = 0
          }
        }
      }
    } finally {
      block.release?.()
    }
  }
}
