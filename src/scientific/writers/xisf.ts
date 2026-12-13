import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { defaultImageLimits } from '../../limits.ts'
import { deflateBlock } from '../formats/deflate-block.ts'
import { nativeLittleEndian } from '../numeric-tile.ts'

export type XisfSamples =
  | Uint8Array
  | Uint16Array
  | Uint32Array
  | BigUint64Array
  | Float32Array
  | Float64Array

export type XisfProperty = { readonly id: string } & (
  | { readonly type: 'String'; readonly value: string }
  | { readonly type: 'Boolean'; readonly value: boolean }
  | { readonly type: 'Float64' | 'Float32' | 'Int32' | 'UInt32'; readonly value: number }
  | { readonly type: 'Int64' | 'UInt64'; readonly value: bigint }
)

export interface XisfImageWriteOptions {
  readonly id?: string
  readonly width: number
  readonly height: number
  /** Defaults to a single grayscale channel. */
  readonly channels?: number
  readonly colorSpace?: 'Gray' | 'RGB' | 'CIELab'
  /** Input storage. Files always use the baseline planar layout. */
  readonly layout?: 'planar' | 'interleaved'
  readonly values: XisfSamples
  /** Display bounds for floating-point images. Values are never normalized or clipped. */
  readonly bounds?: readonly [number, number]
  readonly properties?: readonly XisfProperty[]
  readonly fitsKeywords?: readonly {
    readonly name: string
    readonly value: string
    readonly comment?: string
  }[]
  readonly colorFilterArray?: {
    readonly width: number
    readonly height: number
    readonly pattern: string
    readonly name?: string
  }
  /** Compression is kept only when it saves space. */
  readonly compression?: 'zlib'
  readonly shuffle?: boolean
  /** Applies to the serialized attachment. Enabled automatically for compressed blocks. */
  readonly checksum?: 'sha256'
}

export interface XisfWriteOptions extends AbortOptions {
  readonly images: readonly XisfImageWriteOptions[]
  /** Maximum uncompressed bytes per image, default 256 MiB. */
  readonly maxBlockBytes?: number
  /** Maximum total encoded bytes, default 128 MiB. */
  readonly maxOutputBytes?: number
}

const encoder = new TextEncoder()
const maxHeaderBytes = 4_194_304
const align = (n: number) => Math.ceil(n / 4096) * 4096

const positive = (value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1)
    throw invalidInput('XISF dimensions and limits must be positive safe integers')
  return value
}

const escapeXml = (text: string): string => {
  if (typeof text !== 'string') throw invalidInput('XISF requires a string')
  if (text.length > maxHeaderBytes) throw limitExceeded('XISF metadata exceeds 4 MiB')
  for (const char of text) {
    const n = char.codePointAt(0) ?? 0
    if (
      (n < 32 && n !== 9 && n !== 10 && n !== 13) ||
      (n >= 0xd800 && n <= 0xdfff) ||
      n === 0xfffe ||
      n === 0xffff
    )
      throw invalidInput('Invalid XISF XML character')
  }
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\t', '&#9;')
}

const property = ({ id, type, value }: XisfProperty): string => {
  if (
    typeof id !== 'string' ||
    id.length > 256 ||
    !/^[A-Za-z_]\w*(?::[A-Za-z_]\w*)*$/u.test(id) ||
    id.startsWith('XISF:')
  )
    throw invalidInput('Invalid or reserved XISF property ID')
  const prefix = `<Property id="${id}" type="${type}"`
  if (type === 'String') return `${prefix}>${escapeXml(value)}</Property>`
  const valid =
    (type === 'Boolean' && typeof value === 'boolean') ||
    (type === 'Float64' && Number.isFinite(value)) ||
    (type === 'Float32' && Number.isFinite(value) && Number.isFinite(Math.fround(value))) ||
    (type === 'Int32' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647) ||
    (type === 'UInt32' && Number.isInteger(value) && value >= 0 && value <= 4294967295) ||
    (type === 'Int64' && typeof value === 'bigint' && value >= -(1n << 63n) && value < 1n << 63n) ||
    (type === 'UInt64' && typeof value === 'bigint' && value >= 0n && value < 1n << 64n)
  if (!valid) throw invalidInput('Invalid XISF property type or value')
  return `${prefix} value="${type === 'Float32' ? Math.fround(value) : value}"/>`
}

const metadata = (image: XisfImageWriteOptions, channels: number, remaining: number): string => {
  const { properties = [], fitsKeywords = [], colorFilterArray: cfa } = image
  if (!Array.isArray(properties) || !Array.isArray(fitsKeywords))
    throw invalidInput('XISF metadata must be arrays')
  let result = ''
  const append = (xml: string) => {
    if (xml.length > remaining - result.length) throw limitExceeded('XISF metadata exceeds 4 MiB')
    result += xml
  }
  if (cfa !== undefined) {
    if (
      !cfa ||
      channels !== 1 ||
      typeof cfa.pattern !== 'string' ||
      cfa.pattern.length > 4096 ||
      positive(cfa.width) * positive(cfa.height) !== cfa.pattern.length ||
      !/^[RGB]+$/u.test(cfa.pattern)
    )
      throw invalidInput('XISF color filter array requires an RGB pattern on one mono image')
    const name = cfa.name === undefined ? '' : ` name="${escapeXml(cfa.name)}"`
    append(
      `<ColorFilterArray width="${cfa.width}" height="${cfa.height}" pattern="${cfa.pattern}"${name}/>`,
    )
  }
  for (const keyword of fitsKeywords) {
    if (!keyword || typeof keyword.name !== 'string' || !/^[A-Z0-9_-]{1,8}$/u.test(keyword.name))
      throw invalidInput('Invalid XISF FITS keyword')
    append(
      `<FITSKeyword name="${keyword.name}" value="${escapeXml(keyword.value)}" comment="${escapeXml(keyword.comment ?? '')}"/>`,
    )
  }
  const ids = new Set<string>()
  for (const spec of properties) {
    if (!spec || ids.has(spec.id)) throw invalidInput('Missing or duplicate XISF property')
    ids.add(spec.id)
    append(property(spec))
  }
  return result
}

const formatOf = (values: XisfSamples): string => {
  if (values instanceof Uint8Array) return 'UInt8'
  if (values instanceof Uint16Array) return 'UInt16'
  if (values instanceof Uint32Array) return 'UInt32'
  if (values instanceof BigUint64Array) return 'UInt64'
  if (values instanceof Float32Array) return 'Float32'
  if (values instanceof Float64Array) return 'Float64'
  throw unsupportedOperation('Unsupported XISF sample type')
}

// Move bytes, preserving integer precision, signed zeros and NaN payloads.
const planarBytes = (
  values: XisfSamples,
  channels: number,
  interleaved: boolean,
): Uint8Array<ArrayBuffer> => {
  const input = new Uint8Array(values.buffer, values.byteOffset, values.byteLength)
  const bytes = values.BYTES_PER_ELEMENT
  if ((nativeLittleEndian || bytes === 1) && (!interleaved || channels === 1)) return input.slice()
  const plane = values.length / channels
  const output = new Uint8Array(input.length)
  for (let c = 0; c < channels; c++) {
    for (let i = 0; i < plane; i++) {
      const index = c * plane + i
      const source = (interleaved ? i * channels + c : index) * bytes
      for (let j = 0; j < bytes; j++)
        output[index * bytes + j] = input[source + (nativeLittleEndian ? j : bytes - 1 - j)] ?? 0
    }
  }
  return output
}

const shuffle = (input: Uint8Array, bytes: number): Uint8Array<ArrayBuffer> => {
  const output = new Uint8Array(input.length)
  const samples = input.length / bytes
  for (let lane = 0; lane < bytes; lane++) {
    for (let i = 0; i < samples; i++) output[lane * samples + i] = input[i * bytes + lane] ?? 0
  }
  return output
}

const attachment = async (image: XisfImageWriteOptions, channels: number, signal?: AbortSignal) => {
  const { values, compression, checksum } = image
  if (compression !== undefined && compression !== 'zlib')
    throw unsupportedOperation('Unsupported XISF compression')
  if (checksum !== undefined && checksum !== 'sha256')
    throw unsupportedOperation('Unsupported XISF checksum')
  if (
    image.shuffle !== undefined &&
    (typeof image.shuffle !== 'boolean' || (image.shuffle && !compression))
  )
    throw invalidInput('XISF shuffle requires compression')
  const raw = planarBytes(values, channels, image.layout === 'interleaved')
  let data = raw
  let codec = ''
  let attributes = ''
  if (compression) {
    const bytes = values.BYTES_PER_ELEMENT
    const shuffled = image.shuffle && bytes > 1
    const zipped = await deflateBlock(
      shuffled ? shuffle(raw, bytes) : raw,
      raw.length + Math.ceil(raw.length / 16) + 128,
      signal,
    )
    if (zipped.length < raw.length) {
      codec = shuffled ? 'zlib+sh' : 'zlib'
      attributes += ` compression="${codec}:${raw.length}${shuffled ? `:${bytes}` : ''}"`
      data = zipped
    }
  }
  const hashed = checksum !== undefined || codec !== ''
  if (hashed) {
    if (!globalThis.crypto?.subtle)
      throw unsupportedOperation('XISF checksum generation requires Web Crypto')
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data))
    const hex = Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('')
    attributes += ` checksum="sha-256:${hex}"`
  }
  throwIfAborted(signal)
  return { data, codec, attributes, hashed }
}

interface Attachment {
  readonly attributes: string
  readonly metadata: string
  readonly data: Uint8Array
}

const serializeHeader = (
  blocks: readonly Attachment[],
  codecs: ReadonlySet<string>,
  hashed: boolean,
  start: number,
): Uint8Array => {
  let xml =
    '<?xml version="1.0" encoding="UTF-8"?><xisf version="1.0" xmlns="http://www.pixinsight.com/xisf">'
  let offset = start
  for (const block of blocks) {
    xml += `<Image ${block.attributes} location="attachment:${offset}:${block.data.length}">${block.metadata}</Image>`
    offset += align(block.data.length)
  }
  xml +=
    '<Metadata><Property id="XISF:CreatorApplication" type="String">PureJsImage</Property><Property id="XISF:BlockAlignmentSize" type="UInt16" value="4096"/>'
  if (codecs.size)
    xml += `<Property id="XISF:CompressionCodecs" type="String">${[...codecs].join(':')}</Property>`
  if (hashed) xml += '<Property id="XISF:ChecksumAlgorithms" type="String">sha-256</Property>'
  const result = encoder.encode(`${xml}</Metadata></xisf>`)
  if (result.length > maxHeaderBytes) throw limitExceeded('XISF header exceeds 4 MiB')
  return result
}

/** Encode planar, little-endian, monolithic XISF 1.0 attachments in memory. */
export const encodeXisf = async (options: XisfWriteOptions): Promise<Uint8Array<ArrayBuffer>> => {
  if (!options || !Array.isArray(options.images) || !options.images.length)
    throw invalidInput('XISF requires at least one image')
  const { signal } = options
  throwIfAborted(signal)
  if (options.images.length > 256) throw limitExceeded('Too many XISF images')
  const maximum = positive(options.maxOutputBytes ?? defaultImageLimits.maxInputBytes)
  const limit = positive(options.maxBlockBytes ?? 268435456)
  if (limit > 0x7fff_ffff || maximum > 0x7fff_ffff)
    throw limitExceeded('XISF limits cannot exceed 2147483647 bytes')
  const ids = new Set<string>()
  const blocks: Attachment[] = []
  const codecs = new Set<string>()
  let hashed = false
  let consumed = 0
  let remaining = maxHeaderBytes
  let elements = 8
  for (const image of options.images) {
    throwIfAborted(signal)
    if (!image) throw invalidInput('XISF requires an image')
    const {
      width,
      height,
      values,
      channels = 1,
      colorSpace = channels >= 3 ? 'RGB' : 'Gray',
      layout = 'planar',
      id,
    } = image
    const format = formatOf(values)
    const samples = positive(width) * positive(height) * positive(channels)
    if (!Number.isSafeInteger(samples) || samples !== values.length)
      throw invalidInput('XISF geometry does not match the samples')
    if (channels > 128 || values.byteLength > limit)
      throw limitExceeded('XISF image exceeds channel or block limit')
    if (
      (colorSpace !== 'Gray' && colorSpace !== 'RGB' && colorSpace !== 'CIELab') ||
      (colorSpace !== 'Gray' && channels < 3)
    )
      throw invalidInput('Invalid XISF color space or channel count')
    if (layout !== 'planar' && layout !== 'interleaved')
      throw invalidInput('Invalid XISF sample layout')
    let attributes = `geometry="${width}:${height}:${channels}" sampleFormat="${format}" colorSpace="${colorSpace}" pixelStorage="Planar"`
    if (id !== undefined) {
      if (typeof id !== 'string' || !/^[A-Za-z_]\w{0,255}$/u.test(id) || ids.has(id))
        throw invalidInput('Invalid or duplicate XISF image ID')
      ids.add(id)
      attributes += ` id="${id}"`
    }
    if (format.startsWith('Float')) {
      const bounds = image.bounds ?? [0, 1]
      if (
        !Array.isArray(bounds) ||
        bounds.length !== 2 ||
        !Number.isFinite(bounds[0]) ||
        !Number.isFinite(bounds[1]) ||
        bounds[0] >= bounds[1]
      )
        throw invalidInput('Invalid XISF floating-point bounds')
      attributes += ` bounds="${bounds[0]}:${bounds[1]}"`
    } else if (image.bounds !== undefined)
      throw invalidInput('XISF display bounds require floating-point data')
    elements += 2 + (image.properties?.length ?? 0) + (image.fitsKeywords?.length ?? 0)
    if (elements > 32768) throw limitExceeded('Too many XISF metadata elements')
    const description = metadata(image, channels, remaining)
    remaining -= description.length
    consumed = align(consumed)
    if (4096 + consumed + (image.compression ? 1 : values.byteLength) > maximum)
      throw limitExceeded('XISF exceeds maxOutputBytes')
    const block = await attachment(image, channels, signal)
    if (block.codec) codecs.add(block.codec)
    hashed ||= block.hashed
    consumed += block.data.length
    if (4096 + consumed > maximum) throw limitExceeded('XISF exceeds maxOutputBytes')
    blocks.push({
      attributes: attributes + block.attributes,
      metadata: description,
      data: block.data,
    })
  }
  // Alignment may change the number of digits in an offset. Advance by
  // whole pages until all of the serialized locations fit the header.
  let start = 4096
  let header = serializeHeader(blocks, codecs, hashed, start)
  while (start < 16 + header.length) {
    start = align(16 + header.length)
    header = serializeHeader(blocks, codecs, hashed, start)
  }
  if (start + consumed > maximum) throw limitExceeded('XISF exceeds maxOutputBytes')
  const output = new Uint8Array(start + consumed)
  output.set(encoder.encode('XISF0100'))
  new DataView(output.buffer).setUint32(8, header.length, true)
  output.set(header, 16)
  for (const block of blocks) {
    output.set(block.data, start)
    start += align(block.data.length)
  }
  return output
}
