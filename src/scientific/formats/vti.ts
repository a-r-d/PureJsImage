import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChildren } from '../../xml.ts'
import { viewOf } from '../readers/microscopy-shared.ts'
import { inflateBlock } from './deflate-block.ts'

interface Span {
  readonly source: ImageSource
  readonly start: number
  readonly length: number
  readonly base64: boolean
}

const xmlLimit = 8 * 1024 * 1024
const blockLimit = 8 * 1024 * 1024

// Raw AppendedData is not valid XML. Find its sentinel using single-byte
// character offsets so that UTF-8 names do not change the byte position.
export const readVtiXml = async (source: ImageSource, options: AbortOptions) => {
  const single = new TextDecoder('latin1')
  let bytes = new Uint8Array(Math.min(4096, source.size))
  let filled = 0
  let start = 0
  for (;;) {
    throwIfAborted(options.signal)
    bytes.set(await readExactly(source, filled, bytes.length - filled, options), filled)
    const match = /<AppendedData\b[^>]*>\s*_/u.exec(single.decode(bytes))
    if (match) {
      start = match.index + match[0].length
      break
    }
    if (bytes.length === source.size) break
    if (bytes.length === xmlLimit) throw limitExceeded('VTI XML exceeds 8 MiB')
    filled = bytes.length
    const next = new Uint8Array(Math.min(2 * filled, source.size, xmlLimit))
    next.set(bytes)
    bytes = next
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(0, start || bytes.length),
    )
  } catch {
    throw invalidInput('Invalid UTF-8 in VTI header')
  }
  const root = parseXmlDocument(start ? `${text}</AppendedData></VTKFile>` : text, {
    maxCharacters: xmlLimit + 64,
    maxElements: 16_384,
  })
  if (root.name !== 'VTKFile' || root.attributes.type !== 'ImageData')
    throw unsupportedOperation('Expected VTK XML ImageData')
  const appended = xmlChildren(root, 'AppendedData')
  const tag = appended[0]
  if (!tag && !start) return { root }
  if (!start || !tag || appended.length !== 1 || tag.text.trim() !== '_')
    throw invalidInput('Invalid VTI AppendedData section')
  const encoding = tag.attributes.encoding ?? 'base64'
  if (encoding !== 'raw' && encoding !== 'base64')
    throw unsupportedOperation('Unsupported VTI AppendedData encoding')
  const end = Math.max(start, source.size - 1024)
  const tail = await readExactly(source, end, source.size - end, options)
  const closing = /<\/AppendedData>\s*<\/VTKFile>\s*$/u.exec(single.decode(tail))
  if (!closing) throw invalidInput('Missing VTI AppendedData closing tags')
  return {
    root,
    appended: { source, start, length: end + closing.index - start, base64: encoding === 'base64' },
  }
}

const offsetOf = (node: XmlElement) => {
  const offset = node.attributes.offset
  if (!offset || !/^\d+$/u.test(offset.trim()) || !Number.isSafeInteger(Number(offset)))
    throw invalidInput('Invalid VTI appended array offset')
  return Number(offset)
}

export const vtiSpans = (arrays: readonly XmlElement[], appended?: Span) => {
  const spans = new Map<XmlElement, Span>()
  const offsets = []
  for (const array of arrays) {
    if (array.attributes.format === 'appended') offsets.push({ array, offset: offsetOf(array) })
    if (array.attributes.format === 'binary') {
      const bytes = new TextEncoder().encode(array.text.replaceAll(/\s+/gu, ''))
      spans.set(array, {
        source: new MemorySource(bytes),
        start: 0,
        length: bytes.length,
        base64: true,
      })
    }
  }
  // Bound each payload by its next neighbour, including skipped vector arrays.
  offsets.sort((a, b) => a.offset - b.offset)
  for (const [i, { array, offset }] of offsets.entries()) {
    if (!appended) throw invalidInput('Missing VTI AppendedData')
    const end = offsets[i + 1]?.offset ?? appended.length
    if (offset >= end || end > appended.length) throw invalidInput('Invalid VTI array range')
    spans.set(array, { ...appended, start: appended.start + offset, length: end - offset })
  }
  return spans
}

const physical = (span: Span, length: number) => (span.base64 ? Math.ceil(length / 3) * 4 : length)

const requireBytes = (span: Span, length: number) => {
  const encoded = physical(span, length)
  if (!Number.isSafeInteger(encoded) || encoded > span.length)
    throw invalidInput('Truncated VTI array')
  return encoded
}

// Offsets inside a base64 stream are reliable only when it is contiguous.
// Detect wrapped payloads even when the requested crop starts after a wrap.
const checkStream = async (span: Span, length: number, options: AbortOptions) => {
  const encoded = requireBytes(span, length)
  if (!span.base64) return
  const extra = span.length - encoded
  if (extra > 1024) throw unsupportedOperation('VTI requires contiguous base64 data')
  const tail = await readExactly(span.source, span.start + encoded - 4, extra + 4, options)
  const text = new TextDecoder().decode(tail)
  const padding = (3 - (length % 3)) % 3
  if (text.slice(4).trim()) throw unsupportedOperation('VTI requires contiguous base64 data')
  if (
    !/^[A-Za-z0-9+/]+$/u.test(text.slice(0, 4 - padding)) ||
    text.slice(4 - padding, 4) !== '='.repeat(padding)
  )
    throw invalidInput('Invalid VTI base64 ending')
}

// Base64 offsets in the XML count encoded characters. Within a stream we
// address decoded bytes, rounding outwards to complete four-character groups.
const readBytes = async (span: Span, offset: number, length: number, options: AbortOptions) => {
  const end = requireBytes(span, offset + length)
  if (!span.base64) return readExactly(span.source, span.start + offset, length, options)
  const output = new Uint8Array(length)
  let skip = offset % 3
  let written = 0
  for (let at = Math.floor(offset / 3) * 4; at < end; at += 1048576) {
    const size = Math.min(end - at, 1048576)
    const bytes = await readExactly(span.source, span.start + at, size, options)
    const text = new TextDecoder().decode(bytes)
    let decoded: string
    try {
      decoded = atob(text)
    } catch {
      throw invalidInput('Invalid VTI base64 data')
    }
    const count = Math.min(length - written, (size / 4) * 3 - skip)
    if (decoded.length < count + skip) throw invalidInput('Truncated VTI base64 data')
    for (let i = 0; i < count; i++) output[written + i] = decoded.charCodeAt(skip + i)
    written += count
    skip = 0
  }
  return output
}

interface BinaryLayout {
  readonly little: boolean
  readonly word: 4 | 8
  readonly compressed: boolean
}

const wordAt = (data: DataView, index: number, { word, little }: BinaryLayout) => {
  if (word === 4) return data.getUint32(index * 4, little)
  const value = Number(data.getBigUint64(index * 8, little))
  if (!Number.isSafeInteger(value)) throw limitExceeded('VTI header value exceeds safe integers')
  return value
}

export const vtiBinary = async (
  span: Span,
  size: number,
  layout: BinaryLayout,
  budget: { blocks: number },
  options: AbortOptions,
): Promise<() => ImageSource> => {
  const { word, compressed } = layout
  const head = viewOf(await readBytes(span, 0, word * (compressed ? 3 : 1), options))
  const count = wordAt(head, 0, layout)
  if (!compressed) {
    if (count !== size) throw invalidInput('VTI array size differs from its extent')
    await checkStream(span, word + size, options)
    return () => ({
      size,
      read: (offset, length, request = {}) => readBytes(span, word + offset, length, request),
    })
  }
  const block = wordAt(head, 1, layout)
  const last = wordAt(head, 2, layout) || block
  if (count > budget.blocks || block > blockLimit)
    throw limitExceeded('VTI zlib block limit exceeded')
  budget.blocks -= count
  if (!count || !block || last > block || (count - 1) * block + last !== size)
    throw invalidInput('VTI zlib block sizes differ from the array extent')
  const lengths = viewOf(await readBytes(span, 3 * word, count * word, options))
  const starts = new Float64Array(count + 1)
  let total = 0
  for (let i = 0; i < count; i++) {
    const length = wordAt(lengths, i, layout)
    if (!length) throw invalidInput('Empty VTI zlib block')
    if (length > blockLimit) throw limitExceeded('VTI compressed block exceeds 8 MiB')
    total += length
    starts[i + 1] = total
  }
  // VTK encodes the table and the concatenated zlib members as two
  // independent base64 streams. Padding can appear between them.
  const headerBytes = physical(span, (3 + count) * word)
  const payload = { ...span, start: span.start + headerBytes, length: span.length - headerBytes }
  await checkStream(payload, total, options)
  return () => {
    // Rows are consecutive. One block per active selection suffices even
    // when several cropped rows are inside the same compressed block.
    let cached = -1
    let data: Uint8Array = new Uint8Array()
    return {
      size,
      async read(offset, length, request = {}) {
        const first = Math.floor(offset / block)
        const end = offset + length
        const output = end > (first + 1) * block ? new Uint8Array(length) : undefined
        for (let i = first; i * block < end; i++) {
          throwIfAborted(request.signal)
          if (cached !== i) {
            const start = starts[i] ?? 0
            const encoded = await readBytes(payload, start, (starts[i + 1] ?? 0) - start, request)
            data = new Uint8Array(i === count - 1 ? last : block)
            await inflateBlock('VTI', Uint8Array.from(encoded), data, request.signal)
            cached = i
          }
          const slice = data.subarray(Math.max(0, offset - i * block), end - i * block)
          if (!output) return slice
          output.set(slice, Math.max(0, i * block - offset))
        }
        return output ?? new Uint8Array()
      },
    }
  }
}
