import { throwIfAborted } from '../../abort.ts'
import { standaloneMarkers } from '../../codecs/jpeg-input.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { defaultImageLimits, validateImageDimensions, validateInputSize } from '../../limits.ts'
import { type ImageSource, readExactly, readLength } from '../../source.ts'
import type { ScientificOpenContext } from '../reader.ts'

interface Part {
  readonly start: number
  readonly length: number
}

// A FLIR JPEG splits one FFF byte stream across up to 256 APP1 markers.
// The thermal records can cross a split anywhere, including within a sample.
// Keep the JPEG preview separate so its decoder never reads those records.
const join = (source: ImageSource, parts: readonly Part[]): ImageSource => ({
  size: parts.reduce((sum, part) => sum + part.length, 0),
  async read(offset, length, options = {}) {
    throwIfAborted(options.signal)
    const size = readLength(this.size, offset, length)
    if (size === 0) return new Uint8Array()
    let output: Uint8Array | undefined
    let written = 0
    for (const part of parts) {
      if (offset >= part.length) {
        offset -= part.length
        continue
      }
      const take = Math.min(size - written, part.length - offset)
      const bytes = await readExactly(source, part.start + offset, take, options)
      if (take === size) return bytes
      output ??= new Uint8Array(size)
      output.set(bytes, written)
      written += take
      if (written === size) return output
      offset = 0
    }
    throw invalidInput('Incomplete FLIR source range')
  },
})

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

async function* fragments(context: ScientificOpenContext, probe: boolean) {
  const { source } = context.primary
  if (source.size < 14 || view(await readExactly(source, 0, 2, context)).getUint16(0) !== 0xffd8)
    return
  let at = 2
  for (let i = 0; i < (probe ? 8 : 4096); i++) {
    if (at > source.size - 4) return
    const header = view(await readExactly(source, at, Math.min(source.size - at, 12), context))
    if (header.getUint8(0) !== 0xff) return
    const marker = header.getUint8(1)
    if (marker === 0xda || marker === 0xd9) return
    if (marker === 0xff || standaloneMarkers.has(marker)) {
      at += marker === 0xff ? 1 : 2
      continue
    }
    const length = header.getUint16(2)
    if (length < 2 || length > source.size - at - 2) return
    if (marker === 0xe1 && length >= 10 && header.getUint32(4) === 0x464c4952) {
      yield {
        at,
        length: length + 2,
        version: header.getUint16(8),
        index: header.getUint8(10),
        last: header.getUint8(11),
      }
    }
    at += length + 2
  }
  if (!probe) throw limitExceeded('FLIR JPEG exceeds 4096 header markers')
}

export const probeFlir = async (context: ScientificOpenContext) => {
  for await (const fragment of fragments(context, true)) {
    return { confidence: fragment.version === 1 && fragment.index === 0 ? 0.99 : 0 }
  }
  return { confidence: 0 }
}

const sources = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  validateInputSize(source.size, defaultImageLimits)
  const frame: Part[] = []
  const preview: Part[] = []
  let last = -1
  let start = 0
  for await (const part of fragments(context, false)) {
    if (part.version !== 1) throw unsupportedOperation('Unsupported FLIR APP1 version')
    if (!frame.length) last = part.last
    if (part.index !== frame.length || part.last !== last || part.index > last || part.length <= 12)
      throw invalidInput('Inconsistent FLIR APP1 sequence')
    if (part.at > start) preview.push({ start, length: part.at - start })
    frame.push({ start: part.at + 12, length: part.length - 12 })
    start = part.at + part.length
  }
  if (!frame.length) throw unsupportedOperation('Expected JPEG with FLIR APP1 records')
  if (frame.length !== last + 1) throw invalidInput('Missing FLIR APP1 fragment')
  preview.push({ start, length: source.size - start })
  return { preview: join(source, preview), frame: join(source, frame), fragmentCount: frame.length }
}

interface RecordEntry extends Part {
  readonly subtype: number
}

const directory = async (frame: ImageSource, context: ScientificOpenContext) => {
  const header = view(await readExactly(frame, 0, 64, context))
  if (header.getUint32(0) !== 0x46464600) throw unsupportedOperation('Expected FLIR FFF header')
  const little = header.getUint32(20, true) === 100
  if (header.getUint32(20, little) !== 100)
    throw unsupportedOperation('Unsupported FLIR FFF version')
  const start = header.getUint32(24, little)
  const count = header.getUint32(28, little)
  if (count > 1024) throw limitExceeded('FLIR FFF exceeds 1024 records')
  const end = start + count * 32
  if (start < 64 || !count || end > frame.size) throw invalidInput('Invalid FLIR FFF directory')
  const table = view(await readExactly(frame, start, count * 32, context))
  const records = new Map<number, RecordEntry>()
  for (let i = 0; i < count * 32; i += 32) {
    const tag = table.getUint16(i, little)
    if (tag !== 1 && tag !== 14 && tag !== 32) continue
    const subtype = table.getUint16(i + 2, little)
    const offset = table.getUint32(i + 12, little)
    const length = table.getUint32(i + 16, little)
    if (offset < end || !length || offset > frame.size - length)
      throw invalidInput('FLIR FFF record exceeds the APP1 data')
    if (records.has(tag)) throw unsupportedOperation(`Multiple FLIR FFF records of type ${tag}`)
    for (const entry of records.values()) {
      if (entry.start < offset + length && entry.start + entry.length > offset)
        throw invalidInput('Overlapping FLIR FFF records')
    }
    records.set(tag, { subtype, start: offset, length })
  }
  return records
}

const plane = async (
  frame: ImageSource,
  entry: RecordEntry,
  pixelBytes: number,
  context: ScientificOpenContext,
) => {
  if (entry.length <= 32) throw invalidInput('Truncated FLIR image record')
  const header = view(await readExactly(frame, entry.start, 32, context))
  // Each image record declares its own word order, independently of FFF.
  const little = header.getUint16(0, true) === pixelBytes
  if (header.getUint16(0, little) !== pixelBytes)
    throw unsupportedOperation('Unsupported FLIR pixel size')
  const width = header.getUint16(2, little)
  const height = header.getUint16(4, little)
  validateImageDimensions(width, height, 1, defaultImageLimits, pixelBytes)
  const source = join(frame, [{ start: entry.start + 32, length: entry.length - 32 }])
  return { width, height, source, little }
}

export const openFlirFrame = async (context: ScientificOpenContext) => {
  const { preview, frame, fragmentCount } = await sources(context)
  const entries = await directory(frame, context)
  const raw = entries.get(1)
  if (!raw || (raw.subtype !== 2 && raw.subtype !== 3))
    throw unsupportedOperation('FLIR requires one raw or PNG thermal record')
  const thermal = await plane(frame, raw, 2, context)
  const png = raw.subtype === 3
  if (!png && thermal.source.size !== thermal.width * thermal.height * 2)
    throw invalidInput('FLIR detector dimensions disagree with the raw byte count')
  const embedded = entries.get(14)
  const visible = embedded?.subtype === 5 ? await plane(frame, embedded, 3, context) : undefined
  const camera = entries.get(32)
  let cameraModel: string | null = null
  if (camera && camera.length >= 244) {
    const name = await readExactly(frame, camera.start + 212, 32, context)
    cameraModel = new TextDecoder().decode(name).split('\0', 1)[0]?.trim() || null
  }
  return { preview, thermal, png, visible, cameraModel, fragmentCount }
}
