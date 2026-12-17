import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../../limits.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { readExactly } from '../../source.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { checkExtent, microscopyLimits, viewOf } from '../readers/microscopy-shared.ts'

const infoTag = 34412
const read = async (context: ScientificOpenContext, offset: number, length: number) => {
  const { source } = context.primary
  checkExtent(offset, length, source.size)
  return viewOf(await readExactly(source, offset, length, context))
}

interface Field {
  readonly type: number
  readonly count: number
  readonly value: number
}

// Two-channel LSM files can have three TIFF entries per sample vector,
// including a zero bit depth. Keep this convention local to the LSM reader.
const directory = async (context: ScientificOpenContext, offset: number) => {
  const { size } = context.primary.source
  if (offset < 8 || offset > size - 2) return
  const count = (await read(context, offset, 2)).getUint16(0, true)
  if (!count || count > 256 || offset + 6 + 12 * count > size) return
  const data = await read(context, offset + 2, count * 12 + 4)
  const fields = new Map<number, Field>()
  for (let i = 0; i < count * 12; i += 12) {
    const tag = data.getUint16(i, true)
    if (fields.has(tag)) return
    fields.set(tag, {
      type: data.getUint16(i + 2, true),
      count: data.getUint32(i + 4, true),
      value: data.getUint32(i + 8, true),
    })
  }
  return { offset, fields, next: data.getUint32(count * 12, true) }
}

export const firstLsmDirectory = async (context: ScientificOpenContext) => {
  throwIfAborted(context.signal)
  const { size } = context.primary.source
  if (size < 8) return
  const header = await read(context, 0, 8)
  if (header.getUint32(0, true) !== 0x002a4949) return
  const first = await directory(context, header.getUint32(4, true))
  const info = first?.fields.get(infoTag)
  if (
    !first ||
    !info ||
    (info.type !== 1 && info.type !== 7) ||
    info.count < 4 ||
    info.value < 8 ||
    info.value > size - 4
  )
    return
  const magic = (await read(context, info.value, 4)).getUint32(0, true)
  if ((magic & 0xffffff) !== 0x494c) return
  return { first, info, version: magic >>> 24 }
}

const scalar = (fields: Map<number, Field>, tag: number, fallback?: number) => {
  const field = fields.get(tag)
  if (!field && fallback !== undefined) return fallback
  if (field?.count !== 1 || (field.type !== 3 && field.type !== 4))
    throw invalidInput(`Missing or invalid LSM tag ${tag}`)
  return field.type === 3 ? field.value & 0xffff : field.value
}

const vector = async (
  context: ScientificOpenContext,
  fields: Map<number, Field>,
  tag: number,
  channels: number,
) => {
  const field = fields.get(tag)
  if (!field || (field.type !== 3 && field.type !== 4))
    throw invalidInput(`Missing or invalid LSM vector ${tag}`)
  const { count, type, value } = field
  if (count !== channels && !(channels === 2 && count === 3))
    throw unsupportedOperation('Expected one LSM strip and sample type per channel')
  if (count === 1) return [scalar(fields, tag)]
  if (count === 2 && type === 3) return [value & 0xffff, value >>> 16]
  const data = await read(context, value, count * (type === 3 ? 2 : 4))
  const values = Array.from({ length: count }, (_, i) =>
    type === 3 ? data.getUint16(i * 2, true) : data.getUint32(i * 4, true),
  )
  if (count > channels) {
    const padding = values.pop()
    if (padding !== 0 && !(tag === 273 && padding === values[1]))
      throw invalidInput('Unexpected third entry in a two-channel LSM vector')
  }
  return values
}

const sampleTypeFor = async (
  context: ScientificOpenContext,
  header: DataView,
  channels: number,
): Promise<'uint8' | 'uint16' | 'float32'> => {
  let code = header.getUint32(28, true)
  if (code === 0) {
    const offset = header.getUint32(120, true)
    if (!offset) throw invalidInput('Missing LSM channel types')
    const types = await read(context, offset, channels * 4)
    code = types.getUint32(0, true)
    for (let i = 1; i < channels; i++) {
      if (code !== types.getUint32(i * 4, true))
        throw unsupportedOperation('Mixed LSM channel types are unsupported')
    }
  }
  if (code === 1) return 'uint8'
  if (code === 2) return 'uint16'
  if (code === 5) return 'float32'
  throw unsupportedOperation(`Unsupported LSM channel type ${code}`)
}

const channelInfo = async (context: ScientificOpenContext, offset: number, channels: number) => {
  if (!offset) return undefined
  const length = (await read(context, offset, 4)).getUint32(0, true)
  if (length < 24) throw invalidInput('Truncated LSM color header')
  if (length > 1048576) throw limitExceeded('LSM color table exceeds 1 MiB')
  const data = await read(context, offset, length)
  const colors = data.getUint32(4, true)
  const names = data.getUint32(8, true)
  const rgb = data.getUint32(12, true)
  let label = data.getUint32(16, true)
  if (
    (colors && (colors !== channels || rgb < 24 || rgb + colors * 4 > length)) ||
    (names && (names !== channels || label < 24))
  )
    throw invalidInput('LSM color or name table disagrees with channel count')
  const decoder = new TextDecoder('windows-1252')
  return Array.from({ length: channels }, (_, index) => {
    let name: string | undefined
    if (names) {
      checkExtent(label, 4, length)
      const size = data.getUint32(label, true)
      label += 4
      checkExtent(label, size, length)
      if (!size || data.getUint8(label + size - 1) !== 0)
        throw invalidInput('Invalid LSM channel name')
      name = decoder.decode(new Uint8Array(data.buffer, data.byteOffset + label, size - 1)).trim()
      label += size
    }
    return {
      id: String(index),
      ...(name ? { name } : {}),
      ...(colors ? { color: data.getUint32(rgb + index * 4) >>> 8 } : {}),
    }
  })
}

const timeStamps = async (context: ScientificOpenContext, offset: number, times: number) => {
  if (!offset) return undefined
  const block = await read(context, offset, 8)
  const length = block.getUint32(0, true)
  const count = block.getUint32(4, true)
  if (length !== 8 + 8 * count) throw invalidInput('Invalid LSM timestamp table length')
  if (!count) return undefined
  if (count !== times) throw unsupportedOperation('LSM requires one timestamp per time point')
  const data = await read(context, offset + 8, count * 8)
  const stamps: number[] = []
  for (let i = 0; i < count; i++) {
    const stamp = data.getFloat64(i * 8, true)
    if (!Number.isFinite(stamp) || stamp < (stamps[i - 1] ?? -Infinity))
      throw invalidInput('Invalid LSM timestamp sequence')
    stamps.push(stamp)
  }
  return stamps
}

interface Strip {
  readonly offset: number
  readonly length: number
  readonly lzw: boolean
  readonly predictor: boolean
}

export const readLsmStack = async (context: ScientificOpenContext) => {
  const start = await firstLsmDirectory(context)
  if (!start) throw invalidInput('Missing Zeiss CZ_LSMINFO tag or signature')
  const { first, info, version } = start
  const { size } = context.primary.source
  if (version !== 3 && version !== 4) throw unsupportedOperation('Unsupported LSM version')
  if (size > 0xffffffff) throw unsupportedOperation('LSM offsets beyond 4 GiB are unsupported')
  checkExtent(info.value, info.count, size)
  if (info.count < 152) throw invalidInput('Truncated CZ_LSMINFO tag')
  // The source may reuse its byte buffer on every read.
  const header = viewOf(
    Uint8Array.from(
      await readExactly(context.primary.source, info.value, Math.min(info.count, 272), context),
    ),
  )
  const structureSize = header.getUint32(4, true)
  if (structureSize < 152 || structureSize > info.count)
    throw invalidInput('Invalid CZ_LSMINFO size')
  const width = header.getInt32(8, true)
  const height = header.getInt32(12, true)
  const depth = header.getInt32(16, true)
  const channels = header.getInt32(20, true)
  const times = header.getInt32(24, true)
  if (depth < 1 || channels < 1 || times < 1) throw invalidInput('Invalid LSM stack dimensions')
  const pages = depth * times
  if (channels > 512 || pages > 16384 || pages * channels > 1048576)
    throw limitExceeded('Too many LSM images or channels')
  const scan = header.getUint16(88, true)
  if (![0, 3, 6].includes(scan) || (scan === 3 && depth !== 1) || (scan === 0 && times !== 1))
    throw unsupportedOperation('LSM requires an XY, XYZ, XYT or XYZT scan')
  if (
    header.getUint32(148, true) ||
    (structureSize >= 272 && (header.getUint32(264, true) > 1 || header.getUint32(268, true) > 1))
  )
    throw unsupportedOperation('LSM requires a single recording and position')
  const sampleType = await sampleTypeFor(context, header, channels)
  const bytes = rasterSampleBytes(sampleType)
  validateImageDimensions(width, height, 1, defaultImageLimits, bytes)
  const planeBytes = width * height * bytes
  const entries = await channelInfo(context, header.getUint32(108, true), channels)
  const stamps = await timeStamps(context, header.getUint32(132, true), times)
  const interval = header.getFloat64(112, true)

  const strips: Strip[] = []
  const seen = new Set<number>()
  let thumbnails = 0
  let current = first
  while (true) {
    throwIfAborted(context.signal)
    const { fields, next, offset } = current
    if (seen.has(offset)) throw invalidInput('Cyclic LSM directory chain')
    if (seen.size >= pages * 2) throw invalidInput('Excess LSM directories')
    seen.add(offset)
    const kind = scalar(fields, 254, 0)
    if (kind === 1) {
      thumbnails++
    } else {
      if (
        kind !== 0 ||
        fields.has(322) ||
        fields.has(330) ||
        (channels > 1 && scalar(fields, 284, 1) !== 2) ||
        scalar(fields, 278, height) < height ||
        scalar(fields, 266, 1) !== 1 ||
        scalar(fields, 274, 1) !== 1
      )
        throw unsupportedOperation('LSM requires top-left planar images with one strip per channel')
      if (
        scalar(fields, 256) !== width ||
        scalar(fields, 257) !== height ||
        scalar(fields, 277, 1) !== channels
      )
        throw invalidInput('LSM page dimensions disagree with CZ_LSMINFO')
      const compression = scalar(fields, 259, 1)
      const predictor = scalar(fields, 317, 1)
      if (
        (compression !== 1 && compression !== 5) ||
        (predictor !== 1 && !(compression === 5 && predictor === 2 && sampleType !== 'float32'))
      )
        throw unsupportedOperation('Unsupported LSM compression or predictor')
      const bits = await vector(context, fields, 258, channels)
      if (bits.some((b) => b !== bytes * 8)) throw invalidInput('Inconsistent LSM bit depths')
      if (fields.has(339)) {
        const formats = await vector(context, fields, 339, channels)
        if (formats.some((f) => f !== (sampleType === 'float32' ? 3 : 1)))
          throw invalidInput('Inconsistent LSM sample formats')
      }
      const offsets = await vector(context, fields, 273, channels)
      const lengths = await vector(context, fields, 279, channels)
      for (let i = 0; i < channels; i++) {
        const start = offsets[i] ?? 0
        const length = lengths[i] ?? 0
        if (start < 8 || !length || (compression === 1 && length !== planeBytes))
          throw invalidInput('Invalid LSM strip offset or length')
        if (compression === 5 && Math.max(length, planeBytes) > microscopyLimits.maxRegionBytes)
          throw limitExceeded('LSM LZW strip exceeds 64 MiB')
        checkExtent(start, length, size)
        strips.push({ offset: start, length, lzw: compression === 5, predictor: predictor === 2 })
      }
    }
    if (!next) break
    const following = await directory(context, next)
    if (!following) throw invalidInput('Invalid LSM directory')
    current = following
  }
  if (strips.length !== pages * channels)
    throw invalidInput('LSM plane count disagrees with CZ_LSMINFO')
  let end = 0
  for (const strip of [...strips].sort((a, b) => a.offset - b.offset)) {
    if (strip.offset < end) throw invalidInput('Overlapping LSM image strips')
    end = strip.offset + strip.length
  }
  return {
    header,
    version,
    scan,
    width,
    height,
    depth,
    channels,
    times,
    entries,
    stamps,
    interval,
    sampleType,
    planeBytes,
    bytes,
    strips,
    thumbnails,
  }
}
