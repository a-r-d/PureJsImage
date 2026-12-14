import type { AbortOptions } from './abort.ts'
import { walkJpegMarkers } from './codecs/jpeg-marker-walk.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import type { ImageSink } from './sink.ts'

export interface JpegTags {
  readonly description?: string
  readonly artist?: string
  readonly copyright?: string
  readonly software?: string
  readonly orientation?: number
}
export interface JpegMetadataOptions {
  /** Write a fresh IFD0. null removes the existing EXIF segment. */
  readonly exif?: JpegTags | null
  /** A complete standard UTF-8 XMP packet. null removes it. */
  readonly xmp?: string | null
  /** Pixels per inch, in both directions. */
  readonly dpi?: number
}
const utf8 = new TextEncoder()
const xmpId = utf8.encode('http://ns.adobe.com/xap/1.0/\0')
const extendedId = utf8.encode('http://ns.adobe.com/xmp/extension/\0')
const exifId = utf8.encode('Exif\0\0')
const jfifId = utf8.encode('JFIF\0')
const mpfId = utf8.encode('MPF\0')
const starts = (bytes: Uint8Array, id: Uint8Array) => id.every((b, i) => bytes[i] === b)

function app1(id: Uint8Array, body: Uint8Array) {
  const length = 2 + id.length + body.length
  if (length > 65535) throw limitExceeded('Metadata exceeds one JPEG APP1 segment')
  const result = new Uint8Array(length + 2)
  result.set([255, 225, length >> 8, length & 255])
  result.set(id, 4)
  result.set(body, 4 + id.length)
  return result
}

function directory(tags: JpegTags, dpi?: number) {
  if (!tags || typeof tags !== 'object' || Array.isArray(tags))
    throw invalidInput('Expected JPEG EXIF tags')
  const fields: { tag: number; type: number; value: Uint8Array }[] = []
  for (const [name, tag] of [
    ['description', 270],
    ['software', 305],
    ['artist', 315],
    ['copyright', 33432],
  ] as const) {
    const value = tags[name]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > 65526 || !/^[ -~]+$/.test(value))
      throw invalidInput('EXIF text requires printable ASCII')
    fields.push({ tag, type: 2, value: utf8.encode(`${value}\0`) })
  }
  const o = tags.orientation
  if (o !== undefined) {
    if (!Number.isInteger(o) || o < 1 || o > 8) throw invalidInput('Invalid EXIF orientation')
    fields.push({ tag: 274, type: 3, value: Uint8Array.of(0, o) })
  }
  if (dpi !== undefined) {
    const value = Uint8Array.of(0, 0, dpi >> 8, dpi & 255, 0, 0, 0, 1)
    for (const tag of [282, 283]) fields.push({ tag, type: 5, value })
    fields.push({ tag: 296, type: 3, value: Uint8Array.of(0, 2) })
  }
  fields.sort((a, b) => a.tag - b.tag)
  let offset = 14 + 12 * fields.length
  const length = fields.reduce(
    (n, f) => n + (f.value.length > 4 ? f.value.length + (f.value.length % 2) : 0),
    offset,
  )
  if (length > 65527) throw limitExceeded('EXIF exceeds one JPEG APP1 segment')
  const bytes = new Uint8Array(length)
  bytes.set([77, 77, 0, 42, 0, 0, 0, 8, 0, fields.length])
  const view = new DataView(bytes.buffer)
  let entry = 10
  for (const { tag, type, value } of fields) {
    view.setUint16(entry, tag)
    view.setUint16(entry + 2, type)
    view.setUint32(entry + 4, type === 2 ? value.length : 1)
    if (value.length <= 4) bytes.set(value, entry + 8)
    else {
      view.setUint32(entry + 8, offset)
      bytes.set(value, offset)
      offset += value.length + (value.length % 2)
    }
    entry += 12
  }
  return app1(exifId, bytes)
}

function prepare({ dpi, xmp, exif }: JpegMetadataOptions) {
  if (dpi !== undefined && (!Number.isInteger(dpi) || dpi < 1 || dpi > 65535))
    throw invalidInput('JPEG density must be 1 to 65535 DPI')
  if (
    xmp != null &&
    (typeof xmp !== 'string' || !xmp.length || xmp.length > 65533 || xmp.includes('\0'))
  )
    throw invalidInput('Expected one UTF-8 XMP packet')
  return {
    dpi,
    exif: exif != null ? directory(exif, dpi) : undefined,
    xmp: xmp != null ? app1(xmpId, utf8.encode(xmp)) : undefined,
  }
}

function jfif(dpi: number) {
  return Uint8Array.of(
    255,
    224,
    0,
    16,
    74,
    70,
    73,
    70,
    0,
    1,
    1,
    1,
    dpi >> 8,
    dpi,
    dpi >> 8,
    dpi,
    0,
    0,
  )
}

/** Decorate an ordinary PureJsImage JPEG encoder sink. The encoder writes SOI + JFIF first. */
export function jpegMetadataSink(sink: ImageSink, options: JpegMetadataOptions): ImageSink {
  const { dpi, exif, xmp } = prepare(options)
  const replaceExif = options.exif !== undefined || dpi !== undefined
  const prefix = new Uint8Array(30)
  let used = 0
  return {
    async write(chunk) {
      if (used === prefix.length) return sink.write(chunk)
      const n = Math.min(chunk.length, prefix.length - used)
      prefix.set(chunk.subarray(0, n), used)
      used += n
      if (used < prefix.length) return
      if (
        !starts(prefix, Uint8Array.of(255, 216, 255, 224, 0, 16)) ||
        !starts(prefix.subarray(6), jfifId)
      )
        throw unsupportedOperation('Expected an ordinary JPEG encoder preamble')
      if (replaceExif && starts(prefix.subarray(24), exifId))
        throw unsupportedOperation('Omit keepExif when writing new EXIF or DPI')
      if (dpi !== undefined) prefix.set(jfif(dpi), 2)
      await sink.write(prefix.subarray(0, 20))
      if (exif) await sink.write(exif)
      if (xmp) await sink.write(xmp)
      await sink.write(prefix.subarray(20))
      if (n < chunk.length) await sink.write(chunk.subarray(n))
    },
    async close() {
      if (used !== prefix.length) throw invalidInput('Missing JPEG encoder header')
      await sink.close()
    },
    abort: (reason) => sink.abort(reason),
  }
}

/** Replace selected header segments in a single JPEG without decoding or recompressing scans.
 * Omitted fields stay in the original file. EXIF replacement does not merge old fields. */
export async function writeJpegMetadata(
  data: Uint8Array,
  sink: ImageSink,
  options: JpegMetadataOptions & AbortOptions,
) {
  try {
    const { dpi, exif, xmp } = prepare(options)
    const drop: { start: number; end: number }[] = []
    let insert = 2,
      seenScan = false
    for (const marker of walkJpegMarkers(data, {
      maximumMarkerCount: 4096,
      ...(options.signal && { signal: options.signal }),
    })) {
      const { marker: code, payloadOffset, markerOffset: start, end } = marker
      if (code === 218) seenScan = true
      if (code === 217 && end !== data.length)
        throw unsupportedOperation('Expected a single JPEG without appended data')
      if (code < 224 || code > 239) continue
      const body = data.subarray(payloadOffset, end)
      if (code === 226 && starts(body, mpfId))
        throw unsupportedOperation('Cannot rewrite compound JPEG offsets')
      if (code === 224 && starts(body, jfifId)) {
        if (dpi !== undefined) drop.push({ start, end })
        else if (start === 2) insert = end
      }
      if (code !== 225) continue
      if (starts(body, extendedId) && options.xmp !== undefined)
        throw unsupportedOperation('Extended XMP replacement is unsupported')
      if (starts(body, exifId)) {
        if (options.exif !== undefined) drop.push({ start, end })
        else if (dpi !== undefined)
          throw unsupportedOperation('Replace or remove EXIF to change DPI')
      }
      if (starts(body, xmpId) && options.xmp !== undefined) drop.push({ start, end })
    }
    if (!seenScan) throw invalidInput('Missing JPEG scan')
    const write = async (bytes: Uint8Array) => {
      options.signal?.throwIfAborted()
      for (let i = 0; i < bytes.length; i += 65536) {
        options.signal?.throwIfAborted()
        await sink.write(bytes.subarray(i, i + 65536))
      }
    }
    await write(data.subarray(0, insert))
    if (dpi !== undefined) await write(jfif(dpi))
    if (exif) await write(exif)
    if (xmp) await write(xmp)
    let start = insert
    for (const segment of drop) {
      await write(data.subarray(start, segment.start))
      start = segment.end
    }
    await write(data.subarray(start))
    options.signal?.throwIfAborted()
    await sink.close()
  } catch (error) {
    await sink.abort(error).catch(() => {})
    throw error
  }
}
