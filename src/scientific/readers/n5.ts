import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { RasterSampleType } from '../../raster.ts'
import { MemorySource, readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { inflateBlock } from '../formats/deflate-block.ts'
import {
  blockResolver,
  chunkBytes,
  type DirectoryGrid,
  directoryDocument,
  directoryMetadata,
  isObject,
  jsonPrefix,
  positiveSizes,
  probeDirectory,
} from '../formats/directory-array.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { boundedGzipSource } from './interchange-shared.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'

export const n5ReaderDescriptor = Object.freeze({
  id: 'purejsimage/n5',
  version: '1.0.0',
  format: 'N5',
  extensions: Object.freeze(['n5']),
  mediaTypes: Object.freeze(['application/x-n5']),
  capabilities: Object.freeze({ resources: 'directory-like', datasets: 'single', axes: 'ranked' }),
})

const scalar = (type: unknown): type is RasterSampleType =>
  type === 'uint8' ||
  type === 'int8' ||
  type === 'uint16' ||
  type === 'int16' ||
  type === 'uint32' ||
  type === 'int32' ||
  type === 'uint64' ||
  type === 'int64' ||
  type === 'float32' ||
  type === 'float64'

const compression = (attributes: Record<string, unknown>) => {
  const value = attributes.compression
  // N5 1.x stored the codec name directly in compressionType.
  const method = value === undefined ? { type: attributes.compressionType } : value
  if (!isObject(method)) throw invalidInput('Missing N5 compression')
  if (method.type === 'raw') return 'raw'
  if (method.type !== 'gzip') throw unsupportedOperation('N5 requires raw or gzip compression')
  if (method.useZlib !== undefined && typeof method.useZlib !== 'boolean')
    throw invalidInput('Invalid N5 useZlib flag')
  return method.useZlib ? 'zlib' : 'gzip'
}

const n5Axes = (
  attributes: Record<string, unknown>,
  dimensions: readonly number[],
  resourceId: string,
) => {
  const { axes, pixelResolution } = attributes
  if (axes !== undefined && (!Array.isArray(axes) || axes.length !== dimensions.length))
    throw unsupportedOperation('N5 axes must name each dimension')
  const resolution = isObject(pixelResolution) ? pixelResolution.dimensions : undefined
  const unit = isObject(pixelResolution) ? pixelResolution.unit : undefined
  return dimensions.map((length, i): ScientificAxisDescriptor => {
    const name: unknown = Array.isArray(axes) ? axes[i] : (['x', 'y', 'z'][i] ?? `dim${i + 1}`)
    if (typeof name !== 'string' || !name.trim())
      throw unsupportedOperation('Expected N5 axis names')
    const id = name.trim()
    const spatial = id === 'x' || id === 'y' || id === 'z'
    const axis = indexAxis(
      id,
      length,
      spatial ? 'space' : id === 'c' ? 'channel' : id === 't' ? 'time' : 'index',
    )
    if (!spatial || !Array.isArray(resolution) || resolution.length !== dimensions.length)
      return axis
    const step: unknown = resolution[i]
    if (typeof step !== 'number' || !Number.isFinite(step) || step <= 0)
      throw invalidInput('Invalid N5 pixel resolution')
    return {
      ...axis,
      coordinates: { type: 'linear', origin: 0, step },
      ...(typeof unit === 'string' && unit.trim() ? { unit: unit.trim() } : {}),
      calibration: { kind: 'embedded', resourceId, locator: `pixelResolution.dimensions[${i}]` },
    }
  })
}

const compressedLimit = 16 * 1024 * 1024

export const n5Reader: ScientificReader = Object.freeze({
  descriptor: n5ReaderDescriptor,
  matchesHeader: jsonPrefix,
  async probe(context: Readonly<ScientificOpenContext>) {
    const attr = await probeDirectory(context)
    if (typeof attr === 'string')
      return {
        confidence:
          /"dimensions"\s*:\s*\[/u.test(attr) &&
          /"blockSize"\s*:\s*\[/u.test(attr) &&
          /"dataType"\s*:/u.test(attr)
            ? 0.8
            : 0,
      }
    return {
      confidence:
        Array.isArray(attr?.dimensions) &&
        Array.isArray(attr.blockSize) &&
        typeof attr.dataType === 'string' &&
        ('compression' in attr || 'compressionType' in attr)
          ? 1
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const attributes = await directoryMetadata(context)
    const sampleType = attributes.dataType
    if (!scalar(sampleType)) throw unsupportedOperation('Unsupported N5 scalar type')
    const rank = Array.isArray(attributes.dimensions) ? attributes.dimensions.length : 0
    if (rank < 2 || rank > 16) throw unsupportedOperation('N5 supports arrays of rank 2 to 16')
    const dimensions = positiveSizes(attributes.dimensions, rank, 'N5 dimensions')
    const blockSize = positiveSizes(attributes.blockSize, rank, 'N5 blockSize')
    const codec = compression(attributes)
    const maxBytes = chunkBytes(sampleType, blockSize)
    if (codec !== 'raw' && maxBytes > compressedLimit)
      throw limitExceeded('Compressed N5 chunks cannot exceed 16 MiB')
    const get = blockResolver(context)
    const header = 4 + rank * 4
    const grid: DirectoryGrid = {
      axes: n5Axes(attributes, dimensions, context.primary.id),
      blockSize,
      async load(index, extent, options) {
        const source = await get(index.join('/'), options)
        if (!source) return undefined
        if (source.size < header) throw invalidInput('Truncated N5 block header')
        const data = viewOf(await readExactly(source, 0, header, options))
        if (data.getUint16(0) !== 0) throw unsupportedOperation('N5 requires fixed-length blocks')
        if (data.getUint16(2) !== rank) throw invalidInput('Unexpected N5 block rank')
        const shape = extent.map((length, i) => {
          const n = data.getUint32(4 + 4 * i)
          // Some writers pad edge blocks to the nominal size, others clip
          // them. The header controls strides in either representation.
          if (n !== length && n !== blockSize[i]) throw invalidInput('Invalid N5 block dimensions')
          return n
        })
        const decoded = chunkBytes(sampleType, shape)
        if (codec === 'raw') {
          if (source.size - header !== decoded) throw invalidInput('N5 block size mismatch')
          return { source, shape, dataOffset: header }
        }
        if (source.size - header > compressedLimit)
          throw limitExceeded('Encoded N5 block exceeds 16 MiB')
        const bytes = await readExactly(source, header, source.size - header, options)
        if (codec === 'gzip') {
          const payload = await boundedGzipSource(
            new MemorySource(bytes),
            compressedLimit,
            decoded,
            options.signal,
          )
          if (payload.size !== decoded) throw invalidInput('N5 gzip block size mismatch')
          return { source: payload, shape, dataOffset: 0 }
        }
        const output = new Uint8Array(decoded)
        await inflateBlock('N5', Uint8Array.from(bytes), output, options.signal)
        return { source: new MemorySource(output), shape, dataOffset: 0 }
      },
    }
    return directoryDocument(context, n5ReaderDescriptor, sampleType, false, [grid], {
      dimensions,
      blockSize,
      compression: codec,
      missingChunkValue: 0,
    })
  },
})
