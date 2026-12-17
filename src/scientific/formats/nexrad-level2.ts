import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { decodeBzip2Into } from '../../compression/bzip2.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'

// NOAA Archive II format 6. A compressed record is one independently framed
// bzip2 stream. Its length word gives the encoded size only.
interface Member {
  readonly offset: number
  readonly length: number
}

export const memberCapacity = 2 * 1024 * 1024

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
export const nexradHeader = (bytes: Uint8Array) =>
  bytes.length >= 24 &&
  view(bytes).getUint32(0) === 0x41523256 &&
  view(bytes).getUint32(4) === 0x30303036 &&
  bytes[8] === 46

export const readNexradMember = async (
  source: ImageSource,
  member: Member,
  scratch: Uint8Array,
  options: AbortOptions,
) => {
  const encoded = await readExactly(source, member.offset, member.length, options)
  const bytes = decodeBzip2Into(encoded, scratch, options.signal)
  if (!bytes) throw invalidInput('Empty NEXRAD bzip2 record')
  return scratch.subarray(0, bytes)
}

// Message 31 data block pointers are relative to the radial, after the 12-byte
// communications prefix and the common 16-byte message header.
const radialHeader = (header: DataView, length: number, station: number) => {
  if (header.getUint32(0) !== station || header.getUint16(18) !== length)
    throw invalidInput('Inconsistent NEXRAD station or radial length')
  if (header.getUint8(16) !== 0 || header.getUint8(22) !== 1)
    throw unsupportedOperation('NEXRAD requires uncompressed elevation 1 radials')
  const day = header.getUint16(8)
  const time = header.getUint32(4)
  const azimuth = header.getFloat32(12)
  const elevation = header.getFloat32(24)
  const number = header.getUint16(10)
  const resolution = header.getUint8(20)
  if (
    !day ||
    time >= 86400000 ||
    !number ||
    number > 720 ||
    !(azimuth >= 0 && azimuth < 360 && elevation >= -10 && elevation <= 90) ||
    (resolution !== 1 && resolution !== 2)
  )
    throw invalidInput('Invalid NEXRAD ray angle, index or time')
  const count = header.getUint16(30)
  if (count < 4 || count > 10) throw unsupportedOperation('Unsupported NEXRAD radial block count')
  let previous = 32 + 4 * count - 1
  for (let i = 0; i < count; i++) {
    const pointer = header.getUint32(32 + 4 * i)
    if (pointer <= previous || pointer > length - 4)
      throw invalidInput('Invalid NEXRAD data block pointer')
    previous = pointer
  }
  const vol = header.getUint32(32)
  const ref = header.getUint32(44)
  const next = count === 4 ? length : header.getUint32(48)
  if (vol + 44 > header.getUint32(36) || ref + 28 > next)
    throw invalidInput('Truncated NEXRAD volume or reflectivity block')
  return {
    vol,
    ref,
    next,
    status: header.getUint8(21),
    number,
    azimuth,
    elevation,
    width: resolution / 2,
    time: (day - 1) * 86400000 + time,
  }
}

const volume = (block: DataView) => {
  if (block.getUint32(0) !== 0x52564f4c || block.getUint16(4) !== 44)
    throw invalidInput('Missing NEXRAD RVOL metadata')
  const lat = block.getFloat32(8)
  const lon = block.getFloat32(12)
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
    throw invalidInput('Invalid NEXRAD site location')
  return { lat, lon, height: block.getInt16(16), vcp: block.getUint16(40) }
}

const reflectivity = (block: DataView, length: number) => {
  if (block.getUint32(0) !== 0x44524546 || block.getUint8(19) !== 8)
    throw unsupportedOperation('Expected an 8-bit NEXRAD DREF block')
  const bins = block.getUint16(8)
  const firstGate = block.getInt16(10)
  const spacing = block.getUint16(12)
  const scale = block.getFloat32(20)
  const bias = block.getFloat32(24)
  if (
    !bins ||
    bins > 4096 ||
    28 + bins > length ||
    !spacing ||
    firstGate < 0 ||
    !Number.isFinite(scale) ||
    scale <= 0 ||
    !Number.isFinite(bias)
  )
    throw invalidInput('Invalid NEXRAD reflectivity extent or calibration')
  return { bins, firstGate, spacing, scale, bias }
}

interface Ray {
  readonly member: Member | undefined
  readonly offset: number
  readonly number: number
  readonly azimuth: number
  readonly elevation: number
  readonly time: number
}

export const readNexradSweep = async (source: ImageSource, options: AbortOptions) => {
  const header = await readExactly(source, 0, 28, options)
  if (!nexradHeader(header)) throw unsupportedOperation('Expected NEXRAD AR2V0006')
  const station = view(header).getUint32(20)
  const site = new TextDecoder().decode(header.subarray(20, 24))
  if (!/^[A-Z0-9]{4}$/u.test(site)) throw invalidInput('Invalid NEXRAD station identifier')
  const compressed = view(header).getInt32(24) !== 0
  const rays: Ray[] = []
  let location: ReturnType<typeof volume> | undefined
  let geometry: ReturnType<typeof reflectivity> | undefined
  let width = 0
  let metadataRecords = 0

  const scan = async (input: ImageSource, start: number, member?: Member) => {
    for (let position = start; position < input.size; ) {
      throwIfAborted(options.signal)
      const prefix = view(await readExactly(input, position, 28, options))
      const kind = prefix.getUint8(15)
      const size = prefix.getUint16(12) * 2
      if (kind !== 31) {
        // Archive status and metadata use fixed 2432-byte packets, including
        // unused packets. Legacy message 1 is a different radial layout.
        if (kind === 1 || kind > 18 || rays.length || size > 2420)
          throw unsupportedOperation('Expected NEXRAD message 31 reflectivity')
        if (++metadataRecords > 256) throw limitExceeded('Too many NEXRAD metadata records')
        if (position + 2432 > input.size) throw invalidInput('Truncated NEXRAD metadata packet')
        position += 2432
        continue
      }
      if (rays.length >= 720) throw limitExceeded('NEXRAD sweep exceeds 720 rays')
      const length = size - 16
      const base = position + 28
      if (
        length < 72 ||
        base + length > input.size ||
        prefix.getUint16(24) !== 1 ||
        prefix.getUint16(26) !== 1
      )
        throw invalidInput('Invalid or segmented NEXRAD radial')
      const radial = radialHeader(
        view(await readExactly(input, base, 72, options)),
        length,
        station,
      )
      const { vol, ref, next, status, number, azimuth, elevation, time } = radial
      if (
        (rays.length === 0 ? status !== 3 : status !== 1 && status !== 2 && status !== 4) ||
        number <= (rays.at(-1)?.number ?? 0)
      )
        throw invalidInput('Invalid NEXRAD sweep start, end or ray order')
      const loc = volume(view(await readExactly(input, base + vol, 44, options)))
      const grid = reflectivity(view(await readExactly(input, base + ref, 28, options)), next - ref)
      if (!geometry || !location) {
        location = loc
        geometry = grid
        width = radial.width
      } else if (
        location.lat !== loc.lat ||
        location.lon !== loc.lon ||
        geometry.bins !== grid.bins ||
        geometry.firstGate !== grid.firstGate ||
        geometry.spacing !== grid.spacing ||
        geometry.scale !== grid.scale ||
        geometry.bias !== grid.bias ||
        width !== radial.width
      ) {
        throw invalidInput('Inconsistent NEXRAD reflectivity sweep geometry')
      }
      rays.push({ member, offset: base + ref + 28, number, azimuth, elevation, time })
      if (status === 2 || status === 4) return true
      position = base + length
    }
    return false
  }

  let complete = false
  if (compressed) {
    const scratch = new Uint8Array(memberCapacity)
    let position = 24
    let members = 0
    let budget = 32 * 1024 * 1024
    while (position < source.size && !complete) {
      throwIfAborted(options.signal)
      const size = view(await readExactly(source, position, 4, options)).getInt32(0)
      const member = { offset: position + 4, length: Math.abs(size) }
      if (!size || member.length > source.size - member.offset)
        throw invalidInput('Invalid NEXRAD bzip2 length')
      if (++members > 32 || member.length > memberCapacity)
        throw limitExceeded('NEXRAD compressed sweep exceeds member limits')
      const decoded = await readNexradMember(source, member, scratch, options)
      budget -= decoded.length
      if (budget < 0) throw limitExceeded('NEXRAD expanded sweep exceeds 32 MiB')
      complete = await scan(new MemorySource(decoded), 0, member)
      position = member.offset + member.length
      if (size < 0) break
    }
  } else complete = await scan(source, 24)
  if (!complete || !geometry || !location)
    throw invalidInput('Missing end of first NEXRAD reflectivity sweep')
  return { site, location, geometry, width, rays, compressed }
}
