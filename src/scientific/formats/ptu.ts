import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { bindImageSourceSignal, readExactly, SourceReader } from '../../source.ts'
import type { ScientificOpenContext } from '../reader.ts'

const text = new TextDecoder()
const headerLimit = 1048576
const recordLimit = 268435456
export const recordsPerRead = 262144

export const isPtu = (bytes: Uint8Array) =>
  bytes.length >= 8 && text.decode(bytes.subarray(0, 8)) === 'PQTTTR\0\0'

const intTags = new Set([
  'TTResultFormat_TTTRRecType',
  'TTResultFormat_BitsPerRecord',
  'TTResult_NumberOfRecords',
  'Measurement_Mode',
  'Measurement_SubMode',
  'ImgHdr_Dimensions',
  'ImgHdr_Ident',
  'ImgHdr_PixX',
  'ImgHdr_PixY',
  'ImgHdr_LineStart',
  'ImgHdr_LineStop',
  'ImgHdr_Frame',
  'ImgHdr_BiDirect',
  'ImgHdr_SinCorrection',
])
const floatTags = new Set(['ImgHdr_PixResol', 'MeasDesc_Resolution', 'MeasDesc_GlobalResolution'])
const payloadTypes = new Set([0x2001ffff, 0x4001ffff, 0x4002ffff, 0xffffffff])
const scalarTypes = new Set([
  0xffff0008, 0x00000008, 0x10000008, 0x11000008, 0x12000008, 0x20000008, 0x21000008,
])

const readHeader = async (context: Readonly<ScientificOpenContext>) => {
  const { source } = context.primary
  const reader = new SourceReader(bindImageSourceSignal(source, context.signal), 0, 8192)
  const magic = await reader.read(16)
  if (!isPtu(magic)) throw invalidInput('Expected a PicoQuant PTU file')
  if (text.decode(magic.subarray(8)) !== '00.0.1\0\0')
    throw unsupportedOperation('PTU requires header version 00.0.1')
  const values = new Map<string, number>()
  for (let i = 0; ; i++) {
    throwIfAborted(context.signal)
    if (i >= 4096 || reader.position + 48 > headerLimit)
      throw limitExceeded('PTU exceeds 4096 tags or 1 MiB of header data')
    const tag = await reader.read(48)
    const key = tag.subarray(0, 32)
    const zero = key.indexOf(0)
    const name = text.decode(zero < 0 ? key : key.subarray(0, zero))
    const data = new DataView(tag.buffer, tag.byteOffset, tag.byteLength)
    const index = data.getInt32(32, true)
    const type = data.getUint32(36, true)
    if (name === 'Header_End') {
      if (type !== 0xffff0008 || index !== -1 || data.getBigUint64(40, true) !== 0n)
        throw invalidInput('Invalid PTU header terminator')
      break
    }
    const pixelTime = name === 'ImgHdr_TimePerPixel'
    if (intTags.has(name) || floatTags.has(name) || pixelTime) {
      if (index !== -1 || values.has(name)) throw invalidInput(`Ambiguous PTU tag ${name}`)
      const float = type === 0x20000008
      const integer = type === 0x10000008 || (type === 8 && name === 'ImgHdr_BiDirect')
      if (floatTags.has(name) ? !float : !(integer || (pixelTime && float)))
        throw invalidInput(`Invalid PTU tag type for ${name}`)
      const value = float ? data.getFloat64(40, true) : Number(data.getBigInt64(40, true))
      if (!Number.isFinite(value) || (!float && !Number.isSafeInteger(value)))
        throw invalidInput(`Invalid PTU tag value for ${name}`)
      values.set(name, value)
    } else if (payloadTypes.has(type)) {
      const length = Number(data.getBigUint64(40, true))
      if (length > headerLimit - reader.position)
        throw limitExceeded('PTU tag payload exceeds the header limit')
      reader.skip(length)
    } else if (!scalarTypes.has(type)) throw unsupportedOperation('Unknown PTU tag type')
  }
  const field = (name: string) => {
    const value = values.get(name)
    if (value === undefined) throw invalidInput(`Missing PTU tag ${name}`)
    return value
  }
  if (
    field('TTResultFormat_TTTRRecType') !== 0x00010303 ||
    field('TTResultFormat_BitsPerRecord') !== 32 ||
    field('Measurement_Mode') !== 3 ||
    field('Measurement_SubMode') !== 3 ||
    field('ImgHdr_Dimensions') !== 3 ||
    field('ImgHdr_Ident') !== 3
  )
    throw unsupportedOperation('PTU requires PicoHarp 300 T3 LSM imaging records')
  if (field('ImgHdr_BiDirect') !== 0 || field('ImgHdr_SinCorrection') !== 0)
    throw unsupportedOperation('PTU requires linear, forward-only scanning')
  const marker = (name: string) => {
    const bit = field(name)
    if (bit < 1 || bit > 4) throw invalidInput('Invalid PTU marker bit')
    return 1 << (bit - 1)
  }
  const start = marker('ImgHdr_LineStart')
  const stop = marker('ImgHdr_LineStop')
  const frame = marker('ImgHdr_Frame')
  if (start === stop || start === frame || stop === frame)
    throw invalidInput('PTU marker bits must be distinct')
  const count = field('TTResult_NumberOfRecords')
  const width = field('ImgHdr_PixX')
  const height = field('ImgHdr_PixY')
  const pixelSize = field('ImgHdr_PixResol')
  const stepNs = field('MeasDesc_Resolution') * 1e9
  const syncSeconds = field('MeasDesc_GlobalResolution')
  const pixelMs = values.get('ImgHdr_TimePerPixel')
  if (width > 65536 || height > 65536 || width * height > 67108864 || count > recordLimit)
    throw limitExceeded('PTU exceeds 65536 per axis, 64 Mi pixels or 268435456 records')
  if (
    width < 1 ||
    height < 1 ||
    pixelSize <= 0 ||
    !Number.isFinite(stepNs) ||
    stepNs <= 0 ||
    syncSeconds <= 0
  )
    throw invalidInput('Invalid PTU dimensions or calibration')
  if (count < 1 || count * 4 !== source.size - reader.position)
    throw invalidInput('PTU record count disagrees with file size')
  return {
    offset: reader.position,
    count,
    width,
    height,
    pixelSize,
    stepNs,
    syncSeconds,
    pixelMs,
    start,
    stop,
    frame,
  }
}

// PicoQuant's PicoHarp 300 T3 layout (0x00010303) uses 4 detector bits,
// 12 delay bits, and the low 16 bits of the excitation pulse counter.
// Only special records with zero delay advance the counter by 65,536.
export const readPtuIndex = async (context: Readonly<ScientificOpenContext>) => {
  const header = await readHeader(context)
  const { width, height, count, offset, start, stop, frame } = header
  const first = new Uint32Array(height)
  const end = new Uint32Array(height)
  const clock = new Uint16Array(height)
  let epoch = 0
  let previous = -1
  let lineStart = -1
  let row = 0
  let complete = false
  let ticksPerPixel = 0
  let photons = 0
  let detector = 0
  let bins = 0
  for (let base = 0; base < count; base += recordsPerRead) {
    throwIfAborted(context.signal)
    const n = Math.min(count - base, recordsPerRead)
    const bytes = await readExactly(context.primary.source, offset + base * 4, n * 4, context)
    throwIfAborted(context.signal)
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 0; i < n; i++) {
      const word = data.getUint32(i * 4, true)
      const channel = word >>> 28
      const delay = (word >>> 16) & 0xfff
      const sync = word & 0xffff
      if (channel === 15 && delay === 0) {
        epoch += 65536
        continue
      }
      const tick = epoch + sync
      if (tick < previous) throw invalidInput('PTU sync clock moved backwards without an overflow')
      if (channel !== 15) {
        if (lineStart < 0) throw unsupportedOperation('PTU photons outside scan lines')
        if (channel < 1 || channel > 4 || (detector && detector !== channel))
          throw unsupportedOperation('PTU requires one PicoHarp detector')
        detector = channel
        photons++
        if (delay >= bins) bins = delay + 1
      } else if (delay === start) {
        if (lineStart >= 0 || row >= height) throw invalidInput('Unexpected PTU line start')
        lineStart = tick
        first[row] = base + i + 1
        clock[row] = sync
      } else if (delay === stop) {
        if (lineStart < 0 || tick <= previous) throw invalidInput('Unexpected PTU line stop')
        const ticks = (tick - lineStart) / width
        if (!Number.isSafeInteger(ticks) || ticks <= 0 || (row && ticksPerPixel !== ticks))
          throw unsupportedOperation('PTU requires constant whole sync ticks per pixel')
        ticksPerPixel = ticks
        end[row++] = base + i
        lineStart = -1
      } else if (delay === frame) {
        if (base + i !== count - 1)
          throw unsupportedOperation('PTU requires one frame ending with a frame marker')
        complete = true
      } else throw unsupportedOperation('Unknown or combined PTU marker')
      previous = tick
    }
  }
  if (!complete || row !== height || lineStart >= 0 || !photons)
    throw invalidInput('Incomplete or empty PTU frame')
  const { pixelMs, syncSeconds } = header
  if (pixelMs !== undefined && Math.round((pixelMs * 0.001) / syncSeconds) !== ticksPerPixel)
    throw invalidInput('PTU pixel time disagrees with line markers')
  return {
    ...header,
    first,
    end,
    clock,
    ticksPerPixel,
    bins,
    photons,
    detector,
    overflows: epoch / 65536,
  }
}
export type PtuIndex = Awaited<ReturnType<typeof readPtuIndex>>
