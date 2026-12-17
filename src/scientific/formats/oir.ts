import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChildren, xmlLocalName } from '../../xml.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { checkExtent, uint64, viewOf } from '../readers/microscopy-shared.ts'

const invalid = (message: string) => invalidInput(`Olympus OIR ${message}`)
const magic = new TextEncoder().encode('OLYMPUSRAWFORMAT')
export const isOir = (bytes: Uint8Array) => magic.every((b, i) => bytes[i] === b)

const child = (parent: XmlElement, key: string) => {
  const items = xmlChildren(parent, key)
  if (items.length !== 1 || !items[0]) throw invalid(`expected one ${key}`)
  return items[0]
}
const text = (parent: XmlElement, key: string) => child(parent, key).text.trim()
const numeric = (parent: XmlElement, key: string) => {
  const raw = text(parent, key)
  if (!raw || !Number.isFinite(Number(raw))) throw invalid(`invalid ${key}`)
  return Number(raw)
}
const positive = (raw: string | undefined) => {
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) throw invalid('expected a positive integer')
  return value
}

const xml = (bytes: Uint8Array, root: string) => {
  const doc = parseXmlDocument(new TextDecoder().decode(bytes), { maxElements: 32768 })
  if (xmlLocalName(doc.name) !== root) throw invalid(`expected ${root} XML`)
  return doc
}

const parseChannel = (channel: XmlElement) => {
  const id = channel.attributes.id
  const name = text(channel, 'name')
  const order = positive(channel.attributes.order)
  if (!id || !/^[\da-f-]{36}$/iu.test(id) || !name) throw invalid('invalid channel identity')
  const def = child(channel, 'imageDefinition')
  const bits = positive(text(def, 'bitCounts'))
  const units = xmlChildren(channel, 'pixelUnit')
  if (
    units.length &&
    ['x', 'y', 'z'].some((k) => text(child(channel, 'pixelUnit'), k) !== 'MICRO_METER')
  )
    throw unsupportedOperation('OIR pixel units must be micrometers')
  if (
    bits > 16 ||
    numeric(def, 'depth') !== 2 ||
    text(def, 'colorType') !== 'GlayScale' ||
    text(def, 'imageType') !== 'INTENSITY'
  )
    throw unsupportedOperation('OIR requires 16-bit grayscale intensity storage')
  const spacing = child(channel, 'length')
  const x = numeric(spacing, 'x'),
    y = numeric(spacing, 'y'),
    z = numeric(spacing, 'z')
  if (x <= 0 || y <= 0 || z <= 0) throw invalid('invalid physical pixel sizes')
  return { id, name, order, bits, x, y, z }
}

// The final imageProperties packet records the *acquired* extent. A
// provisional packet near frame one can still describe the planned stack.
const properties = async (
  source: ImageSource,
  offset: number,
  end: number,
  context: Readonly<ScientificOpenContext>,
) => {
  if (end - offset < 88) throw invalid('truncated image properties')
  const head = viewOf(await readExactly(source, offset, 48, context))
  if (
    head.getUint32(4, true) !== 0 ||
    head.getUint32(0, true) !== end - offset - 8 ||
    head.getUint32(8, true) !== 1
  )
    throw invalid('missing final metadata record')
  const start = offset + 48 + head.getUint32(44, true)
  if (start > end - 40) throw invalid('truncated image properties')
  const section = viewOf(await readExactly(source, start, 40, context))
  const length = section.getUint32(36, true)
  if (section.getUint32(0, true) !== 2 || length > end - start - 40)
    throw invalid('invalid image properties')
  if (length > 1048576) throw limitExceeded('OIR image metadata exceeds 1 MiB')
  const root = xml(await readExactly(source, start + 40, length, context), 'imageProperties')
  const system = child(root, 'system')
  if (text(system, 'deviceName') !== 'LSM')
    throw unsupportedOperation('OIR requires a FluoView LSM')
  const info = child(root, 'imageInfo')
  const width = positive(text(info, 'width')),
    height = positive(text(info, 'height'))
  const phase = child(info, 'phase')
  const channels = xmlChildren(phase, 'group').flatMap((group) =>
    xmlChildren(group, 'channel').map(parseChannel),
  )
  channels.sort((a, b) => a.order - b.order)
  const first = channels[0]
  const ids = new Map(channels.map(({ id }, i) => [id, i]))
  if (
    !first ||
    channels.length > 32 ||
    ids.size !== channels.length ||
    new Set(channels.map((c) => c.order)).size !== channels.length
  )
    throw invalid('missing, duplicate or excessive channels')
  if (channels.some((c) => c.x !== first.x || c.y !== first.y || c.z !== first.z))
    throw unsupportedOperation('OIR requires shared channel spacing')
  let zCount: number | undefined, timeCount: number | undefined
  for (const axis of xmlChildren(info, 'axis')) {
    const name = text(axis, 'axis'),
      count = positive(text(axis, 'maxSize'))
    if (name === 'ZSTACK' && zCount === undefined) zCount = count
    else if (name === 'TIMELAPSE' && timeCount === undefined) timeCount = count
    else throw unsupportedOperation('OIR supports one Z stack and one time axis')
  }
  if (!zCount && !timeCount) throw unsupportedOperation('OIR requires a Z or time series')
  const depth = zCount ?? 1,
    times = timeCount ?? 1
  const planes = depth * times * channels.length
  const planeBytes = width * height * 2
  if (planes > 32768 || planeBytes * planes > source.size || planeBytes > 0xffffffff)
    throw invalid('declared planes exceed the file or plane limit')
  return {
    width,
    height,
    depth,
    times,
    planes,
    planeBytes,
    channels,
    first,
    ids,
    hasZ: !!zCount,
    hasTime: !!timeCount,
    system: text(system, 'systemName'),
    version: text(system, 'systemVersion'),
  }
}

type Layout = Awaited<ReturnType<typeof properties>>

const frameProperties = (bytes: Uint8Array, layout: Layout) => {
  if (bytes.length < 40 || viewOf(bytes).getUint32(36, true) !== bytes.length - 40)
    throw invalid('invalid frame XML length')
  const root = xml(bytes.subarray(40), 'frameProperties')
  const id = root.attributes.id ?? ''
  const match = /^(?:z(\d+))?(?:t(\d+))?_0_1$/u.exec(id)
  if (!match || !!match[1] !== layout.hasZ || !!match[2] !== layout.hasTime)
    throw unsupportedOperation('Unrecognized OIR frame axes')
  const z = positive(match[1] ?? '1') - 1
  const time = positive(match[2] ?? '1') - 1
  const def = child(root, 'imageDefinition')
  if (
    z >= layout.depth ||
    time >= layout.times ||
    numeric(def, 'width') !== layout.width ||
    numeric(def, 'height') !== layout.height ||
    numeric(def, 'depth') !== 2 ||
    text(def, 'colorType') !== 'GlayScale'
  )
    throw invalid('frame conflicts with image dimensions')
  const ids = new Set<string>()
  for (const entry of xmlChildren(root, 'channelImageDefinition')) {
    const key = entry.attributes.channelId ?? ''
    const i = layout.ids.get(key)
    if (i === undefined || ids.has(key) || layout.channels[i]?.bits !== numeric(entry, 'bitCounts'))
      throw invalid('inconsistent frame channels')
    ids.add(key)
  }
  if (ids.size !== layout.ids.size) throw invalid('missing frame channel')
  let zUm: number | undefined, ms: number | undefined
  for (const axis of xmlChildren(root, 'axisValue')) {
    const kind = text(axis, 'axisType'),
      position = numeric(axis, 'position')
    if (kind === 'ZSTACK' && zUm === undefined) zUm = position
    else if (kind === 'TIMELAPSE' && ms === undefined) ms = position
    else throw invalid('unexpected frame position')
  }
  if ((zUm !== undefined) !== layout.hasZ || (ms !== undefined) !== layout.hasTime)
    throw invalid('missing or conflicting frame positions')
  return { id, z, time, zUm, ms }
}

interface Fragment {
  readonly start: number
  readonly length: number
  readonly offset: number
  readonly index: number
}

// Translate a single selected plane span to its indexed pixel fragments.
// A row group can cross multiple physical records with intervening headers.
const planeSource = (
  source: ImageSource,
  planes: readonly Fragment[][],
  planeBytes: number,
): ImageSource => ({
  size: planes.length * planeBytes,
  async read(offset, length, options = {}) {
    const start = offset % planeBytes
    checkExtent(start, length, planeBytes)
    const chunks = planes[Math.floor(offset / planeBytes)]
    if (!chunks) throw invalid('missing plane')
    let lo = 0,
      hi = chunks.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1,
        chunk = chunks[mid]
      if (chunk && chunk.start + chunk.length <= start) lo = mid + 1
      else hi = mid
    }
    let output: Uint8Array | undefined
    for (let done = 0; done < length; lo++) {
      throwIfAborted(options.signal)
      const chunk = chunks[lo]
      if (!chunk) throw invalid('missing fragment')
      const skip = start + done - chunk.start
      const take = Math.min(length - done, chunk.length - skip)
      const bytes = await readExactly(source, chunk.offset + skip, take, options)
      if (take === length) return bytes
      output ??= new Uint8Array(length)
      output.set(bytes, done)
      done += take
    }
    return output ?? new Uint8Array()
  },
})

export const readOir = async (context: Readonly<ScientificOpenContext>) => {
  throwIfAborted(context.signal)
  const { source } = context.primary
  const bytes = await readExactly(source, 0, 96, context)
  const header = viewOf(bytes)
  if (
    !isOir(bytes) ||
    new TextDecoder().decode(bytes.subarray(72, 80)) !== 'FLUOVIEW' ||
    uint64(header, 32) !== source.size ||
    uint64(header, 56) !== 1
  )
    throw invalid('invalid or split-file header')
  const toc = uint64(header, 40),
    count = uint64(header, 48)
  if (count > 65536) throw limitExceeded('OIR exceeds 65,536 records')
  if (count < 3 || toc < 96 || toc + 4 + count * 8 !== source.size)
    throw invalid('invalid record table')
  const table = viewOf(await readExactly(source, toc, 4 + 8 * count, context))
  if (table.getUint32(0, true) !== 0xffffffff) throw invalid('missing record table marker')
  const offsets = Array.from({ length: count }, (_, i) => uint64(table, 4 + 8 * i))
  offsets.push(toc)
  if (offsets[0] !== 96 || offsets.some((n, i) => i > 0 && n < (offsets[i - 1] ?? 0) + 8))
    throw invalid('invalid record offsets')
  const layout = await properties(source, offsets[count - 1] ?? 0, toc, context)
  const { depth, times, planes, planeBytes } = layout
  const fragments = Array.from({ length: planes }, (): Fragment[] => [])
  const zUm: number[] = [],
    frameMs: number[] = []
  const seen = new Set<number>()
  let frame: ReturnType<typeof frameProperties> | undefined
  let xmlBytes = 0
  const decoder = new TextDecoder()
  for (let i = 0; i < count - 1; i++) {
    throwIfAborted(context.signal)
    const offset = offsets[i],
      next = offsets[i + 1]
    if (offset === undefined || next === undefined) throw invalid('missing record offset')
    const size = next - offset - 8
    // A short pixel descriptor is immediately followed by a type-4 data
    // record. Include its header without fetching any of its pixels.
    const record = await readExactly(source, offset, size <= 256 ? size + 16 : 8, context)
    const data = viewOf(record)
    if (data.getUint32(0, true) !== size) throw invalid('record length disagrees with table')
    const type = data.getUint32(4, true)
    if (type === 1) {
      if (frame) throw invalid('missing frame terminator')
      xmlBytes += size
      if (size > 262144 || xmlBytes > 32 * 1048576)
        throw limitExceeded('OIR frame metadata exceeds limits')
      frame = frameProperties(await readExactly(source, offset + 8, size, context), layout)
      const key = frame.time * depth + frame.z
      if (seen.has(key)) throw invalid('duplicate frame')
      seen.add(key)
      if (frame.ms !== undefined) frameMs[key] = frame.ms
      if (frame.zUm !== undefined) {
        if (zUm[frame.z] !== undefined && zUm[frame.z] !== frame.zUm)
          throw invalid('inconsistent Z positions')
        zUm[frame.z] = frame.zUm
      }
    } else if (type === 3) {
      if (size < 12 || size > 256 || data.getUint32(16, true) !== size - 12)
        throw invalid('invalid fragment descriptor')
      const start = data.getUint32(8, true),
        length = data.getUint32(12, true)
      if (
        !length ||
        data.getUint32(size + 8, true) !== length ||
        data.getUint32(size + 12, true) !== 4 ||
        offsets[i + 2] !== next + 8 + length
      )
        throw invalid('invalid pixel record')
      i++
      const uid = decoder.decode(record.subarray(20, size + 8))
      if (!seen.size && uid.startsWith('REF_LSM0_')) continue
      if (!frame || !uid.startsWith(`${frame.id}_`))
        throw invalid('fragment has the wrong frame ID')
      const parts = uid.slice(frame.id.length + 1).split('_')
      const channel = layout.ids.get(parts[0] ?? '')
      if (channel === undefined || parts.length !== 2 || !/^\d+$/u.test(parts[1] ?? ''))
        throw invalid('invalid fragment channel or index')
      const plane = fragments[frame.z + depth * (channel + layout.channels.length * frame.time)]
      if (!plane) throw invalid('invalid plane index')
      plane.push({ start, length, offset: next + 8, index: Number(parts[1]) })
    } else if (type === 5) {
      if (size || !frame) throw invalid('unexpected frame terminator')
      frame = undefined
    } else if (type !== 0 && type !== 2)
      throw unsupportedOperation(`Unsupported OIR record type ${type}`)
  }
  if (frame || seen.size !== depth * times) throw invalid('incomplete frame grid')
  for (const plane of fragments) {
    plane.sort((a, b) => a.start - b.start)
    let consumed = 0
    for (const [i, chunk] of plane.entries()) {
      if (chunk.start !== consumed || chunk.index !== i) throw invalid('noncontiguous fragments')
      consumed += chunk.length
    }
    if (consumed !== planeBytes) throw invalid('incomplete pixel plane')
  }
  return { layout, zUm, frameMs, pixels: planeSource(source, fragments, planeBytes) }
}
