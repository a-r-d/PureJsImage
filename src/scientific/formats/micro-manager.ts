import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { checkExtent, viewOf } from '../readers/microscopy-shared.ts'
import { probeMicroManagerIndex } from './micro-manager-index.ts'

const maximumJson = 1_048_576
const maximumPlanes = 65_536
const invalid = (why: string) => invalidInput(`Micro-Manager ${why}`)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseMetadata = (bytes: Uint8Array) => {
  let value: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    value = JSON.parse(text.endsWith('\0') ? text.slice(0, -1) : text)
  } catch {
    throw invalid('metadata contains invalid JSON')
  }
  if (!isRecord(value)) throw invalid('metadata must be a JSON object')
  return value
}

const dimension = (value: unknown, key: string) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw invalid(`invalid ${key}`)
  return value
}

interface IndexedPlane {
  readonly channel: number
  readonly z: number
  readonly time: number
  readonly position: number
  readonly offset: number
}

export const readMicroManagerStack = async (context: Readonly<ScientificOpenContext>) => {
  const source = context.primary.source
  const header = await probeMicroManagerIndex(source, context)
  if (!header) throw invalid('acquisition index is absent or malformed')
  const { little, index, count, length, first } = header
  if (count > maximumPlanes || length > maximumJson)
    throw limitExceeded('Micro-Manager index or summary exceeds limits')
  const summary = parseMetadata(await readExactly(source, 40, length, context))
  const width = dimension(summary.Width, 'width')
  const height = dimension(summary.Height, 'height')
  const channels = dimension(summary.Channels, 'channel count')
  const depth = dimension(summary.Slices, 'slice count')
  const times = dimension(summary.Frames, 'frame count')
  const positions = dimension(summary.Positions, 'position count')
  const planned = channels * depth * times
  if (
    !Number.isSafeInteger(planned) ||
    channels > 1024 ||
    positions > 1024 ||
    channels * positions > maximumPlanes
  )
    throw limitExceeded('Micro-Manager dimensions exceed limits')
  const type = summary.PixelType
  if (type !== 'GRAY8' && type !== 'GRAY16')
    throw unsupportedOperation('Micro-Manager supports GRAY8 and GRAY16')
  const bytes = type === 'GRAY8' ? 1 : 2
  const planeBytes = width * height * bytes
  if (!Number.isSafeInteger(planeBytes) || planeBytes * count > source.size)
    throw invalid('image dimensions exceed the source')
  const planeIndex = (channel: number, z: number, time: number) =>
    channel + channels * (z + depth * time)
  const map = viewOf(await readExactly(source, index + 8, count * 20, context))
  const directoryOffsets = new Set<number>()
  const groups = new Map<number, Map<number, IndexedPlane>>()
  let initial: IndexedPlane | undefined
  for (let row = 0; row < count * 20; row += 20) {
    const channel = map.getUint32(row, little)
    const z = map.getUint32(row + 4, little)
    const time = map.getUint32(row + 8, little)
    const position = map.getUint32(row + 12, little)
    const offset = map.getUint32(row + 16, little)
    if (channel >= channels || z >= depth || time >= times || position >= positions)
      throw invalid('index coordinates exceed summary dimensions')
    if (
      offset < 40 + length ||
      offset > source.size - 6 ||
      (offset >= index && offset < index + 8 + count * 20)
    )
      throw invalid('invalid indexed IFD offset')
    const planes = groups.get(position) ?? new Map<number, IndexedPlane>()
    const key = planeIndex(channel, z, time)
    if (planes.has(key) || directoryOffsets.has(offset)) throw invalid('duplicate index entry')
    const entry = { channel, z, time, position, offset }
    if (offset === first) initial = entry
    planes.set(key, entry)
    groups.set(position, planes)
    directoryOffsets.add(offset)
  }
  if (!initial) throw invalid('first IFD is missing from the index')
  const offsets = [...directoryOffsets].sort((a, b) => a - b)
  const boundaries = new Map(offsets.map((offset, i) => [offset, offsets[i + 1] ?? source.size]))
  const layout = { little, width, height, planeBytes, bytes, boundaries }
  const firstStrip = await readPlaneStrip(source, layout, initial, context)
  const pixelSize = summary.PixelSize_um ?? firstStrip.pixelSize
  const validatePixelSize = (strip: typeof firstStrip) => {
    if (
      typeof pixelSize === 'number' &&
      pixelSize > 0 &&
      typeof strip.pixelSize === 'number' &&
      strip.pixelSize > 0 &&
      strip.pixelSize !== pixelSize
    )
      throw invalid('inconsistent pixel sizes')
  }
  validatePixelSize(firstStrip)
  const locate = async (entry: IndexedPlane, options: Readonly<AbortOptions>) => {
    if (entry === initial) return firstStrip.start
    const strip = await readPlaneStrip(source, layout, entry, options)
    validatePixelSize(strip)
    return strip.start
  }
  return {
    summary,
    width,
    height,
    channels,
    depth,
    times,
    positions,
    planned,
    pixelSize,
    groups,
    planeIndex,
    locate,
    little,
    bytes,
    count,
  }
}

// Micro-Manager often writes separate OME and ImageJ tag 270 entries in
// directory zero. Read only the unambiguous scalar tags and the MM JSON
// for the selected plane. Never infer its coordinates from the IFD chain.
const readPlaneStrip = async (
  source: ImageSource,
  layout: {
    little: boolean
    width: number
    height: number
    planeBytes: number
    bytes: number
    boundaries: ReadonlyMap<number, number>
  },
  plane: IndexedPlane,
  options: Readonly<AbortOptions>,
) => {
  throwIfAborted(options.signal)
  const { little, width, height, planeBytes, bytes } = layout
  const { offset } = plane
  const n = viewOf(await readExactly(source, offset, 2, options)).getUint16(0, little)
  if (n > 512) throw limitExceeded('Micro-Manager IFD has too many entries')
  checkExtent(offset + 2, 12 * n + 4, source.size)
  const tags = viewOf(await readExactly(source, offset + 2, 12 * n, options))
  const scalars = new Map<number, number>()
  let metadata: { start: number; length: number } | undefined
  for (let i = 0; i < n * 12; i += 12) {
    const tag = tags.getUint16(i, little)
    const type = tags.getUint16(i + 2, little)
    const count = tags.getUint32(i + 4, little)
    const value = tags.getUint32(i + 8, little)
    if (tag === 51123) {
      if (metadata || type !== 2 || count < 5) throw invalid('invalid plane metadata tag')
      if (count > maximumJson) throw limitExceeded('Micro-Manager plane metadata exceeds 1 MiB')
      metadata = { start: value, length: count }
    } else if ([256, 257, 258, 259, 262, 273, 274, 277, 278, 279, 317, 339].includes(tag)) {
      if (scalars.has(tag) || count !== 1 || (type !== 3 && type !== 4))
        throw invalid(`expected one scalar for TIFF tag ${tag}`)
      scalars.set(tag, type === 3 ? tags.getUint16(i + 8, little) : value)
    }
  }
  if (scalars.get(256) !== width || scalars.get(257) !== height || scalars.get(258) !== bytes * 8)
    throw invalid('IFD dimensions or bit depth conflict with summary')
  if (
    (scalars.get(259) ?? 1) !== 1 ||
    scalars.get(262) !== 1 ||
    (scalars.get(274) ?? 1) !== 1 ||
    (scalars.get(277) ?? 1) !== 1 ||
    (scalars.get(278) ?? height) < height ||
    (scalars.get(317) ?? 1) !== 1 ||
    (scalars.get(339) ?? 1) !== 1
  )
    throw unsupportedOperation('Micro-Manager requires one uncompressed, top-left grayscale strip')
  const start = scalars.get(273)
  if (!start || scalars.get(279) !== planeBytes) throw invalid('invalid strip range')
  // Each MM page contains its own strip and JSON after the IFD. A bad
  // strip pointer must not silently read a neighbouring acquisition.
  if (start < offset + 6 + n * 12) throw invalid('strip overlaps the IFD or an earlier plane')
  checkExtent(start, planeBytes, layout.boundaries.get(offset) ?? source.size)
  if (!metadata) throw invalid('missing plane metadata')
  checkExtent(metadata.start, metadata.length, source.size)
  const info = parseMetadata(await readExactly(source, metadata.start, metadata.length, options))
  if (
    plane.channel !== info.ChannelIndex ||
    plane.position !== info.PositionIndex ||
    plane.z !== (info.SliceIndex ?? info.Slice) ||
    plane.time !== (info.FrameIndex ?? info.Frame)
  )
    throw invalid('plane metadata conflicts with acquisition index')
  return { start, pixelSize: info.PixelSize_um ?? info.PixelSizeUm }
}
