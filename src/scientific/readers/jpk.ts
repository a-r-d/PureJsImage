import { throwIfAborted } from '../../abort.ts'
import { readTiffDocument } from '../../codecs/tiff-read.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { bindImageSourceSignal, readExactly } from '../../source.ts'
import type { TiffDirectory, TiffDocument } from '../../tiff/types.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const jpkReaderDescriptor = Object.freeze({
  id: 'purejsimage/jpk',
  version: '1.0.0',
  format: 'JPK image TIFF',
  extensions: Object.freeze(['jpk']),
  mediaTypes: Object.freeze(['image/x-jpk']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

const header = Uint8Array.of(77, 77, 0, 42, 0, 0, 0, 8)
const matchesHeader = (bytes: Uint8Array) => header.every((value, i) => bytes[i] === value)

// JPK 2.0 writes a thumbnail in the first big-endian IFD. Require the
// private grid and channel tags before taking precedence over ordinary TIFF.
const thumbnailSignature = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  if (source.size < 10) return false
  const prefix = await readExactly(source, 0, 10, context)
  if (!matchesHeader(prefix)) return false
  const count = viewOf(prefix).getUint16(8)
  if (!count || count > 512 || 10 + count * 12 + 4 > source.size) return false
  const entries = viewOf(await readExactly(source, 10, count * 12, context))
  const tags = new Set<number>()
  let offset = 0
  for (let i = 0; i < entries.byteLength; i += 12) {
    const tag = entries.getUint16(i)
    tags.add(tag)
    if (tag === 0x8050 && entries.getUint16(i + 2) === 2 && entries.getUint32(i + 4) === 10)
      offset = entries.getUint32(i + 8)
  }
  if (
    offset < 10 + count * 12 + 4 ||
    offset > source.size - 10 ||
    ![0x8001, 0x8042, 0x8043, 0x8046, 0x8047].every((t) => tags.has(t))
  )
    return false
  return new TextDecoder().decode(await readExactly(source, offset, 10, context)) === 'thumbnail\0'
}

const text = async (page: TiffDirectory, tag: number) => {
  const value = await page.getTag(tag, { maxBytes: 512 })
  if (value?.kind !== 'ascii' || !value.value.trim())
    throw invalidInput(`Missing JPK text tag ${tag}`)
  return value.value.trim()
}
const scalar = async (page: TiffDirectory, tag: number, fallback?: number) => {
  const value = await page.getTag(tag, { maxBytes: 8 })
  if (value === undefined && fallback !== undefined) return fallback
  if (value?.kind !== 'numbers' || value.values.length !== 1)
    throw invalidInput(`Missing JPK numeric tag ${tag}`)
  const n = value.values[0]
  if (n === undefined || !Number.isFinite(n)) throw invalidInput('Non-finite JPK value')
  return n
}

const calibration = async (page: TiffDirectory) => {
  const count = await scalar(page, 0x8080)
  if (!Number.isInteger(count) || count < 2 || count > 16)
    throw limitExceeded('JPK requires 2 to 16 calibration slots')
  const selected = await text(page, 0x8081)
  const slots = new Map<string, number>()
  // Each slot occupies a group of 48 tag numbers. Follow links by slot
  // name because the selected calibration need not be the final group.
  for (let i = 0; i < count; i++) {
    const tag = 0x8090 + i * 48
    const name = await text(page, tag)
    if (slots.has(name)) throw invalidInput('Duplicate JPK calibration slot')
    slots.set(name, tag)
  }
  const chain = []
  const visited = new Set<string>()
  let name = selected
  while (true) {
    const tag = slots.get(name)
    if (!tag || visited.has(name)) throw invalidInput('Missing or cyclic JPK calibration reference')
    visited.add(name)
    const type = await text(page, tag + 1)
    const method = await text(page, tag + 0x13)
    if ((await text(page, tag + 0x11)) !== 'SignedInteger')
      throw unsupportedOperation('Unsupported JPK sample representation')
    if (name === 'raw') {
      if (type !== 'AbsoluteCalibration' || method !== 'NullScaling')
        throw unsupportedOperation('Unsupported JPK raw calibration')
      break
    }
    if (type !== 'RelativeCalibration' || method !== 'LinearScaling')
      throw unsupportedOperation('JPK requires a linear calibration path')
    const parent = await text(page, tag + 2)
    const unit = await text(page, tag + 0x12)
    const scale = await scalar(page, tag + 0x14)
    const offset = await scalar(page, tag + 0x15)
    if (!scale || !Number.isFinite(Math.abs(scale) * 2147483648 + Math.abs(offset)))
      throw invalidInput('Invalid JPK linear calibration')
    chain.push({ name, parent, unit, scale, offset })
    name = parent
  }
  // Each LinearScaling pair converts stored counts directly to its slot.
  // Parent links describe provenance. Composing the pairs double-scales Z.
  const target = chain[0]
  if (!target) throw unsupportedOperation('JPK channel has no selected physical calibration')
  return { selected, chain: chain.reverse(), target }
}

// JPK 2 places each page's external tag values between its directory
// and its first strip. A pointer into the next page would silently apply
// another channel's calibration.
const checkMetadata = async (doc: TiffDocument, page: TiffDirectory, dataOffset: number) => {
  const count = viewOf(await doc.readBytes(page.offset, 2, { maxBytes: 2 })).getUint16(0)
  if (count > 512) throw limitExceeded('JPK exceeds 512 TIFF tags per page')
  const start = page.offset + 6 + count * 12
  if (dataOffset < start) throw invalidInput('JPK strips overlap their TIFF directory')
  const entries = viewOf(await doc.readBytes(page.offset + 2, count * 12, { maxBytes: 6144 }))
  for (let i = 0; i < entries.byteLength; i += 12) {
    const field = page.getTagInfo?.(entries.getUint16(i))
    if (!field) throw invalidInput('Invalid JPK tag')
    if (field.byteLength <= 4) continue
    const offset = entries.getUint32(i + 8)
    if (offset < start || offset > dataOffset - field.byteLength)
      throw invalidInput('JPK tag value outside page metadata')
  }
}

const strips = async (doc: TiffDocument, page: TiffDirectory, end: number, thumbnail: boolean) => {
  const bits = thumbnail ? 8 : 32
  if (
    page.samplesPerPixel !== 1 ||
    page.bitsPerSample[0] !== bits ||
    page.sampleFormats[0] !== (thumbnail ? 1 : 2) ||
    page.photometric !== (thumbnail ? 3 : 1) ||
    page.compression !== 1 ||
    page.planar ||
    page.tiled ||
    page.subIfds.length ||
    (await scalar(page, 274, 1)) !== 1 ||
    (await scalar(page, 266, 1)) !== 1 ||
    (await scalar(page, 317, 1)) !== 1
  )
    throw unsupportedOperation('Unsupported JPK TIFF storage')
  const rows = await scalar(page, 278)
  const offsets = await page.getTag(273, { maxBytes: 65536 })
  const lengths = await page.getTag(279, { maxBytes: 65536 })
  const count = Math.ceil(page.height / rows)
  if (
    !Number.isSafeInteger(rows) ||
    rows < 1 ||
    offsets?.kind !== 'numbers' ||
    lengths?.kind !== 'numbers' ||
    offsets.values.length !== count ||
    lengths.values.length !== count
  )
    throw invalidInput('Invalid JPK strip tables')
  const dataOffset = offsets.values[0]
  if (dataOffset === undefined || !Number.isSafeInteger(dataOffset) || dataOffset <= page.offset)
    throw invalidInput('Invalid JPK data offset')
  let position = dataOffset
  for (let i = 0; i < count; i++) {
    const size = Math.min(rows, page.height - i * rows) * page.width * (bits / 8)
    if (offsets.values[i] !== position || lengths.values[i] !== size)
      throw invalidInput('JPK requires packed consecutive strips')
    position += size
  }
  if (position !== end && !(thumbnail && position % 2 === 1 && position + 1 === end))
    throw invalidInput('JPK strip data does not match the page boundary')
  await checkMetadata(doc, page, dataOffset)
  return dataOffset
}

const axis = async (
  page: TiffDirectory,
  id: 'x' | 'y',
  resourceId: string,
): Promise<ScientificAxisDescriptor> => {
  const length = await scalar(page, id === 'x' ? 0x8046 : 0x8047)
  const extent = await scalar(page, id === 'x' ? 0x8042 : 0x8043)
  const step = extent / length
  if (!Number.isSafeInteger(length) || length <= 0 || step <= 0)
    throw invalidInput('Invalid JPK grid size')
  return {
    id,
    kind: 'space',
    length,
    unit: 'm',
    coordinates: { type: 'linear', origin: 0, step },
    calibration: {
      kind: 'derived',
      resourceId,
      locator: id === 'x' ? 'JPK GridULength' : 'JPK GridVLength',
      formula: 'index * gridLength / resolution',
      note: 'Scan-local distance in stored order.',
    },
  }
}

export const jpkReader: ScientificReader = Object.freeze({
  descriptor: jpkReaderDescriptor,
  matchesHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: (await thumbnailSignature(context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    if (!(await thumbnailSignature(context)))
      throw unsupportedOperation('Expected a JPK image TIFF')
    const { source, id: resourceId } = context.primary
    const doc = await readTiffDocument(bindImageSourceSignal(source, context.signal), {
      maxFrames: 65,
      maxSegmentCount: 16384,
    })
    const pages = doc.topLevelDirectories
    const first = pages[0],
      second = pages[1]
    if (
      !first ||
      !second ||
      pages.length !== doc.directories.length ||
      (await scalar(first, 0x8001)) !== 2 ||
      (await text(first, 0x8050)) !== 'thumbnail'
    )
      throw unsupportedOperation('JPK requires a 2.0 thumbnail and image pages')
    await strips(doc, first, second.offset, true)
    const x = await axis(first, 'x', resourceId)
    const y = await axis(first, 'y', resourceId)
    const direction = await text(first, 0x804b)
    if (direction !== 'topDown' && direction !== 'bottomUp')
      throw unsupportedOperation('Unknown JPK scan direction')
    const grid = {
      direction,
      rotation: await scalar(first, 0x8044),
      xOrigin: await scalar(first, 0x8040),
      yOrigin: await scalar(first, 0x8041),
    }
    const datasets = []
    const channels = new Set<string>()
    for (const [index, page] of pages.entries()) {
      if (index === 0) continue
      throwIfAborted(context.signal)
      if (page.width !== x.length || page.height !== y.length)
        throw invalidInput('JPK channel dimensions disagree with the grid')
      const dataOffset = await strips(doc, page, pages[index + 1]?.offset ?? source.size, false)
      const channel = await text(page, 0x8050)
      const label = await text(page, 0x8052)
      const retrace = await scalar(page, 0x8051)
      if (retrace !== 0 && retrace !== 1) throw invalidInput('Invalid JPK retrace flag')
      const key = `${channel}/${retrace}`
      if (channels.has(key)) throw invalidInput('Duplicate JPK acquisition channel')
      channels.add(key)
      const { selected, chain, target } = await calibration(page)
      const rawDataset = `raw/${index}`
      const calibratedDataset = `channel/${index}`
      const name = label + (retrace ? ' (Retrace)' : ' (Trace)')
      for (const raw of [false, true]) {
        const dataset = createContiguousArrayDataset({
          source,
          dataOffset,
          sourceSampleType: 'int32',
          sourceLittleEndian: false,
          axes: [x, y],
          components: [
            { id: 'value', name: label, kind: 'scalar', unit: raw ? 'counts' : target.unit },
          ],
          ...(raw ? {} : { transform: { scale: target.scale, offset: target.offset } }),
          metadata: {
            jpk: {
              index,
              channel,
              retrace: retrace === 1,
              grid,
              selected,
              chain,
              dataOffset,
              raw,
              rawDataset,
              calibratedDataset,
            },
          },
          limits: microscopyLimits,
        })
        datasets.push({
          id: raw ? rawDataset : calibratedDataset,
          name: raw ? `${name} counts` : name,
          dataset,
        })
      }
    }
    return arrayDocument(context, jpkReaderDescriptor, datasets, { grid, channels: channels.size })
  },
})
