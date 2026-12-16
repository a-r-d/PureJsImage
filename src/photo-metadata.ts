import type { AbortOptions } from './abort.ts'
import { crc32 } from './codecs/crc32.ts'
import { detectIsobmffBrands } from './codecs/isobmff-brands.ts'
import { walkJpegMarkers } from './codecs/jpeg-marker-walk.ts'
import { isPng } from './codecs/png-common.ts'
import { inflateWebPng } from './codecs/png-inflate.ts'
import { parseWebp } from './codecs/webp-input.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import { writeJpegMetadata } from './jpeg-metadata.ts'
import { defaultImageLimits } from './limits.ts'
import { directory, type JpegTags } from './photo-tags.ts'
import { type ImageSink, sinkSignal } from './sink.ts'
import { MemorySource } from './source.ts'

export interface PhotoMetadataOptions extends AbortOptions {
  /** Replace the EXIF directory, or remove it with null. */
  readonly exif?: JpegTags | null
  /** A complete UTF-8 packet. null removes it and omission preserves it. */
  readonly xmp?: string | null
}

const utf8 = new TextEncoder()
const keyword = utf8.encode('XML:com.adobe.xmp\0')
const jpegId = utf8.encode('http://ns.adobe.com/xap/1.0/\0')
const extended = utf8.encode('http://ns.adobe.com/xmp/extension/\0')
const starts = (bytes: Uint8Array, id: Uint8Array) => id.every((v, i) => bytes[i] === v)
const maxPacket = 65533 - jpegId.length
function decode(data: Uint8Array) {
  if (data.length > maxPacket) throw limitExceeded('XMP exceeds one standard JPEG packet')
  if (!data.length || data.includes(0)) throw invalidInput('Expected a nonempty UTF-8 XMP packet')
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } catch {
    throw invalidInput('Invalid XMP encoding')
  }
}
const jpeg = (data: Uint8Array) => data[0] === 255 && data[1] === 216
interface Range {
  start: number
  end: number
}
interface Part extends Range {
  compressed?: boolean
  body: Uint8Array
}
interface Index {
  png: boolean
  extended: boolean
  xmp?: Part
  exif?: Part
}

function four(data: Uint8Array, p: number) {
  return String.fromCharCode(
    Number(data[p]),
    Number(data[p + 1]),
    Number(data[p + 2]),
    Number(data[p + 3]),
  )
}
// Validate container boundaries before the first write. Keep only the ranges to edit.
function index(data: Uint8Array, signal?: AbortSignal): Index {
  const png = isPng(data)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (!png && (four(data, 0) !== 'RIFF' || four(data, 8) !== 'WEBP'))
    throw unsupportedOperation('Expected JPEG, PNG or WebP')
  if (!png && view.getUint32(4, true) !== data.length - 8)
    throw invalidInput('Invalid WebP container length')
  const result: Index = { png, extended: false }
  let count = 0,
    pixels = false,
    done = false
  for (let start = png ? 8 : 12; start < data.length; ) {
    signal?.throwIfAborted()
    if (++count > 65536) throw limitExceeded('Too many image chunks')
    if (done || start + 8 > data.length) throw invalidInput('Invalid chunk header')
    const size = view.getUint32(start + (png ? 0 : 4), !png)
    const name = four(data, start + (png ? 4 : 0))
    const last = start + 8 + size,
      end = last + (png ? 4 : size % 2)
    if (end > data.length) throw invalidInput('Truncated image chunk')
    const body = data.subarray(start + 8, last)
    if (png) {
      if (count === 1 && (name !== 'IHDR' || size !== 13)) throw invalidInput('Missing PNG header')
      if (crc32(data.subarray(start + 4, last)) !== view.getUint32(last))
        throw invalidInput('Invalid PNG checksum')
      if (name === 'acTL') throw unsupportedOperation('Expected a still PNG')
      if (name === 'IDAT') pixels = true
      if (name === 'IEND' && size === 0) done = true
    } else {
      if (name === 'VP8X') result.extended = true
      if (name === 'ANMF' || name === 'ANIM') throw unsupportedOperation('Expected a still WebP')
      if (name === 'VP8 ' || name === 'VP8L') pixels = true
    }
    const text =
      png && (name === 'iTXt' || name === 'tEXt' || name === 'zTXt') && starts(body, keyword)
    if (text || (!png && name === 'XMP ')) {
      if (result.xmp) throw unsupportedOperation('Multiple XMP packets')
      let pos = 0
      let compressed = false
      if (text && name === 'iTXt') {
        compressed = body[keyword.length] === 1
        if ((!compressed && body[keyword.length] !== 0) || body[keyword.length + 1] !== 0)
          throw unsupportedOperation('Unsupported iTXt compression')
        pos = keyword.length + 2
        for (let j = 0; j < 2; j++) {
          pos = body.indexOf(0, pos) + 1
          if (!pos) throw invalidInput('Malformed XMP text chunk')
        }
      }
      if (text && name !== 'iTXt') {
        compressed = name === 'zTXt'
        if (compressed && body[keyword.length] !== 0)
          throw unsupportedOperation('Unsupported zTXt compression')
        pos = keyword.length + Number(compressed)
      }
      result.xmp = { start, end, body: body.subarray(pos), compressed }
    }
    if (name === (png ? 'eXIf' : 'EXIF')) {
      if (result.exif) throw unsupportedOperation('Multiple EXIF directories')
      result.exif = { start, end, body }
    }
    start = end
  }
  if (!pixels || (png && !done)) throw invalidInput('Incomplete image')
  return result
}

/** Read a single standard XMP packet without interpreting its XML or resolving resources. */
export async function readXmp(
  data: Uint8Array,
  options: AbortOptions = {},
): Promise<string | undefined> {
  options.signal?.throwIfAborted()
  if (!jpeg(data)) {
    // The AVIF parser accepts a 16-byte extended ftyp header and up to 4096 payload bytes.
    const brands = detectIsobmffBrands(data.subarray(0, 16 + 4096))
    if (brands.includes('avif') || brands.includes('avis')) {
      const { preservedAvifMetadata } = await import('./codecs/avif-metadata.ts')
      options.signal?.throwIfAborted()
      const { xmp } = await preservedAvifMetadata(
        new MemorySource(data),
        defaultImageLimits,
        { exif: false, icc: false, xmp: true },
        maxPacket,
      )
      options.signal?.throwIfAborted()
      return xmp && decode(xmp)
    }
    const part = index(data, options.signal).xmp
    if (!part?.compressed) return part && decode(part.body)
    if (typeof DecompressionStream !== 'function')
      throw unsupportedOperation('Compressed XMP requires DecompressionStream')
    const compressed = part.body
    if (compressed.length > 131072) throw limitExceeded('Compressed XMP exceeds 128 KiB')
    async function* chunks() {
      for (let i = 0; i < compressed.length; i += 1024) {
        options.signal?.throwIfAborted()
        yield Uint8Array.from(compressed.subarray(i, i + 1024))
      }
    }
    const bytes = new Uint8Array(maxPacket)
    let position = 0
    for await (const chunk of inflateWebPng(chunks(), maxPacket)) {
      options.signal?.throwIfAborted()
      bytes.set(chunk, position)
      position += chunk.length
    }
    return decode(bytes.subarray(0, position))
  }
  let packet: string | undefined
  let scan = false
  for (const marker of walkJpegMarkers(data, { ...options, maximumMarkerCount: 4096 })) {
    if (marker.marker === 218) scan = true
    if (marker.marker === 217 && marker.end !== data.length)
      throw unsupportedOperation('Expected a single JPEG without appended data')
    if (marker.marker !== 225) continue
    const body = data.subarray(marker.payloadOffset, marker.end)
    if (starts(body, extended)) throw unsupportedOperation('Extended XMP is unsupported')
    if (starts(body, jpegId)) {
      if (packet !== undefined) throw unsupportedOperation('Multiple XMP packets')
      packet = decode(body.subarray(jpegId.length))
    }
  }
  if (!scan) throw invalidInput('Missing JPEG scan')
  return packet
}
function chunk(png: boolean, name: string, body: Uint8Array) {
  const size = body.length
  const bytes = new Uint8Array(8 + size + (png ? 4 : size % 2))
  const view = new DataView(bytes.buffer)
  view.setUint32(png ? 0 : 4, size, !png)
  bytes.set(utf8.encode(name), png ? 4 : 0)
  bytes.set(body, 8)
  if (png) view.setUint32(size + 8, crc32(bytes.subarray(4, size + 8)))
  return bytes
}

/** Rewrite metadata on one encoded still. No decompression or second image buffer. */
export async function writePhotoMetadata(
  data: Uint8Array,
  sink: ImageSink,
  options: PhotoMetadataOptions,
) {
  if (jpeg(data)) return writeJpegMetadata(data, sink, options)
  try {
    const { signal, exif, xmp } = options
    if (signal) sink[sinkSignal]?.(signal)
    signal?.throwIfAborted()
    const old = index(data, signal)
    const { png } = old
    const remove: Range[] = []
    const add: Uint8Array[] = []
    if (exif !== undefined && old.exif) remove.push(old.exif)
    if (xmp !== undefined && old.xmp) remove.push(old.xmp)
    if (exif != null) add.push(chunk(png, png ? 'eXIf' : 'EXIF', directory(exif)))
    if (xmp != null) {
      if (typeof xmp !== 'string' || xmp.length > maxPacket)
        throw invalidInput('Invalid XMP packet')
      const packet = utf8.encode(xmp)
      if (decode(packet) !== xmp) throw invalidInput('Invalid XMP characters')
      const payload = png ? new Uint8Array(keyword.length + 4 + packet.length) : packet
      if (png) {
        payload.set(keyword)
        payload.set(packet, keyword.length + 4)
      }
      add.push(chunk(png, png ? 'iTXt' : 'XMP ', payload))
    }
    async function write(bytes: Uint8Array) {
      for (let i = 0; i < bytes.length; i += 65536) {
        signal?.throwIfAborted()
        await sink.write(bytes.subarray(i, i + 65536))
      }
    }
    let cursor = 33
    if (png) {
      await write(data.subarray(0, cursor))
      for (const part of add) await write(part)
    } else {
      const image = await parseWebp(data)
      if (image.animated) throw unsupportedOperation('Expected a still WebP')
      cursor = old.extended ? 30 : 12
      const header = new Uint8Array(30)
      header.set(data.subarray(0, 12))
      header.set(utf8.encode('VP8X'), 12)
      header[16] = 10
      header[20] =
        (image.icc ? 32 : 0) |
        (image.hasAlpha ? 16 : 0) |
        ((exif === undefined ? old.exif : exif) ? 8 : 0) |
        ((xmp === undefined ? old.xmp : xmp) ? 4 : 0)
      for (let i = 0; i < 3; i++) {
        header[24 + i] = (image.width - 1) >> (8 * i)
        header[27 + i] = (image.height - 1) >> (8 * i)
      }
      const length =
        data.length -
        cursor +
        22 +
        add.reduce((n, b) => n + b.length, 0) -
        remove.reduce((n, p) => n + p.end - p.start, 0)
      if (length > 0xffffffff) throw limitExceeded('WebP exceeds RIFF length limit')
      new DataView(header.buffer).setUint32(4, length, true)
      await write(header)
    }
    for (const part of remove.sort((a, b) => a.start - b.start)) {
      await write(data.subarray(cursor, part.start))
      cursor = part.end
    }
    await write(data.subarray(cursor))
    if (!png) for (const part of add) await write(part)
    signal?.throwIfAborted()
    await sink.close()
  } catch (error) {
    await sink.abort(error).catch(() => {})
    throw error
  }
}
