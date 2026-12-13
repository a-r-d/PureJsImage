import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { decodeLz4Block } from '../../compression/lz4/block.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { ScientificCompanionResolver, ScientificResource } from '../reader.ts'
import { decodeAsdfBzip2 } from './asdf-bzip2.ts'
import { type AsdfArray, type AsdfTreeLimits, parseAsdfTree } from './asdf-tree.ts'
import { inflateBlock } from './deflate-block.ts'

// https://www.asdf-format.org/projects/asdf-standard/en/latest/file_layout.html
export const asdfSignature = new TextEncoder().encode('#ASDF ')
const blockMagic = 0xd3424c4b
const minimumHeader = 54

// ASDF does not prefix the tree with its length. Limit lookahead to one block
// header so discovering the arrays never consumes bytes from a valid payload.
const readTree = async (source: ImageSource, maxHeaderBytes: number, options: AbortOptions) => {
  const limit = Math.min(source.size, maxHeaderBytes)
  let bytes = new Uint8Array(Math.min(limit, 1024))
  let lineStart = 0
  for (let offset = 0; offset < limit; offset += minimumHeader) {
    const length = Math.min(minimumHeader, limit - offset)
    if (offset + length > bytes.length) {
      const grown = new Uint8Array(Math.min(limit, bytes.length * 2))
      grown.set(bytes)
      bytes = grown
    }
    bytes.set(await readExactly(source, offset, length, options), offset)
    throwIfAborted(options.signal)
    if (
      offset === 0 &&
      length >= asdfSignature.length &&
      !asdfSignature.every((byte, i) => bytes[i] === byte)
    ) {
      throw invalidInput('ASDF signature is missing')
    }
    for (let i = offset; i < offset + length; i++) {
      if (bytes[i] !== 10) continue
      const end = bytes[i - 1] === 13 ? i - 1 : i
      if (
        end - lineStart === 3 &&
        bytes[lineStart] === 46 &&
        bytes[lineStart + 1] === 46 &&
        bytes[lineStart + 2] === 46
      ) {
        try {
          const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
          return { text: decoder.decode(bytes.subarray(0, lineStart)), end: i + 1 }
        } catch {
          throw invalidInput('ASDF tree is not valid UTF-8')
        }
      }
      lineStart = i + 1
    }
  }
  if (source.size > limit) throw limitExceeded('ASDF tree exceeds maxHeaderBytes')
  throw truncatedInput('ASDF tree is missing its document end marker')
}

export interface AsdfBlockLimits {
  /** Limit on either compressed or expanded bytes in a compressed block. */
  readonly maxBlockBytes: number
  readonly maxExternalFiles: number
}

interface AsdfBlock {
  readonly compression: 'raw' | 'zlib' | 'bzp2' | 'lz4'
  readonly decoded: number
  readonly start: number
  readonly used: number
  readonly next: number
}

const blockSize = (view: DataView, offset: number): number => {
  const value = Number(view.getBigUint64(offset))
  if (!Number.isSafeInteger(value)) throw limitExceeded('ASDF block size exceeds safe integers')
  return value
}

const readBlock = async (
  source: ImageSource,
  offset: number,
  maxOffset: number,
  options: AbortOptions,
): Promise<AsdfBlock> => {
  // Unallocated space may precede the first block. Subsequent blocks start
  // exactly after the previous allocation. Ignore the optional, possibly stale index.
  while (offset <= maxOffset) {
    const bytes = await readExactly(source, offset, minimumHeader, options)
    throwIfAborted(options.signal)
    const view = new DataView(bytes.buffer, bytes.byteOffset, minimumHeader)
    if (view.getUint32(0) !== blockMagic) {
      if (offset === maxOffset) throw invalidInput('ASDF block signature is missing')
      let skip = 1
      while (skip <= minimumHeader - 4 && view.getUint32(skip) !== blockMagic) skip++
      offset += skip
      continue
    }
    const headerSize = view.getUint16(4)
    if (headerSize < minimumHeader - 6) throw invalidInput('ASDF block header is too short')
    if (view.getUint32(6) !== 0) throw unsupportedOperation('Unsupported ASDF block flags')
    const marker = view.getUint32(10)
    const compression =
      marker === 0
        ? 'raw'
        : marker === 0x7a6c6962
          ? 'zlib'
          : marker === 0x627a7032
            ? 'bzp2'
            : marker === 0x6c7a3400
              ? 'lz4'
              : undefined
    if (!compression) throw unsupportedOperation('Unknown ASDF block compression')
    const allocated = blockSize(view, 14)
    const used = blockSize(view, 22)
    const decoded = blockSize(view, 30)
    if (allocated < used || (compression === 'raw' && decoded !== used))
      throw invalidInput('Inconsistent ASDF block sizes')
    const start = offset + 6 + headerSize
    if (allocated > Number.MAX_SAFE_INTEGER - start)
      throw limitExceeded('ASDF block extent exceeds safe integers')
    // With padding and no index, Python asdf may seek past the last payload
    // without writing the trailing reservation. Every used byte must exist.
    if (used === source.size - start)
      return { start, used, decoded, compression, next: source.size }
    if (allocated > source.size - start) throw truncatedInput('ASDF block extends past EOF')
    return { start, used, decoded, compression, next: start + allocated }
  }
  throw limitExceeded('ASDF tree padding exceeds maxHeaderBytes')
}

// Python asdf's lz4 extension frames each lz4.block with a big-endian
// compressed length. Its first four payload bytes store the raw size in LE.
const unpackLz4 = (encoded: Uint8Array, output: Uint8Array, signal?: AbortSignal): void => {
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.length)
  let cursor = 0
  let written = 0
  let chunks = 0
  while (cursor < encoded.length) {
    throwIfAborted(signal)
    if (++chunks > 65536) throw limitExceeded('Too many ASDF LZ4 chunks')
    if (encoded.length - cursor < 8) throw truncatedInput('Missing ASDF LZ4 chunk header')
    const length = view.getUint32(cursor)
    cursor += 4
    if (length < 5 || length > encoded.length - cursor)
      throw invalidInput('Invalid ASDF LZ4 chunk extent')
    const size = view.getUint32(cursor, true)
    if (size < 1 || size > output.length - written)
      throw limitExceeded('ASDF LZ4 exceeds declared size')
    const bytes = decodeLz4Block(encoded.subarray(cursor + 4, cursor + length), {
      maxOutputBytes: size,
      expectedOutputBytes: size,
    })
    output.set(bytes, written)
    written += size
    cursor += length
  }
  if (written !== output.length) throw invalidInput('ASDF LZ4 decoded length mismatch')
}

interface BlockCache {
  block?: AsdfBlock
  bytes?: Uint8Array
}

const blockSource = (
  source: ImageSource,
  block: AsdfBlock,
  cache: BlockCache,
  limits: AsdfBlockLimits,
): ImageSource => {
  const { decoded, compression, start, used } = block
  if (!decoded || !used) throw invalidInput('Missing data in referenced ASDF block')
  if (
    compression !== 'raw' &&
    Math.max(used, decoded) > Math.min(0xffff_ffff, limits.maxBlockBytes)
  )
    throw limitExceeded('ASDF compressed block exceeds maxBlockBytes')
  return {
    size: decoded,
    async read(offset, length, request = {}) {
      throwIfAborted(request.signal)
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0
      )
        throw invalidInput('Invalid ASDF byte range')
      const count = Math.max(0, Math.min(length, decoded - offset))
      if (!count) return new Uint8Array(0)
      if (compression === 'raw') return readExactly(source, start + offset, count, request)
      if (cache.block === block && cache.bytes) return cache.bytes.subarray(offset, offset + count)
      const encoded = Uint8Array.from(await readExactly(source, start, used, request))
      throwIfAborted(request.signal)
      const output = new Uint8Array(decoded)
      if (compression === 'zlib') await inflateBlock('ASDF', encoded, output, request.signal)
      else if (compression === 'bzp2') decodeAsdfBzip2(encoded, output, request.signal)
      else unpackLz4(encoded, output, request.signal)
      throwIfAborted(request.signal)
      // Share only completed, validated blocks. Concurrent calls retain independent cancellation.
      cache.block = block
      cache.bytes = output
      return output.subarray(offset, offset + count)
    },
  }
}

interface AsdfEntry {
  readonly array: AsdfArray
  readonly block: AsdfBlock
  readonly data: ImageSource
  readonly companion?: ScientificResource
}

export const readAsdf = async (
  source: ImageSource,
  limits: AsdfTreeLimits & AsdfBlockLimits,
  options: AbortOptions,
  companions?: ScientificCompanionResolver,
) => {
  throwIfAborted(options.signal)
  if (!Number.isSafeInteger(source.size) || source.size < 0) throw invalidInput('Invalid ASDF size')
  const { text, end } = await readTree(source, limits.maxHeaderBytes, options)
  const { arrays, ...metadata } = parseAsdfTree(text, limits)
  const blocks: AsdfBlock[] = []
  const external = new Map<string, { companion: ScientificResource; block: AsdfBlock }>()
  const cache: BlockCache = {}
  const entries: AsdfEntry[] = []
  let offset = end
  for (const array of arrays) {
    throwIfAborted(options.signal)
    let block: AsdfBlock | undefined
    let companion: ScientificResource | undefined
    if (typeof array.source === 'string') {
      let item = external.get(array.source)
      if (!item) {
        if (!companions)
          throw unsupportedOperation('External ASDF arrays require a companion resolver')
        if (external.size >= limits.maxExternalFiles)
          throw limitExceeded('ASDF exceeds maxExternalFiles')
        const resource = await companions.resolve(
          { kind: 'relative-name', name: array.source },
          options,
        )
        throwIfAborted(options.signal)
        if (!resource) throw invalidInput('Missing ASDF companion')
        // ASDF ndarray references always select the first block. No recursion,
        // tree interpretation, remote URI lookup or index seeking is needed.
        const tree = await readTree(resource.source, limits.maxHeaderBytes, options)
        const first = await readBlock(resource.source, tree.end, limits.maxHeaderBytes, options)
        item = { companion: resource, block: first }
        external.set(array.source, item)
      }
      block = item.block
      companion = item.companion
    } else {
      while (blocks.length <= array.source) {
        const maxOffset = blocks.length === 0 ? limits.maxHeaderBytes : offset
        const record = await readBlock(source, offset, maxOffset, options)
        blocks.push(record)
        offset = record.next
      }
      block = blocks[array.source]
    }
    if (!block || (!array.strides && array.byteLength > block.decoded - array.offset))
      throw invalidInput('ASDF ndarray extends past its block data')
    entries.push({
      array,
      block,
      data: blockSource(companion?.source ?? source, block, cache, limits),
      ...(companion ? { companion } : {}),
    })
  }
  return { metadata, entries }
}
