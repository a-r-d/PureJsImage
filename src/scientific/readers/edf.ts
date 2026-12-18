import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { MemorySource, readExactly } from '../../source.ts'
import { inflateBlock } from '../formats/deflate-block.ts'
import { detectorAxis, detectorFields, detectorInteger } from '../formats/edf-smv.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const edfReaderDescriptor = Object.freeze({
  id: 'purejsimage/edf',
  version: '1.0.0',
  format: 'ESRF EDF',
  extensions: Object.freeze(['edf']),
  mediaTypes: Object.freeze(['application/x-esrf-edf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

const signature =
  /^\{\r?\n[ \t]*(?:HeaderID|EDF_(?:DataBlockID|HeaderSize|BinarySize|GeneralHeader))[ \t]*=/iu
const types = new Map<string, RasterSampleType>([
  ['unsignedbyte', 'uint8'],
  ['signedbyte', 'int8'],
  ['unsignedshort', 'uint16'],
  ['signedshort', 'int16'],
  ['unsignedinteger', 'uint32'],
  ['signedinteger', 'int32'],
  ['unsignedlong', 'uint32'],
  ['signedlong', 'int32'],
  ['float', 'float32'],
  ['floatvalue', 'float32'],
  ['double', 'float64'],
  ['doublevalue', 'float64'],
])

// Padding precedes the closing brace. Stop at the first complete 512-byte
// header block with a terminator and never search the payload for a new frame.
const readHeader = async (context: ScientificOpenContext, offset: number, budget: number) => {
  const { source } = context.primary
  const decoder = new TextDecoder('latin1')
  let text = ''
  while (true) {
    throwIfAborted(context.signal)
    if (text.length + 512 > Math.min(262_144, budget))
      throw limitExceeded('EDF header exceeds byte limits')
    if (offset + text.length > source.size - 512) throw invalidInput('Incomplete EDF frame header')
    const chunk = decoder.decode(await readExactly(source, offset + text.length, 512, context))
    if (!text && !signature.test(chunk)) throw invalidInput('Invalid EDF frame identification')
    text += chunk
    if (chunk.includes('}')) {
      if (!/\}\r?\n$/u.test(chunk)) throw invalidInput('Invalid EDF header boundary')
      break
    }
  }
  const fields = new Map<string, string>()
  const original = new Map<string, string>()
  for (const [name, value] of detectorFields(text.slice(1, text.lastIndexOf('}')), 'edf')) {
    const key = name.toLowerCase()
    if (fields.has(key)) throw invalidInput(`Duplicate EDF header field ${name}`)
    if (/^dim_(?!1$|2$)|^edf_(?:binaryfile|generalheader)|^external/u.test(key))
      throw unsupportedOperation('EDF requires inline two-dimensional frames')
    fields.set(key, value)
    original.set(name, value)
  }
  return { fields, header: Object.fromEntries(original), headerBytes: text.length }
}

const optionalSize = (value?: string) => (value === undefined ? undefined : detectorInteger(value))

const frame = async (
  context: ScientificOpenContext,
  offset: number,
  budget: number,
  index: number,
) => {
  const { source, id: resourceId } = context.primary
  const { fields, header, headerBytes } = await readHeader(context, offset, budget)
  const order = fields.get('byteorder')?.toLowerCase()
  if (order !== 'lowbytefirst' && order !== 'highbytefirst')
    throw unsupportedOperation('Missing or unsupported EDF byte order')
  const type = fields.get('datatype')?.toLowerCase() ?? ''
  const sampleType = types.get(type)
  if (!sampleType) throw unsupportedOperation('Unsupported EDF sample type')
  const width = detectorInteger(fields.get('dim_1'))
  const height = detectorInteger(fields.get('dim_2'))
  const payloadBytes = width * height * rasterSampleBytes(sampleType)
  if (!Number.isSafeInteger(payloadBytes)) throw limitExceeded('EDF payload exceeds safe integers')
  const size = optionalSize(fields.get('size'))
  const declaredBinary = optionalSize(fields.get('edf_binarysize'))
  const declaredHeader = optionalSize(fields.get('edf_headersize'))
  const dataOffset = offset + headerBytes
  const padded = Math.ceil(payloadBytes / 512) * 512
  if (type.endsWith('long') && size !== payloadBytes)
    throw unsupportedOperation('EDF long fields require an explicit 32-bit payload size')
  // Some standalone FabIO exports retain EDF_* sizes from the original
  // padded sequence. Only accept such records when Size and EOF independently
  // confirm the exact unpadded extent of the sole image.
  const standalone =
    offset === 0 &&
    size === payloadBytes &&
    dataOffset === source.size - payloadBytes &&
    fields.has('headerid') &&
    fields.has('edf_datablockid') &&
    declaredHeader !== undefined &&
    declaredHeader > headerBytes &&
    declaredHeader % 512 === 0 &&
    (declaredBinary === payloadBytes || declaredBinary === padded)
  if (declaredHeader !== undefined && declaredHeader !== headerBytes && !standalone)
    throw invalidInput('EDF header size disagrees with its terminator')
  const compression = (
    fields.get('compression') ??
    fields.get('edf_compression') ??
    'none'
  ).toLowerCase()
  if (fields.has('compression') && fields.has('edf_compression'))
    throw invalidInput('Ambiguous EDF compression')
  const compressed = compression === 'zcompression' || compression === 'gzipcompression'
  // Standalone FabIO exports can retain the original Oxford TY1 acquisition
  // flag on an unpacked, exact-size int32 image.
  if (
    !compressed &&
    compression !== 'none' &&
    compression !== 'false' &&
    !(
      compression === 'ty1' &&
      standalone &&
      sampleType === 'int32' &&
      declaredBinary === payloadBytes
    )
  )
    throw unsupportedOperation('Unsupported EDF compression')
  if (compressed && (size === undefined || offset !== 0 || dataOffset + size !== source.size))
    throw unsupportedOperation('Compressed EDF requires a single sized frame')
  const binaryBytes = standalone ? payloadBytes : (declaredBinary ?? size ?? payloadBytes)
  if (
    (!compressed && binaryBytes !== payloadBytes && binaryBytes !== padded) ||
    (size !== undefined && size !== binaryBytes && size !== payloadBytes) ||
    dataOffset > source.size - binaryBytes
  )
    throw invalidInput('Invalid EDF binary extent')
  let raster = source
  if (compressed) {
    if (binaryBytes > 67108864 || payloadBytes > 67108864)
      throw limitExceeded('Compressed EDF exceeds 64 MiB')
    if (binaryBytes !== size) throw invalidInput('Inconsistent EDF compressed size')
    const encoded = Uint8Array.from(await readExactly(source, dataOffset, binaryBytes, context))
    const output = new Uint8Array(payloadBytes)
    const encoding = compression === 'gzipcompression' ? 'gzip' : 'deflate'
    let end = encoded.length
    if (end % 512 === 0) while (end > encoded.length - 511 && encoded[end - 1] === 32) end--
    // A checksum can itself end with 0x20. Try the full stream first.
    try {
      await inflateBlock('EDF', encoded, output, context.signal, encoding)
    } catch (error) {
      if (end === encoded.length || context.signal?.aborted) throw error
      await inflateBlock('EDF', encoded.subarray(0, end), output, context.signal, encoding)
    }
    raster = new MemorySource(output)
  } else if (binaryBytes > payloadBytes) {
    const padding = await readExactly(
      source,
      dataOffset + payloadBytes,
      binaryBytes - payloadBytes,
      context,
    )
    if (!padding.every((value) => value === 0 || value === 32))
      throw invalidInput('Invalid EDF binary padding')
  }
  // Only the SAXS convention supplies PSize_1 and PSize_2 in meters here.
  // A later error or mask frame need not share the image's calibration.
  const saxs = fields.has('saxsdataversion')
  const dataset = createContiguousArrayDataset({
    source: raster,
    dataOffset: compressed ? 0 : dataOffset,
    sourceSampleType: sampleType,
    sourceLittleEndian: order === 'lowbytefirst',
    axes: [
      detectorAxis(
        'x',
        width,
        resourceId,
        'PSize_1',
        'm',
        saxs ? fields.get('psize_1') : undefined,
      ),
      detectorAxis(
        'y',
        height,
        resourceId,
        'PSize_2',
        'm',
        saxs ? fields.get('psize_2') : undefined,
      ),
    ],
    components: [{ id: 'value', kind: 'scalar' }],
    metadata: {
      edf: {
        index,
        headerOffset: offset,
        headerBytes,
        dataOffset,
        payloadBytes,
        binaryBytes,
        header,
      },
    },
    limits: microscopyLimits,
  })
  const name = fields.get('edf_datablockid') || fields.get('headerid') || `Frame ${index}`
  return { dataset, name, headerBytes, next: dataOffset + binaryBytes }
}

export const edfReader: ScientificReader = Object.freeze({
  descriptor: edfReaderDescriptor,
  matchesHeader: (bytes: Uint8Array) => bytes[0] === 123,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, 96, context)
    return { confidence: signature.test(new TextDecoder().decode(bytes)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const datasets = []
    let offset = 0
    let budget = 8 * 1024 * 1024
    while (offset < context.primary.source.size) {
      const index: number = datasets.length
      if (index >= 4096) throw limitExceeded('EDF exceeds 4096 frames')
      const entry = await frame(context, offset, budget, index)
      datasets.push({ id: `frame/${index}`, name: entry.name, dataset: entry.dataset })
      offset = entry.next
      budget -= entry.headerBytes
    }
    if (!datasets.length) throw invalidInput('EDF contains no frames')
    return arrayDocument(context, edfReaderDescriptor, datasets, { frameCount: datasets.length })
  },
})
