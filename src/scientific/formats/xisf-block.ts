import { throwIfAborted } from '../../abort.ts'
import { decodeLz4Block } from '../../compression/lz4/block.ts'
import { decodeZstd } from '../../compression/zstd/index.ts'
import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { type XmlElement, xmlChildren } from '../../xml.ts'

type Codec = 'zlib' | 'lz4' | 'lz4hc' | 'zstd'

interface Subblock {
  readonly encoded: number
  readonly decoded: number
}

interface Compression {
  readonly codec: Codec
  readonly subblocks: readonly Subblock[]
  readonly shuffled: boolean
}

interface Checksum {
  readonly algorithm: 'SHA-1' | 'SHA-256' | 'SHA-512'
  readonly hex: string
}

export interface XisfBlock {
  readonly offset: number
  readonly encoded: number
  readonly decoded: number
  readonly inline?: Uint8Array<ArrayBuffer>
  readonly compression?: Compression
  readonly checksum?: Checksum
  readonly littleEndian: boolean
}

export const xisfLength = (text: string | undefined, field: string): number => {
  const n = Number(text)
  if (!text || !/^[0-9]+$/u.test(text) || !Number.isSafeInteger(n) || n < 1) {
    throw invalidInput(`Invalid XISF ${field}`)
  }
  return n
}

const parseChecksum = (value: string): Checksum => {
  const parts = value.toLowerCase().split(':', 3)
  const name = parts[0]?.replace(/^sha-/u, 'sha')
  const hex = parts[1]
  const algorithm =
    name === 'sha1'
      ? 'SHA-1'
      : name === 'sha256'
        ? 'SHA-256'
        : name === 'sha512'
          ? 'SHA-512'
          : undefined
  if (!algorithm) throw unsupportedOperation('Unsupported XISF checksum algorithm')
  const digits = algorithm === 'SHA-1' ? 40 : algorithm === 'SHA-256' ? 64 : 128
  if (parts.length !== 2 || !hex || hex.length !== digits || !/^[a-f0-9]+$/u.test(hex)) {
    throw invalidInput('Invalid XISF checksum')
  }
  return { algorithm, hex }
}

const parseCompression = (
  value: string,
  table: string | undefined,
  encoded: number,
  decoded: number,
  sampleBytes: number,
): Compression => {
  const fields = value.toLowerCase().split(':', 4)
  const name = fields[0] ?? ''
  const shuffled = name.endsWith('+sh')
  const codec = shuffled ? name.slice(0, -3) : name
  if (codec !== 'zlib' && codec !== 'lz4' && codec !== 'lz4hc' && codec !== 'zstd') {
    throw unsupportedOperation('Unsupported XISF compression codec')
  }
  if (
    fields.length !== (shuffled ? 3 : 2) ||
    xisfLength(fields[1], 'decompressed length') !== decoded
  ) {
    throw invalidInput('XISF compression length disagrees with image geometry')
  }
  if (shuffled && xisfLength(fields[2], 'shuffle item size') !== sampleBytes) {
    throw unsupportedOperation('XISF shuffling must use the sample size')
  }
  if (table === undefined) return { codec, shuffled, subblocks: [{ encoded, decoded }] }
  const records = table.split(':', 65_537)
  if (records.length > 65_536) throw limitExceeded('Too many XISF subblocks')
  const subblocks: Subblock[] = []
  let encodedLeft = encoded
  let decodedLeft = decoded
  for (const record of records) {
    const pair = record.split(',', 3)
    if (pair.length !== 2) throw invalidInput('Malformed XISF subblock')
    const input = xisfLength(pair[0], 'subblock input size')
    const output = xisfLength(pair[1], 'subblock output size')
    encodedLeft -= input
    decodedLeft -= output
    if (encodedLeft < 0 || decodedLeft < 0)
      throw invalidInput('XISF subblocks exceed the image block')
    subblocks.push({ encoded: input, decoded: output })
  }
  if (encodedLeft !== 0 || decodedLeft !== 0)
    throw invalidInput('XISF subblocks do not cover the image block')
  return { codec, shuffled, subblocks }
}

// Inline and embedded payloads are already bounded by the XML header limit.
const parseInline = (
  text: string,
  encoding: string | undefined,
  maxBytes: number,
): Uint8Array<ArrayBuffer> => {
  const data = text.replaceAll(/[ \t\r\n]/gu, '')
  if (data.length === 0) throw invalidInput('Empty XISF image data')
  if (encoding === 'hex') {
    if (data.length % 2 !== 0 || /[^a-f0-9]/iu.test(data))
      throw invalidInput('Invalid XISF hex data')
    if (data.length / 2 > maxBytes) throw limitExceeded('XISF image exceeds maxBlockBytes')
    const output = new Uint8Array(data.length / 2)
    for (let i = 0; i < output.length; i += 1)
      output[i] = Number.parseInt(data.slice(2 * i, 2 * i + 2), 16)
    return output
  }
  if (encoding !== 'base64') throw unsupportedOperation('Unsupported XISF data encoding')
  const digits = data.length - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
  if (Math.floor((digits * 3) / 4) > maxBytes)
    throw limitExceeded('XISF image exceeds maxBlockBytes')
  try {
    const binary = atob(data)
    const output = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) output[i] = binary.charCodeAt(i)
    return output
  } catch {
    throw invalidInput('Invalid XISF base64 data')
  }
}

export const parseXisfBlock = (
  element: XmlElement,
  headerEnd: number,
  sourceSize: number,
  decoded: number,
  sampleBytes: number,
  maxBlockBytes: number,
): XisfBlock => {
  const location = element.attributes.location?.split(':', 4)
  if (!location) throw invalidInput('Missing XISF image location')
  const children = xmlChildren(element, 'Data')
  const child = children[0]
  if (children.length !== (location[0] === 'embedded' ? 1 : 0))
    throw invalidInput('Invalid XISF Data element count')
  let offset = 0
  let encoded: number
  let inline: Uint8Array<ArrayBuffer> | undefined
  if (location[0] === 'attachment' || location[0] === 'attached') {
    if (location.length !== 3) throw invalidInput('Invalid XISF attachment location')
    offset = xisfLength(location[1], 'attachment offset')
    encoded = xisfLength(location[2], 'attachment length')
    if (offset < headerEnd) throw invalidInput('XISF attachment overlaps the header')
    if (encoded > sourceSize - offset) throw truncatedInput('Truncated XISF attachment')
  } else if (location[0] === 'inline' && location.length === 2) {
    inline = parseInline(element.text, location[1], maxBlockBytes)
    encoded = inline.byteLength
  } else if (location[0] === 'embedded' && child && location.length === 1) {
    inline = parseInline(child.text, child.attributes.encoding, maxBlockBytes)
    encoded = inline.byteLength
  } else {
    throw unsupportedOperation(
      'Only local XISF attachments, inline and embedded images are supported',
    )
  }

  const attribute = (name: string): string | undefined => {
    const outer = element.attributes[name]
    const inner = child?.attributes[name]
    if (outer !== undefined && inner !== undefined && outer !== inner)
      throw invalidInput(`Conflicting XISF ${name}`)
    return inner ?? outer
  }
  const order = attribute('byteOrder') ?? 'little'
  if (order !== 'little' && order !== 'big') throw invalidInput('Invalid XISF byteOrder')
  const checksum = attribute('checksum')
  const compression = attribute('compression')
  const table = attribute('subblocks')
  if (compression === undefined && (table !== undefined || encoded !== decoded)) {
    throw invalidInput('XISF image size or subblocks disagree with uncompressed storage')
  }
  if (
    (compression !== undefined || checksum !== undefined || inline) &&
    Math.max(decoded, encoded) > maxBlockBytes
  ) {
    throw limitExceeded('XISF image exceeds maxBlockBytes')
  }
  return {
    offset,
    encoded,
    decoded,
    littleEndian: order === 'little',
    ...(inline ? { inline } : {}),
    ...(checksum === undefined ? {} : { checksum: parseChecksum(checksum) }),
    ...(compression === undefined
      ? {}
      : { compression: parseCompression(compression, table, encoded, decoded, sampleBytes) }),
  }
}

const inflate = async (
  encoded: Uint8Array<ArrayBuffer>,
  output: Uint8Array,
  signal?: AbortSignal,
): Promise<void> => {
  if (typeof DecompressionStream !== 'function')
    throw unsupportedOperation('XISF zlib requires DecompressionStream')
  let cursor = 0
  // Feed bounded compressed spans so an expanding stream cannot queue an entire image.
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (cursor >= encoded.length) controller.close()
      else {
        controller.enqueue(encoded.subarray(cursor, cursor + 8192))
        cursor += 8192
      }
    },
  })
  const reader = stream.pipeThrough(new DecompressionStream('deflate')).getReader()
  let written = 0
  try {
    for (;;) {
      throwIfAborted(signal)
      const next = await reader.read()
      if (next.done) break
      if (next.value.byteLength > output.length - written)
        throw limitExceeded('XISF zlib exceeds declared size')
      output.set(next.value, written)
      written += next.value.byteLength
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throwIfAborted(signal)
    if (error instanceof ImageError) throw error
    throw invalidInput('Invalid XISF zlib stream')
  } finally {
    reader.releaseLock()
  }
  if (written !== output.length) throw invalidInput('XISF zlib output is shorter than declared')
}

// Plain attachments can be read directly. Checksums cover the complete serialized block,
// and compression can mix bytes from every row, so those paths run once per plane request.
export const loadXisfBlock = async (
  source: ImageSource,
  block: XisfBlock,
  signal?: AbortSignal,
): Promise<Uint8Array | undefined> => {
  const { compression, checksum } = block
  if (!compression && !checksum) return block.inline
  const options = signal === undefined ? {} : { signal }
  let encoded = block.inline
  if (checksum) {
    if (!globalThis.crypto?.subtle)
      throw unsupportedOperation('XISF checksum verification requires Web Crypto')
    encoded ??= Uint8Array.from(await readExactly(source, block.offset, block.encoded, options))
    throwIfAborted(signal)
    const digest = new Uint8Array(
      await globalThis.crypto.subtle.digest(checksum.algorithm, encoded),
    )
    throwIfAborted(signal)
    if (
      digest.some(
        (value, index) =>
          value !== Number.parseInt(checksum.hex.slice(2 * index, 2 * index + 2), 16),
      )
    ) {
      throw invalidInput('XISF image checksum mismatch')
    }
  }
  if (!compression) return encoded
  let offset = 0
  let written = 0
  let output: Uint8Array | undefined
  for (const part of compression.subblocks) {
    throwIfAborted(signal)
    const data =
      encoded?.subarray(offset, offset + part.encoded) ??
      Uint8Array.from(await readExactly(source, block.offset + offset, part.encoded, options))
    throwIfAborted(signal)
    const limits = { expectedOutputBytes: part.decoded, maxOutputBytes: part.decoded }
    // XISF 1.0 revision 2 stores incompressible subblocks unchanged.
    if (part.encoded !== part.decoded && compression.codec === 'zlib') {
      output ??= new Uint8Array(block.decoded)
      await inflate(data, output.subarray(written, written + part.decoded), signal)
    } else {
      const bytes =
        part.encoded === part.decoded
          ? data
          : compression.codec === 'zstd'
            ? decodeZstd(data, limits)
            : decodeLz4Block(data, limits)
      if (compression.subblocks.length === 1) return bytes
      output ??= new Uint8Array(block.decoded)
      output.set(bytes, written)
    }
    offset += part.encoded
    written += part.decoded
  }
  return output
}
