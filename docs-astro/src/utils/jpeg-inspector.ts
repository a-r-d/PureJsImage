import { defaultImageLimits, MemorySource } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { type JpegMarkerSegment, walkJpegMarkers } from '../../../src/codecs/jpeg-marker-walk.ts'
import { isJpegExif } from '../../../src/codecs/jpeg-metadata.ts'

const maxBytes = 32 * 1024 * 1024
const modes = new Map([
  [0xc0, 'Baseline'],
  [0xc1, 'Extended sequential'],
  [0xc2, 'Progressive'],
])
const markerNames = new Map([
  [0xc0, 'SOF0'],
  [0xc1, 'SOF1'],
  [0xc2, 'SOF2'],
  [0xc4, 'DHT'],
  [0xd9, 'EOI'],
  [0xda, 'SOS'],
  [0xdb, 'DQT'],
  [0xdd, 'DRI'],
  [0xfe, 'COM'],
])

function markerName(marker: number): string {
  if (marker >= 0xe0 && marker <= 0xef) return `APP${marker - 0xe0}`
  return markerNames.get(marker) ?? `0xFF${marker.toString(16).toUpperCase().padStart(2, '0')}`
}

// Keep only fixed labels and offsets. Never include a metadata payload in the report.
function metadataLabel(marker: number, payload: Uint8Array): string {
  const startsWith = (text: string) =>
    text.length <= payload.length &&
    String.fromCharCode(...payload.subarray(0, text.length)) === text
  if (marker === 0xe1 && isJpegExif(payload)) return 'EXIF'
  if (
    marker === 0xe1 &&
    (startsWith('http://ns.adobe.com/xap/1.0/\0') ||
      startsWith('http://ns.adobe.com/xmp/extension/\0'))
  )
    return 'XMP'
  if (marker === 0xe2 && startsWith('ICC_PROFILE\0')) return 'ICC'
  if (marker === 0xfe) return 'Comment'
  return ''
}

function frameComponents(payload: Uint8Array): number[] {
  if (payload[0] !== 8) throw new Error('Choose an 8-bit JPEG.')
  const count = payload[5] ?? 0
  if (![1, 3, 4].includes(count) || payload.length !== 6 + 3 * count) {
    throw new Error('Expected a JPEG frame with one, three or four components.')
  }
  const ids: number[] = []
  for (let i = 6; i < payload.length; i += 3) {
    const id = payload[i]
    const factor = payload[i + 1] ?? 0
    if (
      id === undefined ||
      ids.includes(id) ||
      factor >> 4 < 1 ||
      factor >> 4 > 4 ||
      (factor & 15) < 1 ||
      (factor & 15) > 4
    ) {
      throw new Error('JPEG component IDs or sampling factors are invalid.')
    }
    ids.push(id)
  }
  return ids
}

function readScan(
  payload: Uint8Array,
  frame: number[],
  progressive: boolean,
  segment: JpegMarkerSegment,
  end: number,
) {
  const count = payload[0] ?? 0
  if (!count || count > frame.length || payload.length !== 4 + 2 * count || end <= segment.end) {
    throw new Error('The JPEG scan header or scan length is invalid.')
  }
  const components: number[] = []
  for (let i = 0; i < count; i++) {
    const id = payload[1 + i * 2]
    if (id === undefined || !frame.includes(id) || components.includes(id)) {
      throw new Error('The JPEG scan refers to an invalid component.')
    }
    components.push(id)
  }
  const start = payload[1 + 2 * count] ?? 0
  const stop = payload[2 + 2 * count] ?? 0
  const bits = payload[3 + 2 * count] ?? 0
  const high = bits >> 4
  const low = bits & 15
  if (
    progressive
      ? start > stop ||
        stop > 63 ||
        (start === 0 ? stop !== 0 : count !== 1) ||
        high > 13 ||
        low > 13 ||
        (high !== 0 && high !== low + 1)
      : start !== 0 || stop !== 63 || bits !== 0
  ) {
    throw new Error('The scan frequency range or refinement bits are invalid.')
  }
  return {
    components,
    start,
    stop,
    high,
    low,
    dataOffset: segment.end,
    end,
    bytes: end - segment.end,
  }
}

export async function inspectJpeg(file: Blob) {
  if (file.size > maxBytes) throw new Error('Choose a JPEG of 32 MiB or less.')
  const data = new Uint8Array(await file.arrayBuffer())
  const segments = Array.from(walkJpegMarkers(data, { maximumMarkerCount: 512 }))
  const markers = [{ name: 'SOI', offset: 0, bytes: 2, label: '' }]
  const scans: ReturnType<typeof readScan>[] = []
  let mode: string | undefined
  let components: number[] = []
  let end = 0
  for (const [index, segment] of segments.entries()) {
    const { marker, markerOffset, payloadOffset } = segment
    const payload = data.subarray(payloadOffset, segment.end)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4) {
      if (mode || !modes.has(marker))
        throw new Error('Choose a single baseline, extended sequential or progressive JPEG frame.')
      mode = modes.get(marker)
      components = frameComponents(payload)
    }
    if (marker === 0xd8) throw new Error('Unexpected second JPEG start marker.')
    if (marker === 0xda) {
      if (scans.length >= 128) throw new Error('Choose a JPEG with at most 128 scans.')
      scans.push(
        readScan(
          payload,
          components,
          mode === 'Progressive',
          segment,
          segments[index + 1]?.markerOffset ?? 0,
        ),
      )
    }
    markers.push({
      name: markerName(marker),
      offset: markerOffset,
      bytes: segment.end - markerOffset,
      label: metadataLabel(marker, payload),
    })
    end = segment.end
  }
  if (!mode || !scans.length) throw new Error('JPEG frame or scan is missing.')
  const { width, height, colorSpace, chromaSubsampling } = await jpegCodec.metadata(
    new MemorySource(data),
    {
      ...defaultImageLimits,
      maxPixels: 100_000_000,
    },
  )
  const sampling =
    colorSpace === 'gray'
      ? '4:0:0'
      : colorSpace === 'ycbcr'
        ? (chromaSubsampling?.split('').join(':') ?? 'Other')
        : 'N/A'
  return {
    width,
    height,
    colorSpace,
    sampling,
    mode,
    components,
    markers,
    scans,
    fileBytes: file.size,
    trailingBytes: file.size - end,
  }
}

export type JpegReport = Awaited<ReturnType<typeof inspectJpeg>>
