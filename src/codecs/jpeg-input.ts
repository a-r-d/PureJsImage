import type { ChromaSubsampling, ImageCodec, ImageMetadata } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import { type ImageLimits, validateImageDimensions } from '../limits.ts'
import { type ImageSource, SourceReader } from '../source.ts'
import { xmpOrientation } from '../xmp-orientation.ts'
import { uint16BigEndian } from './helpers.ts'
import { decodeJpeg } from './jpeg-decoder-entry.ts'
import { isJpegExif, jpegXmpPacket, parseJpegExifOrientation } from './jpeg-metadata.ts'

const startOfFrameMarkers = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])
export const standaloneMarkers = new Set([
  0x01, 0xd8, 0xd9, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7,
])

const isJpeg = (header: Uint8Array): boolean =>
  header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff

const adobeTransform = (segment: Uint8Array): number | undefined => {
  if (
    segment.byteLength < 12 ||
    segment[0] !== 0x41 ||
    segment[1] !== 0x64 ||
    segment[2] !== 0x6f ||
    segment[3] !== 0x62 ||
    segment[4] !== 0x65 ||
    segment[5] !== 0
  ) {
    return undefined
  }
  return segment[11]
}

const jpegColorSpace = (
  components: number,
  hasRgbIds: boolean,
  transform: number | undefined,
): string => {
  if (components === 1) return 'gray'
  if (components === 4) return transform === 2 ? 'ycck' : 'cmyk'
  return transform === 0 || hasRgbIds ? 'rgb' : 'ycbcr'
}

const jpegChromaSubsampling = (frame: Uint8Array): ChromaSubsampling | undefined => {
  if (frame[5] === 1) return '400'
  if (frame[5] !== 3) return undefined
  // Each component stores its ID, packed horizontal/vertical sampling and table ID.
  const y = frame[7]
  const cb = frame[10]
  const cr = frame[13]
  if (y === undefined || cb === undefined || cb !== cr) return undefined
  const yH = y >>> 4
  const yV = y & 15
  const cbH = cb >>> 4
  const cbV = cb & 15
  if (yH === cbH && yV === cbV) return '444'
  if (yH === cbH && yV === cbV * 2) return '440'
  if (yH === cbH * 2 && yV === cbV) return '422'
  if (yH === cbH * 2 && yV === cbV * 2) return '420'
  if (yH === cbH * 4 && yV === cbV) return '411'
  return undefined
}

const mpfImageCount = (segment: Uint8Array): number | undefined => {
  if (
    segment.byteLength < 18 ||
    segment[0] !== 0x4d ||
    segment[1] !== 0x50 ||
    segment[2] !== 0x46 ||
    segment[3] !== 0
  ) {
    return undefined
  }
  const tiff = 4
  const littleEndian = segment[tiff] === 0x49 && segment[tiff + 1] === 0x49
  const bigEndian = segment[tiff] === 0x4d && segment[tiff + 1] === 0x4d
  if (!littleEndian && !bigEndian) return undefined
  const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength)
  const read16 = (offset: number): number | undefined =>
    offset >= 0 && offset + 2 <= segment.byteLength
      ? view.getUint16(offset, littleEndian)
      : undefined
  const read32 = (offset: number): number | undefined =>
    offset >= 0 && offset + 4 <= segment.byteLength
      ? view.getUint32(offset, littleEndian)
      : undefined
  if (read16(tiff + 2) !== 42) return undefined
  const relativeIfd = read32(tiff + 4)
  if (relativeIfd === undefined) return undefined
  const ifd = tiff + relativeIfd
  const entries = read16(ifd)
  if (entries === undefined || entries > 4_096 || ifd + 2 + entries * 12 > segment.byteLength) {
    return undefined
  }
  for (let index = 0; index < entries; index += 1) {
    const entry = ifd + 2 + index * 12
    if (read16(entry) !== 0xb001 || read16(entry + 2) !== 4 || read32(entry + 4) !== 1) {
      continue
    }
    const count = read32(entry + 8)
    return count !== undefined && count >= 1 && count <= 1_000 ? count : undefined
  }
  return undefined
}

export const jpegRasterInput: ImageCodec = {
  format: 'jpeg',
  mimeTypes: ['image/jpeg'],
  minimumBytes: 3,
  detect: isJpeg,
  async metadata(source: ImageSource, limits: ImageLimits): Promise<ImageMetadata> {
    const reader = new SourceReader(source, 2)
    let width: number | undefined
    let height: number | undefined
    let bitDepth: number | undefined
    let components: number | undefined
    let hasRgbIds = false
    let chromaSubsampling: ChromaSubsampling | undefined
    let orientation: number | undefined
    let seenExif = false
    let xmp: Uint8Array | null | undefined
    let transform: number | undefined
    let frames: number | undefined

    for (let segments = 0; reader.position < source.size && segments < 10_000; segments += 1) {
      let prefix = reader.readBufferedByte() ?? (await reader.readByte())
      while (prefix !== 0xff && reader.position < source.size)
        prefix = reader.readBufferedByte() ?? (await reader.readByte())
      if (prefix !== 0xff) break

      let marker = reader.readBufferedByte() ?? (await reader.readByte())
      while (marker === 0xff) marker = reader.readBufferedByte() ?? (await reader.readByte())
      if (marker === 0x00 || standaloneMarkers.has(marker)) continue

      const length = reader.readBufferedUint16BE() ?? uint16BigEndian(await reader.read(2), 0)
      if (length < 2)
        throw invalidInput(`JPEG marker 0x${marker.toString(16)} has an invalid length`)
      const payloadLength = length - 2

      if (marker === 0xda) {
        reader.skip(payloadLength)
        break
      }
      if (marker === 0xe1 && orientation === undefined) {
        const segment = await reader.read(payloadLength)
        // Match keepExif(): a second APP1 directory cannot supply a tag
        // missing from the primary directory. An explicit 1 also wins.
        if (!seenExif && isJpegExif(segment)) {
          seenExif = true
          orientation = parseJpegExifOrientation(segment)
        } else {
          // The next source read may reuse segment. Ignore ambiguous packets.
          const packet = jpegXmpPacket(segment)
          if (packet) xmp = xmp === undefined ? Uint8Array.from(packet) : null
        }
        continue
      }
      if (marker === 0xe2 && frames === undefined) {
        frames = mpfImageCount(await reader.read(payloadLength))
        continue
      }
      if (marker === 0xee && transform === undefined) {
        transform = adobeTransform(await reader.read(payloadLength))
        continue
      }
      if (startOfFrameMarkers.has(marker)) {
        const frame = await reader.read(payloadLength)
        if (frame.byteLength < 6) throw invalidInput('JPEG start-of-frame marker is truncated')
        bitDepth = frame[0]
        height = uint16BigEndian(frame, 1)
        width = uint16BigEndian(frame, 3)
        components = frame[5] ?? 0
        if (components < 1 || frame.byteLength < 6 + components * 3) {
          throw invalidInput('JPEG start-of-frame components are truncated')
        }
        // Keep only scalars across reads. APP14 can follow this frame header.
        hasRgbIds = components >= 3 && frame[6] === 0x52 && frame[9] === 0x47 && frame[12] === 0x42
        chromaSubsampling = jpegChromaSubsampling(frame)
        continue
      }
      reader.skip(payloadLength)
    }

    if (
      width === undefined ||
      height === undefined ||
      bitDepth === undefined ||
      components === undefined
    ) {
      throw invalidInput('JPEG dimensions were not found before image data')
    }
    validateImageDimensions(width, height, 1, limits)
    if (orientation === undefined && xmp) orientation = xmpOrientation(xmp)

    return {
      width,
      height,
      format: 'jpeg',
      mimeType: 'image/jpeg',
      hasAlpha: false,
      ...(orientation ? { orientation } : {}),
      colorSpace: jpegColorSpace(components, hasRgbIds, transform),
      bitDepth,
      ...(chromaSubsampling ? { chromaSubsampling } : {}),
      frames: frames ?? 1,
    }
  },
  createDecoder: decodeJpeg,
}
