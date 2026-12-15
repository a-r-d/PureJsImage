import { invalidInput, unsupportedOperation } from '../errors.ts'
import { readExactly } from '../source.ts'
import { ascii, uint16BigEndian, uint32BigEndian } from './helpers.ts'
import {
  type IsobmffBox,
  type IsobmffReader,
  type IsobmffSampleTable,
  parseFullBox,
  parseIsobmffSampleTable,
  readSizedInteger,
} from './isobmff.ts'

export interface HeifTrack {
  readonly id: number
  readonly width: number
  readonly height: number
  readonly properties: readonly IsobmffBox[]
  readonly samples: IsobmffSampleTable
  readonly precedingSync: Int32Array
  readonly presentation: readonly PresentationSample[]
  readonly timescale: number
  readonly levels: number
  readonly playback: Playback | undefined
}

const optional = (boxes: readonly IsobmffBox[], type: string): IsobmffBox | undefined => {
  const matches = boxes.filter((box) => box.type === type)
  if (matches.length > 1) throw invalidInput(`HEIF track has duplicate ${type} boxes`)
  return matches[0]
}

const required = (boxes: readonly IsobmffBox[], type: string): IsobmffBox => {
  const box = optional(boxes, type)
  if (!box) throw invalidInput(`HEIF track requires one ${type} box`)
  return box
}

const children = (reader: IsobmffReader, box: IsobmffBox) => reader.boxes(box.contentStart, box.end)

const timescale = async (reader: IsobmffReader, header: IsobmffBox): Promise<number> => {
  const bytes = await reader.payload(header, 4096)
  const { version } = parseFullBox(bytes, header.type, 'HEIF')
  const offset = version === 1 ? 20 : 12
  if (version > 1 || bytes.length < offset + 4) throw invalidInput('Invalid HEIF time header')
  const value = uint32BigEndian(bytes, offset)
  if (!value) throw invalidInput('HEIF timescale must be positive')
  return value
}

interface TrackHeader {
  readonly id: number
  readonly boxes: readonly IsobmffBox[]
  readonly media: readonly IsobmffBox[]
  readonly duration: number
  readonly thumbnailOf: number | undefined
}

const pictureTrack = async (
  reader: IsobmffReader,
  track: IsobmffBox,
): Promise<TrackHeader | undefined> => {
  const boxes = await children(reader, track)
  const media = await children(reader, required(boxes, 'mdia'))
  const handler = await reader.payload(required(media, 'hdlr'))
  if (handler.length < 12) throw invalidInput('Truncated HEIF track handler')
  const type = ascii(handler, 8, 4)
  // Auxiliary video can carry the alpha plane. Skipping it would silently
  // turn a transparent sequence into an opaque one.
  if (type === 'auxv') throw unsupportedOperation('HEIF auxiliary sequence tracks are unsupported')
  if (type !== 'pict') return undefined
  const header = await reader.payload(required(boxes, 'tkhd'), 4096)
  const { version, flags } = parseFullBox(header, 'tkhd', 'HEIF')
  if ((flags & 1) === 0) return undefined
  const wide = version === 1
  const matrix = wide ? 52 : 40
  if (version > 1 || header.length < matrix + 44) throw invalidInput('Invalid HEIF track header')
  const id = uint32BigEndian(header, wide ? 20 : 12)
  if (!id) throw invalidInput('Invalid HEIF track ID')
  const identity = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824]
  if (identity.some((value, i) => uint32BigEndian(header, matrix + i * 4) !== value)) {
    throw unsupportedOperation('HEIF sequence track transforms are unsupported')
  }
  const durationOffset = wide ? 28 : 20
  const durationSize = wide ? 8 : 4
  const unknownDuration = header
    .subarray(durationOffset, durationOffset + durationSize)
    .every((byte) => byte === 255)
  const duration = unknownDuration
    ? Infinity
    : readSizedInteger(header, durationOffset, durationSize, 'HEIF tkhd')
  const reference = optional(boxes, 'tref')
  let thumbnailOf: number | undefined
  if (reference) {
    const refs = await children(reader, reference)
    if (refs.some((box) => box.type === 'auxl'))
      throw unsupportedOperation('HEIF auxiliary sequence tracks are unsupported')
    const thumbnail = optional(refs, 'thmb')
    if (thumbnail) {
      const payload = await reader.payload(thumbnail, 4)
      if (payload.length !== 4) throw invalidInput('Invalid HEIF thumbnail track reference')
      thumbnailOf = uint32BigEndian(payload, 0)
    }
  }
  return { id, boxes, media, duration, thumbnailOf }
}

interface PresentationSample {
  readonly sample: number
  readonly start: number
  readonly duration: number
}

// Keep decode indices for reference lookup even when a sample is hidden or
// presentation order differs from the order of the coded pictures.
const presentationOrder = async (
  reader: IsobmffReader,
  boxes: readonly IsobmffBox[],
  { durations }: IsobmffSampleTable,
): Promise<PresentationSample[]> => {
  const ctts = optional(boxes, 'ctts')
  const offsets = ctts ? await reader.payload(ctts, 8 + 8 * durations.length) : undefined
  let signed = false
  if (offsets) {
    const { version, flags } = parseFullBox(offsets, 'ctts', 'HEIF')
    if (
      version > 1 ||
      flags ||
      offsets.length < 8 ||
      offsets.length !== 8 + uint32BigEndian(offsets, 4) * 8
    )
      throw invalidInput('Invalid HEIF composition offset table')
    signed = version === 1
  }
  const visible: PresentationSample[] = []
  let position = 8
  let remaining = 0
  let offset = 0
  let time = 0
  for (const [sample, duration] of durations.entries()) {
    if (offsets) {
      if (!remaining) {
        if (position >= offsets.length) throw invalidInput('Incomplete HEIF composition offsets')
        remaining = uint32BigEndian(offsets, position)
        if (!remaining || remaining > durations.length - sample)
          throw invalidInput('Invalid HEIF composition sample count')
        const value = uint32BigEndian(offsets, position + 4)
        offset = signed ? value | 0 : value
        position += 8
      }
      remaining--
    }
    // HEIF uses INT32_MIN for a non-output sample.
    if (offset !== -0x80000000) visible.push({ sample, start: time + offset, duration })
    time += duration
    if (!Number.isSafeInteger(time + 0xffffffff)) throw invalidInput('HEIF timeline is too long')
  }
  if (offsets && position !== offsets.length) throw invalidInput('Extra HEIF composition offsets')
  if (!visible.length) throw invalidInput('HEIF track has no visible samples')
  if (offsets) {
    visible.sort((a, b) => a.start - b.start)
    for (const [i, frame] of visible.entries()) {
      const next = visible[i + 1]
      if (!next) break
      if (next.start === frame.start)
        throw unsupportedOperation('Coincident HEIF presentation times are unsupported')
      visible[i] = { ...frame, duration: next.start - frame.start }
    }
  }
  return visible
}

interface Playback {
  readonly plays: number
  readonly frameCount: number
}

const playbackPlan = async (
  reader: IsobmffReader,
  movie: readonly IsobmffBox[],
  track: TrackHeader,
  presentation: readonly PresentationSample[],
  scale: number,
): Promise<Playback | undefined> => {
  const frameCount = presentation.length
  const edits = optional(track.boxes, 'edts')
  if (!edits) return { plays: 1, frameCount }
  const data = await reader.payload(required(await children(reader, edits), 'elst'))
  const { version, flags } = parseFullBox(data, 'elst', 'HEIF')
  const size = version === 1 ? 8 : 4
  if (
    version > 1 ||
    data.length < 8 ||
    data.length !== 8 + uint32BigEndian(data, 4) * (2 * size + 4)
  )
    throw invalidInput('Invalid HEIF edit list')
  // Frame selection uses media samples. Only replay edits covering the whole track
  // can be copied to an animation encoder without changing the timeline.
  if (
    uint32BigEndian(data, 4) !== 1 ||
    flags > 1 ||
    uint32BigEndian(data, 8 + size * 2) !== 65536 ||
    ((data[8 + size] ?? 0) & 128) !== 0
  )
    return undefined
  const start = readSizedInteger(data, 8 + size, size, 'HEIF media time')
  if (start !== presentation[0]?.start) return undefined
  const duration = readSizedInteger(data, 8, size, 'HEIF edit')
  const movieScale = await timescale(reader, required(movie, 'mvhd'))
  const ticks = presentation.reduce((sum, frame) => sum + frame.duration, 0)
  // A non-repeating edit can run past the last visible sample. Stop at
  // the end of the available media, as for a hidden leading sync picture.
  const span = BigInt(duration) * BigInt(scale)
  const media = BigInt(ticks) * BigInt(movieScale)
  if (!flags) return span >= media ? { plays: 1, frameCount } : undefined
  if (!duration || span !== media) return undefined
  if (track.duration === Infinity) return { plays: 0, frameCount }
  if (!track.duration) return undefined
  const repeats = Math.floor(track.duration / duration)
  const remainder = track.duration % duration
  if (!remainder) return { plays: repeats, frameCount }

  // A partial last play cannot use the output loop field. Stream the repeats
  // by cycling sample indices, without allocating an expanded timeline.
  const stop = BigInt(remainder) * BigInt(scale)
  let elapsed = 0
  for (const [index, frame] of presentation.entries()) {
    elapsed += frame.duration
    if (BigInt(elapsed) * BigInt(movieScale) === stop) {
      const count = repeats * frameCount + index + 1
      return Number.isSafeInteger(count) ? { plays: 1, frameCount: count } : undefined
    }
  }
  return undefined
}

const checkDataReference = async (reader: IsobmffReader, minf: readonly IsobmffBox[]) => {
  const info = required(minf, 'dinf')
  const dref = required(await children(reader, info), 'dref')
  if (dref.end - dref.contentStart < 8) throw invalidInput('Truncated HEIF data reference')
  const entries = await reader.boxes(dref.contentStart + 8, dref.end)
  const data = await readExactly(reader.source, dref.contentStart, 8)
  const entry = entries[0]
  if (uint32BigEndian(data, 0) !== 0 || entries.length !== uint32BigEndian(data, 4) || !entry)
    throw invalidInput('Invalid HEIF data references')
  if (
    entry.type !== 'url ' ||
    entry.end - entry.contentStart !== 4 ||
    uint32BigEndian(await reader.payload(entry), 0) !== 1
  )
    throw unsupportedOperation('External HEIF sequence data is unsupported')
}

export const parseHeifTrack = async (
  reader: IsobmffReader,
  top: readonly IsobmffBox[],
  level: number,
  maximumFrames: number,
): Promise<HeifTrack> => {
  const movie = await children(reader, required(top, 'moov'))
  if (movie.some((box) => box.type === 'mvex') || top.some((box) => box.type === 'moof'))
    throw unsupportedOperation('Fragmented HEIF sequences are unsupported')
  const tracks: TrackHeader[] = []
  for (const box of movie) {
    if (box.type !== 'trak') continue
    const track = await pictureTrack(reader, box)
    if (track) tracks.push(track)
  }
  if (new Set(tracks.map((track) => track.id)).size !== tracks.length)
    throw invalidInput('HEIF sequence has duplicate picture track IDs')
  const main = tracks.filter((track) => track.thumbnailOf === undefined)
  if (main.length > 1) throw unsupportedOperation('Multiple HEIF picture tracks are unsupported')
  const primary = main[0]
  if (!primary) throw unsupportedOperation('HEIF sequence has no enabled picture track')
  const levels = [primary, ...tracks.filter((track) => track.thumbnailOf === primary.id)]
  const track = levels[level]
  if (!track || !Number.isSafeInteger(level))
    throw invalidInput(`HEIF sequence resolutionLevel ${level} is out of range`)
  const scale = await timescale(reader, required(track.media, 'mdhd'))
  const minf = await children(reader, required(track.media, 'minf'))
  await checkDataReference(reader, minf)
  const table = required(minf, 'stbl')
  const boxes = await children(reader, table)
  const stsd = required(boxes, 'stsd')
  if (stsd.end - stsd.contentStart < 8) throw invalidInput('Truncated HEIF sample descriptions')
  const entries = await reader.boxes(stsd.contentStart + 8, stsd.end)
  const data = await readExactly(reader.source, stsd.contentStart, 8)
  if (uint32BigEndian(data, 0) !== 0 || uint32BigEndian(data, 4) !== entries.length)
    throw invalidInput('Invalid HEIF sample descriptions')
  const entry = entries[0]
  if (entries.length !== 1 || entry?.type !== 'hvc1')
    throw unsupportedOperation('HEIF sequences require one hvc1 sample description')
  if (entry.end - entry.contentStart < 78) throw invalidInput('Truncated HEIF visual sample entry')
  const visual = await readExactly(reader.source, entry.contentStart, 78)
  if (uint16BigEndian(visual, 6) !== 1)
    throw unsupportedOperation('HEIF sequence requires a local data reference')
  const width = uint16BigEndian(visual, 24)
  const height = uint16BigEndian(visual, 26)
  const properties = await reader.boxes(entry.contentStart + 78, entry.end)
  const samples = await parseIsobmffSampleTable(reader, table, maximumFrames)
  if (samples.sampleDescriptionIndices.some((index) => index !== 1))
    throw invalidInput('HEIF sample references a missing description')
  const media = top.filter((box) => box.type === 'mdat')
  for (const [i, start] of samples.offsets.entries()) {
    const end = start + (samples.sizes[i] ?? 0)
    let low = 0,
      high = media.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if ((media[mid]?.end ?? 0) <= start) low = mid + 1
      else high = mid
    }
    const box = media[low]
    if (!box || start < box.contentStart || end > box.end)
      throw invalidInput('HEIF sequence sample lies outside mdat')
  }
  // Resolve seeks in constant time, including long bursts with only one IDR.
  const precedingSync = new Int32Array(samples.sizes.length)
  let sync = -1
  for (const [index, isSync] of samples.syncSamples.entries()) {
    precedingSync[index] = sync
    if (isSync) sync = index
  }
  const presentation = await presentationOrder(reader, boxes, samples)
  const playback = await playbackPlan(reader, movie, track, presentation, scale)
  return {
    id: track.id,
    width,
    height,
    properties,
    samples,
    precedingSync,
    presentation,
    timescale: scale,
    levels: levels.length,
    playback,
  }
}
