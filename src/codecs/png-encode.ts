import type { EncodeRequest, ImageEncoder } from '../codec.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { iccColorSpace } from '../metadata.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { DeflateEncoder, DeflateInputBatch, DeflateOptions, ImageRuntime } from '../runtime.ts'
import { collectedImageSinks, type ImageSink } from '../sink.ts'
import { crc32 } from './crc32.ts'
import type { PngAcceleration, PngRowFilter } from './png.ts'
import { bytesPerPixel, scanlineBlockRows, signature } from './png-common.ts'
import { encoderOptions } from './png-options.ts'
import { getPaethOffsets, paethByte } from './png-paeth.ts'
import { collectIndexed, type Palette } from './png-quantize.ts'

const typeBytes = (type: string): Uint8Array => {
  if (type.length !== 4) throw new Error('PNG chunk types contain four bytes')
  return Uint8Array.from(type, (character) => character.charCodeAt(0))
}

const uint32Bytes = (value: number): Uint8Array => {
  const output = new Uint8Array(4)
  new DataView(output.buffer).setUint32(0, value)
  return output
}

type ChunkWriter = Pick<ImageSink, 'write'>

export const writeChunk = async (
  sink: ChunkWriter,
  type: string,
  data: Uint8Array,
  sequence?: number,
): Promise<void> => {
  const encodedType = typeBytes(type)
  const prefix = sequence === undefined ? undefined : uint32Bytes(sequence)
  await sink.write(uint32Bytes(data.byteLength + (prefix ? 4 : 0)))
  await sink.write(encodedType)
  if (prefix) await sink.write(prefix)
  await sink.write(data)
  await sink.write(
    uint32Bytes(prefix ? crc32(encodedType, prefix, data) : crc32(encodedType, data)),
  )
}

interface PngChunk {
  readonly type: string
  readonly data: Uint8Array
}

interface PngColorSignal extends PngChunk {
  readonly type: 'gAMA' | 'sRGB' | 'cICP' | 'cHRM'
}

export const writeHeader = async (
  sink: ChunkWriter,
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  ancillary: readonly PngChunk[],
): Promise<void> => {
  await sink.write(signature)
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = bitDepth
  header[9] = colorType
  await writeChunk(sink, 'IHDR', header)
  for (const chunk of ancillary) await writeChunk(sink, chunk.type, chunk.data)
}

const pngRenderingIntentCode = (intent: PixelColorSemantics['renderingIntent']): number => {
  if (intent === undefined || intent === 'perceptual') return 0
  if (intent === 'relative') return 1
  if (intent === 'saturation') return 2
  return 3
}

export const nativePngColorSignal = (
  semantics: PixelColorSemantics | undefined,
): PngColorSignal | undefined => {
  if (semantics === undefined) return undefined
  if (semantics.chromaticities !== undefined && semantics.primaries === 'unspecified') {
    const { whitePoint, primaries } = semantics.chromaticities
    if (
      !primaries ||
      semantics.transfer.kind !== 'unspecified' ||
      semantics.renderingIntent !== undefined ||
      (semantics.family !== 'rgb' && semantics.family !== 'gray') ||
      semantics.matrix !== 'identity' ||
      semantics.range !== 'full'
    )
      throw unsupportedOperation('PNG cannot represent these pixel chromaticities exactly')
    const data = new Uint8Array(32)
    const view = new DataView(data.buffer)
    let offset = 0
    for (const point of [whitePoint, ...primaries]) {
      const x = Math.round(point.x * 100_000)
      const y = Math.round(point.y * 100_000)
      if (x < 0 || y <= 0 || x + y > 100_000 || x / 100_000 !== point.x || y / 100_000 !== point.y)
        throw unsupportedOperation('PNG cannot represent the exact pixel chromaticity')
      view.setUint32(offset, x)
      view.setUint32(offset + 4, y)
      offset += 8
    }
    return { type: 'cHRM', data }
  }
  if (semantics.primaries === 'srgb' && semantics.transfer.kind === 'srgb') {
    return {
      type: 'sRGB',
      data: Uint8Array.of(pngRenderingIntentCode(semantics.renderingIntent)),
    }
  }
  if (
    (semantics.family === 'rgb' || semantics.family === 'gray') &&
    semantics.primaries === 'srgb' &&
    semantics.transfer.kind === 'linear' &&
    semantics.matrix === 'identity' &&
    semantics.range === 'full' &&
    semantics.renderingIntent === undefined
  ) {
    return { type: 'cICP', data: Uint8Array.of(1, 8, 0, 1) }
  }
  if (
    semantics.family === 'rgb' &&
    semantics.primaries === 'display-p3' &&
    semantics.transfer.kind === 'srgb' &&
    semantics.renderingIntent === undefined
  ) {
    return { type: 'cICP', data: Uint8Array.of(12, 13, 0, 1) }
  }
  if (
    semantics.primaries === 'unspecified' &&
    semantics.transfer.kind === 'gamma' &&
    semantics.renderingIntent === undefined
  ) {
    const encoded = Math.round(100_000 / semantics.transfer.exponent)
    if (
      encoded < 1 ||
      encoded > 0xffffffff ||
      !Number.isSafeInteger(encoded) ||
      100_000 / encoded !== semantics.transfer.exponent
    ) {
      throw unsupportedOperation('PNG cannot represent the exact pixel gamma exponent')
    }
    const data = new Uint8Array(4)
    new DataView(data.buffer).setUint32(0, encoded)
    return { type: 'gAMA', data }
  }
  if (
    semantics.primaries === 'unspecified' &&
    semantics.transfer.kind === 'unspecified' &&
    semantics.renderingIntent === undefined
  ) {
    return undefined
  }
  throw unsupportedOperation('PNG cannot represent the native pixel color semantics exactly')
}

const filteredMagnitudeTable = Uint8Array.from({ length: 256 }, (_entry, value) =>
  Math.min(value, 256 - value),
)

const filteredMagnitude = (value: number): number => filteredMagnitudeTable[value] ?? 0

const chooseAdaptiveFilter = (
  row: DataView,
  start: number,
  end: number,
  sub: number,
  up: number,
  average: number,
  paeth: number,
): 0 | 1 | 2 | 3 | 4 => {
  const best = Math.min(sub, up, average, paeth)
  // None wins ties. Stop summing its nonnegative magnitudes as soon as it loses.
  let none = 0
  for (let i = start; i < end; i += 1) {
    none += filteredMagnitude(row.getUint8(i))
    if (none > best) {
      if (sub === best) return 1
      if (up === best) return 2
      return average === best ? 3 : 4
    }
  }
  return 0
}

const paethOffsets = getPaethOffsets()

const applyFilterScanline = (
  source: Uint8Array,
  previous: Uint8Array,
  bytesPerPixel: number,
  output: Uint8Array,
  filter: 0 | 1 | 2 | 3,
): void => {
  output[0] = filter
  if (filter === 0) {
    output.set(source, 1)
    return
  }
  if (filter === 1) {
    output.set(source.subarray(0, bytesPerPixel), 1)
    for (let index = bytesPerPixel; index < source.byteLength; index += 1) {
      output[index + 1] = ((source[index] ?? 0) - (source[index - bytesPerPixel] ?? 0)) & 0xff
    }
    return
  }
  if (filter === 2) {
    for (let index = 0; index < source.byteLength; index += 1) {
      output[index + 1] = ((source[index] ?? 0) - (previous[index] ?? 0)) & 0xff
    }
    return
  }
  for (let index = 0; index < bytesPerPixel; index += 1) {
    const above = previous[index] ?? 0
    output[index + 1] = ((source[index] ?? 0) - (above >>> 1)) & 0xff
  }
  for (let index = bytesPerPixel; index < source.byteLength; index += 1) {
    const left = source[index - bytesPerPixel] ?? 0
    const above = previous[index] ?? 0
    output[index + 1] = ((source[index] ?? 0) - ((left + above) >>> 1)) & 0xff
  }
}

// A nonzero word may include up to three zero bytes. Scoring those bytes is exact.
const zeroPrefix = (row: DataView, limit: number): number => {
  let index = 0
  for (; index + 4 <= limit; index += 4) {
    if (row.getUint32(index) !== 0) return index
  }
  while (index < limit && row.getUint8(index) === 0) index += 1
  return index
}

// With two opaque RGBA8 rows, alpha contributes only to the first pixel:
// Sub has residual 255, Average 128, and Up and Paeth both zero. Score RGB
// together and leave the general filter to handle any alpha change. Unrolling
// the channels here recovers the cost of also compressing RGB.
const filterOpaqueRow = (
  source: Uint8Array,
  previous: Uint8Array,
  output: Uint8Array,
): 0 | 1 | 2 | 3 | 4 | undefined => {
  if (source[3] !== 255 || previous[3] !== 255) return
  const sourceView = new DataView(source.buffer, source.byteOffset, source.byteLength)
  const previousView = new DataView(previous.buffer, previous.byteOffset, previous.byteLength)
  const length = source.length
  let sub = 1,
    up = 0,
    average = 128,
    paethScore = 0
  output[4] = 0
  for (let i = 0; i < 3; i++) {
    const value = sourceView.getUint8(i)
    const above = previousView.getUint8(i)
    const residual = (value - above) & 255
    sub += filteredMagnitude(value)
    up += filteredMagnitude(residual)
    average += filteredMagnitude((value - (above >>> 1)) & 255)
    paethScore += filteredMagnitude(residual)
    output[i + 1] = residual
  }
  for (let i = 4; i < length; i += 4) {
    if (sourceView.getUint8(i + 3) !== 255 || previousView.getUint8(i + 3) !== 255) return
    output[i + 4] = 0
    {
      const value = sourceView.getUint8(i)
      const left = sourceView.getUint8(i - 4)
      const above = previousView.getUint8(i)
      const upperLeft = previousView.getUint8(i - 4)
      sub += filteredMagnitude((value - left) & 0xff)
      up += filteredMagnitude((value - above) & 0xff)
      const averageResidual = (value - ((left + above) >>> 1)) & 0xff
      average += filteredMagnitude(averageResidual)
      const residual = (value - paethByte(paethOffsets, left, above, upperLeft)) & 0xff
      output[i + 1] = residual
      paethScore += filteredMagnitude(residual)
    }
    {
      const value = sourceView.getUint8(i + 1)
      const left = sourceView.getUint8(i - 3)
      const above = previousView.getUint8(i + 1)
      const upperLeft = previousView.getUint8(i - 3)
      sub += filteredMagnitude((value - left) & 0xff)
      up += filteredMagnitude((value - above) & 0xff)
      const averageResidual = (value - ((left + above) >>> 1)) & 0xff
      average += filteredMagnitude(averageResidual)
      const residual = (value - paethByte(paethOffsets, left, above, upperLeft)) & 0xff
      output[i + 2] = residual
      paethScore += filteredMagnitude(residual)
    }
    {
      const value = sourceView.getUint8(i + 2)
      const left = sourceView.getUint8(i - 2)
      const above = previousView.getUint8(i + 2)
      const upperLeft = previousView.getUint8(i - 2)
      sub += filteredMagnitude((value - left) & 0xff)
      up += filteredMagnitude((value - above) & 0xff)
      const averageResidual = (value - ((left + above) >>> 1)) & 0xff
      average += filteredMagnitude(averageResidual)
      const residual = (value - paethByte(paethOffsets, left, above, upperLeft)) & 0xff
      output[i + 3] = residual
      paethScore += filteredMagnitude(residual)
    }
  }
  const filter = chooseAdaptiveFilter(sourceView, 0, length, sub, up, average, paethScore)
  if (filter === 4) output[0] = 4
  else applyFilterScanline(source, previous, 4, output, filter)
  return filter
}

const filterScanline = (
  source: Uint8Array,
  previous: Uint8Array,
  bytesPerPixel: number,
  output: Uint8Array,
  adaptive: boolean | 'paeth',
  predictAverage: boolean,
): 0 | 1 | 2 | 3 | 4 | undefined => {
  let filter: 0 | 1 | 2 | 3 | 4 = 0
  // An all-zero row gives None the lowest possible score and it wins all ties.
  if (adaptive === 'paeth') {
    output[0] = 4
    for (let i = 0; i < source.length; i++) {
      const left = i < bytesPerPixel ? 0 : (source[i - bytesPerPixel] ?? 0)
      const corner = i < bytesPerPixel ? 0 : (previous[i - bytesPerPixel] ?? 0)
      output[i + 1] = (source[i] ?? 0) - paethByte(paethOffsets, left, previous[i] ?? 0, corner)
    }
    return 4
  }
  if (adaptive) {
    const sourceView = new DataView(source.buffer, source.byteOffset, source.byteLength)
    const prefix = zeroPrefix(sourceView, source.byteLength)
    if (prefix === source.byteLength) return undefined
    const previousView = new DataView(previous.buffer, previous.byteOffset, previous.byteLength)
    let sub = 0
    let up = 0
    let average = 0
    let paethScore = 0
    const length = source.byteLength
    for (let index = 0; index < bytesPerPixel && index < length; index += 1) {
      const value = source[index] ?? 0
      const above = previous[index] ?? 0
      const residual = (value - above) & 0xff
      sub += filteredMagnitude(value)
      up += filteredMagnitude(residual)
      average += filteredMagnitude((value - Math.floor(above / 2)) & 0xff)
      output[index + 1] = predictAverage ? value - (above >>> 1) : residual
      paethScore += filteredMagnitude(residual)
    }
    // Beyond the last nonzero byte, Left and the Paeth corner can still
    // contribute for one more pixel.
    const start = Math.max(bytesPerPixel, zeroPrefix(previousView, prefix))
    let end = length
    while (
      end - 4 >= start &&
      (sourceView.getUint32(end - 4) | previousView.getUint32(end - 4)) === 0
    ) {
      end -= 4
    }
    end = Math.min(length, end + bytesPerPixel)
    output.fill(0, bytesPerPixel + 1, start + 1)
    output.fill(0, end + 1)
    for (let index = start; index < end; index += 1) {
      const value = sourceView.getUint8(index)
      const left = sourceView.getUint8(index - bytesPerPixel)
      const above = previousView.getUint8(index)
      const upperLeft = previousView.getUint8(index - bytesPerPixel)
      sub += filteredMagnitude((value - left) & 0xff)
      up += filteredMagnitude((value - above) & 0xff)
      const averageResidual = (value - ((left + above) >>> 1)) & 0xff
      average += filteredMagnitude(averageResidual)
      const residual = (value - paethByte(paethOffsets, left, above, upperLeft)) & 0xff
      output[index + 1] = predictAverage ? averageResidual : residual
      paethScore += filteredMagnitude(residual)
    }
    filter = chooseAdaptiveFilter(sourceView, prefix, end, sub, up, average, paethScore)
    // Keep the residuals already written while scoring when the prediction was right.
    if (filter === (predictAverage ? 3 : 4)) {
      output[0] = filter
      return filter
    }
    if (filter === 4) {
      output[0] = 4
      for (let index = 0; index < end; index += 1) {
        const left = index < bytesPerPixel ? 0 : sourceView.getUint8(index - bytesPerPixel)
        const corner = index < bytesPerPixel ? 0 : previousView.getUint8(index - bytesPerPixel)
        output[index + 1] =
          sourceView.getUint8(index) -
          paethByte(paethOffsets, left, previousView.getUint8(index), corner)
      }
      return filter
    }
  }
  applyFilterScanline(source, previous, bytesPerPixel, output, filter)
  return filter
}

// Keep the original 16 KiB IDAT grid and the short output at the end of each
// native input write when the Node adapter supplies wider output pages.
const frameNativeOutput = (write: (chunk: Uint8Array) => Promise<void>) => {
  const pageBytes = 16 * 1024
  let pageOffset = 0
  return async (chunk: Uint8Array): Promise<void> => {
    for (let start = 0; start < chunk.length; ) {
      const length = Math.min(pageBytes - pageOffset, chunk.length - start)
      await write(chunk.subarray(start, start + length))
      pageOffset = (pageOffset + length) % pageBytes
      start += length
    }
  }
}

const shortBatchBytes = 8 * 1024

// With zlib's default memory level a non-final level-six block holds 16,383
// literals or matches. An 8 KiB group can complete at
// most one block, even with lookahead. Each resulting partial IDAT therefore
// ends at the same compressed byte as in the individual non-flushing writes.
const writeShortInputBatch: DeflateInputBatch['write'] = (entries, write, done) => {
  let cursor = 0
  let scratch: Uint8Array | undefined
  const next = (error?: Error | null): void => {
    const first = entries[cursor++]
    if (error || !first) {
      done(error)
      return
    }
    let bytes = first.chunk
    let length = bytes.length
    let following = entries[cursor]
    if (following && length + following.chunk.length <= shortBatchBytes) {
      scratch ??= new Uint8Array(shortBatchBytes)
      scratch.set(bytes)
      do {
        scratch.set(following.chunk, length)
        length += following.chunk.length
        following = entries[++cursor]
      } while (following && length + following.chunk.length <= scratch.length)
      bytes = scratch.subarray(0, length)
    }
    write(bytes, next)
  }
  next()
}

export class PngEncoder implements ImageEncoder {
  readonly #sink: ChunkWriter | undefined
  readonly #deflater: DeflateEncoder
  readonly #width: number
  readonly #height: number
  readonly #format: PixelFormat
  readonly #channels: number
  readonly #adaptiveFiltering: boolean | 'paeth'
  readonly #previousRow: Uint8Array
  #opaque: OpaqueRgbTrial | undefined
  #filterOpaque = false
  #acceleratedFilter: PngRowFilter | undefined
  #lastFilter = 4
  #expectedY = 0
  #finished = false

  constructor(
    sink: ChunkWriter | undefined,
    deflater: DeflateEncoder,
    width: number,
    height: number,
    format: PixelFormat,
    adaptiveFiltering: boolean | 'paeth',
    acceleratedFilter: PngRowFilter | undefined,
    opaque?: OpaqueRgbTrial,
  ) {
    this.#sink = sink
    this.#deflater = deflater
    this.#width = width
    this.#height = height
    this.#format = format
    this.#channels = bytesPerPixel(format)
    this.#adaptiveFiltering = adaptiveFiltering
    this.#previousRow = new Uint8Array(width * this.#channels)
    this.#acceleratedFilter = acceleratedFilter
    this.#opaque = opaque
  }

  async write(block: PixelBlock): Promise<void> {
    if (this.#finished) throw new Error('Cannot write to a finished PNG encoder')
    try {
      if (
        block.x !== 0 ||
        block.y !== this.#expectedY ||
        block.width !== this.#width ||
        block.height < 1 ||
        block.y + block.height > this.#height ||
        block.format !== this.#format
      ) {
        throw invalidInput('PNG encoder requires ordered, full-width pixel blocks')
      }
      const rowBytes = this.#width * this.#channels
      if (
        block.stride < rowBytes ||
        block.data.byteLength < block.stride * (block.height - 1) + rowBytes
      ) {
        throw invalidInput('PNG encoder pixel block data is truncated')
      }

      for (let firstRow = 0; firstRow < block.height; firstRow += scanlineBlockRows) {
        const rows = Math.min(scanlineBlockRows, block.height - firstRow)
        if (this.#opaque && !smoothBatch(block, firstRow, rows)) {
          if (firstRow + block.y > 0) {
            await this.#opaque.stop()
            // The rest of the image can still use the faster filter until alpha changes.
            this.#filterOpaque = true
          }
          this.#opaque = undefined
        }
        const length = (rowBytes + 1) * rows
        let scanlines: Uint8Array
        if (this.#acceleratedFilter) {
          const transfer = this.#acceleratedFilter.transfersOutput
          scanlines = this.#acceleratedFilter.filter(
            block.data.subarray(firstRow * block.stride),
            block.stride,
            rows,
            transfer ? this.#deflater.inputBuffer?.(length) : undefined,
          )
          // A short write may return while zlib still holds the filter's scratch.
          if (!transfer) scanlines = Uint8Array.from(scanlines)
        } else {
          scanlines = this.#deflater.inputBuffer?.(length) ?? new Uint8Array(length)
          let previous = this.#previousRow
          for (let row = 0; row < rows; row += 1) {
            const sourceOffset = (firstRow + row) * block.stride
            const source = block.data.subarray(sourceOffset, sourceOffset + rowBytes)
            const output = scanlines.subarray(row * (rowBytes + 1), (row + 1) * (rowBytes + 1))
            const opaqueFilter =
              this.#opaque || this.#filterOpaque
                ? filterOpaqueRow(source, previous, output)
                : undefined
            if (this.#filterOpaque && opaqueFilter === undefined) this.#filterOpaque = false
            const filter =
              opaqueFilter ??
              filterScanline(
                source,
                previous,
                this.#channels,
                output,
                this.#adaptiveFiltering,
                this.#lastFilter === 3,
              )
            if (filter === undefined) output.fill(0)
            this.#lastFilter = filter ?? 0
            previous = source
          }
          // The input block owns these rows until write returns. Only its last row crosses a batch.
          this.#previousRow.set(previous)
        }
        if (this.#opaque && !(await this.#opaque.write(block, firstRow, rows, scanlines))) {
          this.#opaque = undefined
        }
        await this.#deflater.write(scanlines)
      }
      this.#expectedY += block.height
    } catch (error) {
      if (this.#acceleratedFilter) {
        this.#finished = true
        this.#releaseFilter()
      }
      throw error
    }
  }

  async finish(): Promise<void> {
    if (this.#finished) throw new Error('PNG encoder is already finished')
    this.#finished = true
    try {
      if (this.#expectedY !== this.#height) {
        throw invalidInput(`PNG encoder received ${this.#expectedY} of ${this.#height} rows`)
      }
      await this.#deflater.finish()
      if (this.#sink) await writeChunk(this.#sink, 'IEND', new Uint8Array())
      await this.#opaque?.finish()
    } finally {
      this.#releaseFilter()
    }
  }

  async abort(reason: unknown): Promise<void> {
    this.#finished = true
    try {
      await Promise.all([this.#deflater.abort(reason), this.#opaque?.abort(reason)])
    } finally {
      this.#releaseFilter()
    }
  }

  #releaseFilter(): void {
    this.#acceleratedFilter?.release()
    this.#acceleratedFilter = undefined
  }
}

// Holds encoded bytes until all alternatives have made their size comparisons.
class StagedOutput implements ChunkWriter {
  readonly #target: ChunkWriter
  #chunks: Uint8Array[] = []
  #state: 'staging' | 'passing' | 'discarded' = 'staging'
  #stagedBytes = 0
  #holds = 1

  constructor(target: ChunkWriter) {
    this.#target = target
  }

  get stagedBytes(): number {
    return this.#stagedBytes
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (this.#state === 'passing') return this.#target.write(chunk)
    if (this.#state === 'discarded') return
    this.#chunks.push(chunk.slice())
    this.#stagedBytes += chunk.byteLength
  }

  hold(): void {
    this.#holds += 1
  }

  async release(alternative?: StagedOutput): Promise<void> {
    if (alternative && alternative.#stagedBytes < this.#stagedBytes) {
      this.#chunks = alternative.#chunks
      this.#stagedBytes = alternative.#stagedBytes
    }
    if (--this.#holds > 0) return
    // Deflate output can arrive while earlier chunks flush, so flush until nothing is left.
    while (this.#chunks.length > 0) {
      const chunks = this.#chunks
      this.#chunks = []
      for (const chunk of chunks) await this.#target.write(chunk)
    }
    this.#state = 'passing'
  }

  discard(): void {
    this.#stagedBytes = Infinity
    this.#chunks = []
    this.#state = 'discarded'
  }
}

const opaqueBudget = 64 * 1024

// Only try a second deflater for smooth gradients. Sparse edges, flat fills and
// photos rarely recover the extra compression work. This is only a cost test.
const smoothRow = (block: PixelBlock, y: number): boolean => {
  const row = block.data
  const middle = y * block.stride + (block.width >>> 1) * 4
  let changes = 0
  let edges = 0
  for (let i = middle - 128; i < middle + 128; i += 4) {
    if (row[i + 3] !== 255) return false
    const delta = Math.max(
      Math.abs((row[i] ?? 0) - (row[i - 4] ?? 0)),
      Math.abs((row[i + 1] ?? 0) - (row[i - 3] ?? 0)),
      Math.abs((row[i + 2] ?? 0) - (row[i - 2] ?? 0)),
    )
    if (delta > 0) changes++
    if (delta > 2 && ++edges > 8) return false
  }
  return changes >= 8
}

// Sample the same rows regardless of how the decoder partitions its output.
// A photo below a smooth banner should not pay for a second compression pass.
const smoothBatch = (block: PixelBlock, firstRow: number, rows: number): boolean => {
  for (let y = firstRow; y < firstRow + rows; y++) {
    const imageY = block.y + y
    if (imageY % scanlineBlockRows === 0 && !smoothRow(block, y)) return false
  }
  return true
}

// A second, compressed candidate shares the existing palette staging window.
// On a mismatch or budget overflow the original RGBA stream continues, even
// when the palette has already seen a 257th color.
class OpaqueRgbTrial {
  readonly #primary: StagedOutput
  readonly #output: StagedOutput
  readonly #runtime: ImageRuntime
  readonly #height: number
  readonly #ancillary: readonly PngChunk[]
  #deflater: DeflateEncoder | undefined

  constructor(
    primary: StagedOutput,
    sink: ChunkWriter,
    runtime: ImageRuntime,
    height: number,
    ancillary: readonly PngChunk[],
  ) {
    this.#primary = primary
    this.#output = new StagedOutput(sink)
    this.#runtime = runtime
    this.#height = height
    this.#ancillary = ancillary
  }

  #pack(
    block: PixelBlock,
    firstRow: number,
    rows: number,
    filtered: Uint8Array,
  ): Uint8Array | undefined {
    const { width, data, stride } = block
    // Each PNG predictor operates on one channel. Keep the same filter byte
    // and RGB residuals, checking every unfiltered alpha as we pack the rows.
    const length = (width * 3 + 1) * rows
    const rgb = this.#deflater?.inputBuffer?.(length) ?? new Uint8Array(length)
    const source = new DataView(filtered.buffer, filtered.byteOffset, filtered.length)
    const target = new DataView(rgb.buffer, rgb.byteOffset, length)
    let src = 0
    let dst = 0
    for (let y = firstRow; y < firstRow + rows; y++) {
      rgb[dst++] = filtered[src++] ?? 0
      const end = y * stride + width * 4
      for (let alpha = y * stride + 3; alpha < end; alpha += 4) {
        if (data[alpha] !== 255) return
        target.setUint16(dst, source.getUint16(src))
        target.setUint8(dst + 2, source.getUint8(src + 2))
        dst += 3
        src += 4
      }
    }
    return rgb
  }

  async write(
    block: PixelBlock,
    firstRow: number,
    rows: number,
    filtered: Uint8Array,
  ): Promise<boolean> {
    if (this.#primary.stagedBytes > opaqueBudget || this.#output.stagedBytes > opaqueBudget) {
      return this.stop()
    }
    try {
      const rgb = this.#pack(block, firstRow, rows, filtered)
      if (!rgb) return this.stop()
      if (!this.#deflater) {
        await writeHeader(this.#output, block.width, this.#height, 8, 2, this.#ancillary)
        const deflater = this.#runtime.createDeflateEncoder(
          { level: 6, strategy: 'default' },
          async (chunk) => {
            if (this.#output.stagedBytes + chunk.length + 12 > opaqueBudget) this.#output.discard()
            else await writeChunk(this.#output, 'IDAT', chunk)
          },
          (block.width * 3 + 1) * scanlineBlockRows,
        )
        this.#deflater = deflater.ownedInput ?? deflater
        this.#primary.hold()
      }
      await this.#deflater.write(rgb)
      return true
    } catch (error) {
      return this.stop(error)
    }
  }

  async stop(reason: unknown = new Error('PNG RGB candidate no longer eligible')): Promise<false> {
    const held = this.#deflater !== undefined
    await this.abort(reason)
    if (held) await this.#primary.release()
    return false
  }

  async abort(reason: unknown): Promise<void> {
    this.#output.discard()
    try {
      await this.#deflater?.abort(reason)
    } catch {
      // A failed optional deflater must not replace the primary output or error.
    }
    this.#deflater = undefined
  }

  async finish(): Promise<void> {
    if (!this.#deflater) return
    try {
      await this.#deflater.finish()
      await writeChunk(this.#output, 'IEND', new Uint8Array())
    } catch (error) {
      await this.abort(error)
    }
    this.#deflater = undefined
    const eligible =
      this.#primary.stagedBytes <= opaqueBudget && this.#output.stagedBytes <= opaqueBudget
    await this.#primary.release(eligible ? this.#output : undefined)
  }
}

const paletteSlots = 1024

// Encodes the RGB or RGBA stream as usual and an 8-bit palette-index stream beside it. Both are
// held as compressed bytes until the image needs a 257th color, when the index stream stops and
// the held RGB or RGBA output is released. At the end, the smaller complete file is written.
class PngPaletteEncoder implements ImageEncoder {
  readonly #sink: ChunkWriter
  readonly #staged: StagedOutput
  readonly #truecolor: PngEncoder
  readonly #width: number
  readonly #height: number
  readonly #rgba: boolean
  readonly #ancillary: readonly PngChunk[]
  readonly #keys = new Int32Array(paletteSlots)
  // Palette index plus one; zero marks an empty slot.
  readonly #slots = new Uint16Array(paletteSlots)
  readonly #paletteKeys = new Int32Array(256)
  readonly #runtime: ImageRuntime
  readonly #level: number
  #indexing = true
  // Index rows collect here across blocks, since some decoders write one row at a time.
  #pendingRows: Uint8Array | undefined
  #blankRows: Uint8Array | undefined
  #pendingCount = 0
  // Created after the first 32 rows fit in the palette, so most photos never open a second stream.
  #indexDeflater: DeflateEncoder | undefined
  // One batch compresses while the next is indexed, so decoding does not wait for each batch.
  #indexWrite: Promise<void> | undefined
  #indexChunks: Uint8Array[] = []
  #indexBytes = 0
  #colors = 0

  constructor(
    sink: ChunkWriter,
    staged: StagedOutput,
    truecolor: PngEncoder,
    runtime: ImageRuntime,
    level: number,
    width: number,
    height: number,
    rgba: boolean,
    ancillary: readonly PngChunk[],
  ) {
    this.#sink = sink
    this.#staged = staged
    this.#truecolor = truecolor
    this.#width = width
    this.#height = height
    this.#rgba = rgba
    this.#ancillary = ancillary
    this.#runtime = runtime
    this.#level = level
  }

  async write(block: PixelBlock): Promise<void> {
    // The RGB or RGBA encoder validates the block before its pixels are indexed.
    await this.#truecolor.write(block)
    if (!this.#indexing) return
    const rowBytes = this.#width + 1
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    // New index rows are zero-filled. A black RGB or transparent black RGBA
    // block needs no writes when that color occupies the first palette slot.
    const pixelRowBytes = this.#width * (this.#rgba ? 4 : 3)
    const length = block.height * pixelRowBytes
    const blank =
      block.stride === pixelRowBytes &&
      this.#paletteKeys[0] === 0 &&
      zeroPrefix(view, length) === length
    if (blank && this.#colors === 0) this.#paletteIndex(0)
    if (!blank) this.#blankRows = undefined
    for (let row = 0; row < block.height; row += 1) {
      if (!blank) {
        this.#pendingRows ??= new Uint8Array(rowBytes * scanlineBlockRows)
        const scanlines = this.#pendingRows
        const output = this.#pendingCount * rowBytes + 1
        const indexed = this.#rgba
          ? this.#indexRgbaRow(view, row * block.stride, scanlines, output)
          : this.#indexRgbRow(view, row * block.stride, scanlines, output)
        if (!indexed) {
          await this.#stopIndexing()
          return
        }
      }
      this.#pendingCount += 1
      if (this.#pendingCount === scanlineBlockRows) await this.#writePendingRows()
    }
  }

  async #writePendingRows(): Promise<void> {
    if (this.#pendingCount === 0) return
    const length = this.#pendingCount * (this.#width + 1)
    // Only the final batch can be partial. A blank batch is never mutated.
    let scanlines = this.#pendingRows
    if (!scanlines) {
      this.#blankRows ??= new Uint8Array(length)
      scanlines = this.#blankRows
    }
    this.#pendingRows = undefined
    this.#pendingCount = 0
    this.#indexDeflater ??= this.#runtime.createDeflateEncoder(
      { level: this.#level, strategy: 'default' },
      async (chunk) => {
        this.#indexChunks.push(chunk.slice())
        this.#indexBytes += chunk.byteLength
      },
    )
    await this.#indexWrite
    const write = this.#indexDeflater.write(scanlines.subarray(0, length))
    // A failed write is reported by the next await of #indexWrite, or dropped on abort.
    write.catch(() => undefined)
    this.#indexWrite = write
  }

  async finish(): Promise<void> {
    await this.#truecolor.finish()
    if (!this.#indexing) return
    await this.#writePendingRows()
    this.#blankRows = undefined
    await this.#indexWrite
    this.#indexWrite = undefined
    this.#indexing = false
    const deflater = this.#indexDeflater
    this.#indexDeflater = undefined
    if (!deflater) {
      await this.#staged.release()
      return
    }
    await deflater.finish()

    const colors = this.#colors
    let transparent = 0
    if (this.#rgba) {
      for (let index = 0; index < colors; index += 1) {
        if (((this.#paletteKeys[index] ?? 0) & 0xff) !== 0xff) transparent = index + 1
      }
    }
    let paletteBytes = signature.byteLength + 25 + 12 + colors * 3 + 12
    if (transparent > 0) paletteBytes += 12 + transparent
    for (const chunk of this.#ancillary) paletteBytes += 12 + chunk.data.byteLength
    paletteBytes += this.#indexChunks.length * 12 + this.#indexBytes
    if (paletteBytes >= this.#staged.stagedBytes) {
      this.#indexChunks = []
      await this.#staged.release()
      return
    }

    this.#staged.discard()
    const palette = new Uint8Array(colors * 3)
    const alpha = new Uint8Array(transparent)
    const shift = this.#rgba ? 8 : 0
    for (let index = 0; index < colors; index += 1) {
      const key = this.#paletteKeys[index] ?? 0
      palette[index * 3] = (key >>> (16 + shift)) & 0xff
      palette[index * 3 + 1] = (key >>> (8 + shift)) & 0xff
      palette[index * 3 + 2] = (key >>> shift) & 0xff
      if (index < transparent) alpha[index] = key & 0xff
    }
    await writeHeader(this.#sink, this.#width, this.#height, 8, 3, this.#ancillary)
    await writeChunk(this.#sink, 'PLTE', palette)
    if (transparent > 0) await writeChunk(this.#sink, 'tRNS', alpha)
    const chunks = this.#indexChunks
    this.#indexChunks = []
    for (const chunk of chunks) await writeChunk(this.#sink, 'IDAT', chunk)
    await writeChunk(this.#sink, 'IEND', new Uint8Array())
  }

  async abort(reason: unknown): Promise<void> {
    this.#indexing = false
    this.#pendingRows = undefined
    this.#blankRows = undefined
    this.#indexWrite = undefined
    const deflater = this.#indexDeflater
    this.#indexDeflater = undefined
    this.#indexChunks = []
    this.#staged.discard()
    try {
      await this.#truecolor.abort(reason)
    } finally {
      await deflater?.abort(reason)
    }
  }

  async #stopIndexing(): Promise<void> {
    this.#indexing = false
    this.#pendingRows = undefined
    this.#blankRows = undefined
    this.#indexWrite = undefined
    const deflater = this.#indexDeflater
    this.#indexDeflater = undefined
    this.#indexChunks = []
    if (deflater) await deflater.abort(new Error('PNG output has more than 256 colors'))
    await this.#staged.release()
  }

  // DataView reads keep the color key a small integer and measured 2.5x faster than byte reads.
  #indexRgbaRow(view: DataView, offset: number, output: Uint8Array, outputOffset: number): boolean {
    let lastKey = view.getInt32(offset)
    let lastIndex = this.#paletteIndex(lastKey)
    if (lastIndex < 0) return false
    output[outputOffset] = lastIndex
    const end = outputOffset + this.#width
    for (let x = outputOffset + 1, index = offset + 4; x < end; x += 1, index += 4) {
      const key = view.getInt32(index)
      if (key !== lastKey) {
        lastIndex = this.#paletteIndex(key)
        if (lastIndex < 0) return false
        lastKey = key
      }
      output[x] = lastIndex
    }
    return true
  }

  #indexRgbRow(view: DataView, offset: number, output: Uint8Array, outputOffset: number): boolean {
    let lastKey = (view.getUint16(offset) << 8) | view.getUint8(offset + 2)
    let lastIndex = this.#paletteIndex(lastKey)
    if (lastIndex < 0) return false
    output[outputOffset] = lastIndex
    const end = outputOffset + this.#width
    for (let x = outputOffset + 1, index = offset + 3; x < end; x += 1, index += 3) {
      const key = (view.getUint16(index) << 8) | view.getUint8(index + 2)
      if (key !== lastKey) {
        lastIndex = this.#paletteIndex(key)
        if (lastIndex < 0) return false
        lastKey = key
      }
      output[x] = lastIndex
    }
    return true
  }

  // Returns the color's palette index, adding it when there is room, or -1 for a 257th color.
  #paletteIndex(key: number): number {
    const keys = this.#keys
    const slots = this.#slots
    let slot = Math.imul(key, 0x9e3779b1) >>> 22
    let entry = slots[slot] ?? 0
    while (entry !== 0) {
      if (keys[slot] === key) return entry - 1
      slot = (slot + 1) & (paletteSlots - 1)
      entry = slots[slot] ?? 0
    }
    const index = this.#colors
    if (index === 256) return -1
    this.#colors = index + 1
    keys[slot] = key
    slots[slot] = index + 1
    this.#paletteKeys[index] = key
    return index
  }
}

export const writePalette = async (sink: ChunkWriter, { rgb, alpha }: Palette) => {
  await writeChunk(sink, 'PLTE', rgb)
  let end = alpha.length
  while (end && alpha[end - 1] === 255) end--
  if (end) await writeChunk(sink, 'tRNS', alpha.subarray(0, end))
}

// Only the ordinary candidate may start streaming when the staging cap
// is reached. Alternative streams are then ineligible, even if smaller.
const optimizeFilters = async (
  sink: ImageSink,
  request: EncodeRequest,
  accelerations: readonly PngAcceleration[],
  level: number,
  palette: boolean,
): Promise<ImageEncoder> => {
  const maxBytes = 16 * 1024 * 1024
  const outputs: StagedOutput[] = []
  const encoders: ImageEncoder[] = []
  let streaming = false
  const abort = async (reason: unknown) => {
    await Promise.allSettled(encoders.map((e) => e.abort?.(reason)))
  }
  try {
    for (const filter of [undefined, false, 'paeth'] as const) {
      const staged = new StagedOutput(sink)
      outputs.push(staged)
      const target: ImageSink = {
        async write(chunk) {
          if (staged.stagedBytes + chunk.length > maxBytes || (streaming && filter !== undefined)) {
            if (filter !== undefined) {
              staged.discard()
              return
            }
            if (!streaming) {
              streaming = true
              await staged.release()
            }
          }
          await staged.write(chunk)
        },
        async close() {},
        async abort() {
          staged.discard()
        },
      }
      if (collectedImageSinks.has(sink)) collectedImageSinks.add(target)
      encoders.push(
        await createPngEncoder(
          target,
          {
            ...request,
            options: { compressionLevel: level, palette: filter === undefined && palette },
          },
          filter === undefined ? accelerations : [],
          filter,
        ),
      )
    }
  } catch (error) {
    await abort(error)
    throw error
  }
  return {
    async write(block) {
      for (const encoder of encoders) await encoder.write(block)
    },
    async finish() {
      for (const encoder of encoders) await encoder.finish()
      if (streaming) return
      const best = outputs.reduce((a, b) => (b.stagedBytes < a.stagedBytes ? b : a))
      await best.release()
    },
    abort,
  }
}

export const createPngEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
  accelerations: readonly PngAcceleration[] = [],
  filter?: false | 'paeth',
): Promise<ImageEncoder> => {
  if (
    !Number.isSafeInteger(request.width) ||
    !Number.isSafeInteger(request.height) ||
    request.width < 1 ||
    request.height < 1 ||
    request.width > 0xffffffff ||
    request.height > 0xffffffff
  ) {
    throw invalidInput(`Invalid PNG output dimensions: ${request.width}x${request.height}`)
  }
  bytesPerPixel(request.pixelFormat)
  const { level, palette, optimize, quantize } = encoderOptions(request.options)
  const runtime = request.runtime
  if (!runtime) throw unsupportedOperation('PNG encoding requires a runtime compression provider')
  if (optimize && level !== 0) return optimizeFilters(sink, request, accelerations, level, palette)
  const semantics = request.colorSemantics
  const sourceProfilePixels =
    semantics?.primaries === 'source-profile' || semantics?.transfer.kind === 'source-profile'
  if (sourceProfilePixels && (semantics.provenance !== 'icc' || !request.metadata?.icc)) {
    throw unsupportedOperation(
      'PNG source-profile pixels require an explicitly preserved ICC profile',
    )
  }
  if (semantics?.provenance === 'icc' && !request.metadata?.icc) {
    throw unsupportedOperation(
      'PNG ICC pixel semantics require an explicitly preserved ICC profile',
    )
  }
  const ancillary: PngChunk[] = []
  const icc = request.metadata?.icc
  // When cICP takes precedence, a kept ICC profile is only the fallback.
  if (!icc || semantics?.provenance === 'container-signaled') {
    const native = nativePngColorSignal(semantics)
    if (native)
      ancillary.push(
        icc && native.type === 'sRGB' ? { type: 'cICP', data: Uint8Array.of(1, 13, 0, 1) } : native,
      )
  }
  if (icc) {
    const colorSpace = iccColorSpace(icc)
    if (
      colorSpace === 'other' ||
      ((request.pixelFormat === 'gray8' || request.pixelFormat === 'gray16') &&
        colorSpace !== 'gray') ||
      (request.pixelFormat !== 'gray8' && request.pixelFormat !== 'gray16' && colorSpace !== 'rgb')
    ) {
      throw invalidInput('Preserved ICC profile does not match PNG output pixels')
    }
    const name = Uint8Array.of(
      0x50,
      0x75,
      0x72,
      0x65,
      0x4a,
      0x73,
      0x49,
      0x6d,
      0x61,
      0x67,
      0x65,
      0,
      0,
    )
    const compressed = await runtime.deflate(icc, {
      level: 6,
      strategy: 'default',
    })
    const payload = new Uint8Array(name.byteLength + compressed.byteLength)
    payload.set(name)
    payload.set(compressed, name.byteLength)
    ancillary.push({ type: 'iCCP', data: payload })
  }
  if (request.metadata?.exif) ancillary.push({ type: 'eXIf', data: request.metadata.exif })

  if (quantize) {
    if (icc && request.pixelFormat === 'gray8')
      throw unsupportedOperation('Indexed PNG cannot preserve a grayscale ICC profile')
    const collector = collectIndexed(
      request,
      1,
      quantize,
      async (colors) => {
        await writeHeader(sink, request.width, request.height, 8, 3, ancillary)
        await writePalette(sink, colors)
        const deflater = runtime.createDeflateEncoder({ level, strategy: 'default' }, (chunk) =>
          writeChunk(sink, 'IDAT', chunk),
        )
        const encoder = new PngEncoder(
          sink,
          deflater,
          request.width,
          request.height,
          'gray8',
          false,
          undefined,
        )
        return {
          async frame() {
            return encoder
          },
          async finish() {},
          abort: (reason) => encoder.abort(reason),
        }
      },
      false,
    )
    const frame = await collector.frame({ durationMs: 0 })
    return {
      write: (block) => frame.write(block),
      async finish() {
        await frame.finish()
        await collector.finish()
      },
      abort: async (reason) => collector.abort?.(reason),
    }
  }
  let acceleratedFilter: PngRowFilter | undefined
  for (const acceleration of accelerations) {
    if (!acceleration.encode) continue
    acceleratedFilter = await acceleration.encode({
      width: request.width,
      height: request.height,
      pixelFormat: request.pixelFormat,
      adaptiveFiltering: level !== 0,
    })
    if (acceleratedFilter) break
  }

  try {
    const indexed = palette && (request.pixelFormat === 'rgb8' || request.pixelFormat === 'rgba8')
    const staged = indexed ? new StagedOutput(sink) : undefined
    const output = staged ?? sink
    const bitDepth = request.pixelFormat.endsWith('16') ? 16 : 8
    const storageChannels =
      request.pixelFormat === 'gray8' || request.pixelFormat === 'gray16'
        ? 1
        : request.pixelFormat === 'rgb8' || request.pixelFormat === 'rgb16'
          ? 3
          : 4
    const colorType = storageChannels === 1 ? 0 : storageChannels === 3 ? 2 : 6
    await writeHeader(output, request.width, request.height, bitDepth, colorType, ancillary)
    const options: DeflateOptions = {
      level,
      strategy: filter === undefined && request.pixelFormat === 'rgb8' ? 'rle' : 'default',
    }
    const onData = (chunk: Uint8Array): Promise<void> => writeChunk(output, 'IDAT', chunk)
    const scanlineBytes = 1 + request.width * bytesPerPixel(request.pixelFormat)
    const filteredBytes = scanlineBytes * request.height
    const parallel =
      request.threads === undefined
        ? undefined
        : await runtime.createParallelDeflateEncoder?.(
            options,
            onData,
            request.threads,
            filteredBytes,
          )
    const inputBlockBytes =
      !acceleratedFilter || acceleratedFilter.transfersOutput
        ? scanlineBytes * Math.min(scanlineBlockRows, request.height)
        : undefined
    const bufferedBytes = level === 6 ? (inputBlockBytes ?? 0) : 0
    const deflater: DeflateEncoder =
      parallel ??
      runtime.createDeflateEncoder(
        options,
        onData,
        inputBlockBytes,
        bufferedBytes && scanlineBytes <= 2048
          ? {
              write: writeShortInputBatch,
              singleBlock: filteredBytes <= shortBatchBytes,
            }
          : undefined,
        bufferedBytes >= 128 * 1024 && collectedImageSinks.has(sink)
          ? frameNativeOutput(onData)
          : undefined,
      )
    const truecolor = new PngEncoder(
      output,
      inputBlockBytes ? (deflater.ownedInput ?? deflater) : deflater,
      request.width,
      request.height,
      request.pixelFormat,
      filter ?? level !== 0,
      acceleratedFilter,
      // Limit a trial to one 32-row RGB batch of at most 192 KiB plus filter
      // bytes, and keep uncompressed and full-size exports on the normal path.
      staged &&
        staged.stagedBytes <= opaqueBudget &&
        level === 6 &&
        request.pixelFormat === 'rgba8' &&
        request.width >= 128 &&
        request.width <= 2048 &&
        request.height >= scanlineBlockRows &&
        request.width * request.height <= 4 * 1024 * 1024 &&
        // On one CPU the extra deflate stream competes with the row filter.
        (runtime.availableParallelism?.() ?? 1) > 1
        ? new OpaqueRgbTrial(staged, sink, runtime, request.height, ancillary)
        : undefined,
    )
    if (!staged) return truecolor
    return new PngPaletteEncoder(
      sink,
      staged,
      truecolor,
      runtime,
      level,
      request.width,
      request.height,
      request.pixelFormat === 'rgba8',
      ancillary,
    )
  } catch (error) {
    acceleratedFilter?.release()
    throw error
  }
}
