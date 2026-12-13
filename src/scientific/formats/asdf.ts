import { throwIfAborted, type AbortOptions } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { type AsdfArray, type AsdfTreeLimits, parseAsdfTree } from './asdf-tree.ts'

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

interface AsdfBlock {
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
    if (view.getUint32(10) !== 0)
      throw unsupportedOperation('Compressed ASDF blocks are unsupported')
    const allocated = blockSize(view, 14)
    const used = blockSize(view, 22)
    const decoded = blockSize(view, 30)
    if (allocated < used || decoded !== used) throw invalidInput('Inconsistent ASDF block sizes')
    const start = offset + 6 + headerSize
    if (allocated > Number.MAX_SAFE_INTEGER - start)
      throw limitExceeded('ASDF block extent exceeds safe integers')
    // With padding and no index, Python asdf may seek past the last payload
    // without writing the trailing reservation. Every used byte must exist.
    if (used === source.size - start) return { start, used, next: source.size }
    if (allocated > source.size - start) throw truncatedInput('ASDF block extends past EOF')
    return { start, used, next: start + allocated }
  }
  throw limitExceeded('ASDF tree padding exceeds maxHeaderBytes')
}

export const readAsdf = async (
  source: ImageSource,
  limits: AsdfTreeLimits,
  options: AbortOptions,
) => {
  throwIfAborted(options.signal)
  if (!Number.isSafeInteger(source.size) || source.size < 0) throw invalidInput('Invalid ASDF size')
  const { text, end } = await readTree(source, limits.maxHeaderBytes, options)
  const { arrays, ...metadata } = parseAsdfTree(text, limits)
  const blocks: AsdfBlock[] = []
  const entries: (AsdfArray & { readonly dataByteOffset: number })[] = []
  let offset = end
  for (const array of arrays) {
    while (blocks.length <= array.source) {
      const maxOffset = blocks.length === 0 ? limits.maxHeaderBytes : offset
      const block = await readBlock(source, offset, maxOffset, options)
      blocks.push(block)
      offset = block.next
    }
    const block = blocks[array.source]
    if (block === undefined || array.byteLength > block.used - array.offset) {
      throw invalidInput('ASDF ndarray extends past its block data')
    }
    entries.push({ ...array, dataByteOffset: block.start + array.offset })
  }
  return { metadata, entries }
}
