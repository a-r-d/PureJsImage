import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { detectorAxis, detectorFields, detectorInteger } from '../formats/edf-smv.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const smvReaderDescriptor = Object.freeze({
  id: 'purejsimage/smv',
  version: '1.0.0',
  format: 'ADSC SMV',
  extensions: Object.freeze(['img', 'smv']),
  mediaTypes: Object.freeze(['application/x-adsc-smv']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xy' }),
})

const signature = /^\{\r?\n[ \t]*HEADER_BYTES[ \t]*=[ \t]*(\d+)[ \t]*;/u

const readHeader = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  throwIfAborted(context.signal)
  if (source.size < 512) throw invalidInput('Incomplete SMV header')
  const decoder = new TextDecoder('latin1')
  let text = decoder.decode(await readExactly(source, 0, 512, context))
  const headerBytes = detectorInteger(signature.exec(text)?.[1])
  if (headerBytes > 262_144) throw limitExceeded('SMV header exceeds 256 KiB')
  if (headerBytes % 512 !== 0 || headerBytes > source.size)
    throw invalidInput('Invalid SMV header size')
  if (headerBytes > 512) {
    throwIfAborted(context.signal)
    text += decoder.decode(await readExactly(source, 512, headerBytes - 512, context))
  }
  const end = text.lastIndexOf('}')
  if (end < 0 || !/^[\s\0]*$/u.test(text.slice(end + 1)))
    throw invalidInput('Invalid SMV header terminator or padding')
  const body = text.slice(1, end)
  if (/[{}]/u.test(body)) throw unsupportedOperation('Compound SMV headers are unsupported')
  const fields = new Map<string, string>()
  const widths: number[] = []
  const heights: number[] = []
  for (const [name, value] of detectorFields(body, 'smv')) {
    const key = name.toUpperCase()
    if (key === 'SIZE1') widths.push(detectorInteger(value))
    else if (key === 'SIZE2') heights.push(detectorInteger(value))
    else if (fields.has(key) && (key === 'HEADER_BYTES' || fields.get(key) !== value))
      throw unsupportedOperation(`Conflicting SMV field ${key}`)
    fields.set(key, value)
  }
  const byteOrder = fields.get('BYTE_ORDER')
  if (byteOrder !== 'little_endian' && byteOrder !== 'big_endian')
    throw unsupportedOperation('Missing or unsupported SMV byte order')
  if (
    fields.get('DIM') !== '2' ||
    fields.has('SIZE3') ||
    fields.get('TYPE') !== 'unsigned_short' ||
    !/^unsigned[ _]short(?: int)?$/iu.test(fields.get('DATA_TYPE') ?? 'unsigned_short') ||
    !/^none$/iu.test(fields.get('COMPRESSION') ?? 'none')
  )
    throw unsupportedOperation('SMV requires one uncompressed 2D unsigned_short image')

  // ADSC can append a corrected pair of SIZE fields. The final dimensions
  // must account for every payload byte and resolve the earlier geometry.
  const width = widths.at(-1)
  const height = heights.at(-1)
  if (!width || !height || widths.length !== heights.length)
    throw invalidInput('Missing or unpaired SMV dimensions')
  const payloadBytes = width * height * 2
  if (!Number.isSafeInteger(payloadBytes)) throw limitExceeded('SMV payload exceeds safe integers')
  if (source.size - headerBytes !== payloadBytes)
    throw invalidInput('SMV size does not match its dimensions')
  for (let i = 0; i < widths.length - 1; i++) {
    if (widths[i] !== width && (widths[i] ?? 0) * (heights[i] ?? 0) * 2 === payloadBytes)
      throw unsupportedOperation('Ambiguous SMV dimensions')
  }
  return {
    headerBytes,
    width,
    height,
    byteOrder,
    header: Object.fromEntries(fields),
    widths,
    heights,
  }
}

export const smvReader: ScientificReader = Object.freeze({
  descriptor: smvReaderDescriptor,
  matchesHeader: (bytes: Uint8Array) => bytes[0] === 123,
  async probe(context: Readonly<ScientificOpenContext>) {
    const prefix = await context.primary.source.read(0, 64, context)
    return { confidence: signature.test(new TextDecoder().decode(prefix)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id: resourceId } = context.primary
    const smv = await readHeader(context)
    const { width, height, headerBytes, byteOrder, header } = smv
    // Beam center conventions vary across beamlines. Retain the original
    // fields and expose detector coordinates relative to the first pixel.
    const dataset = createContiguousArrayDataset({
      source,
      dataOffset: headerBytes,
      sourceSampleType: 'uint16',
      sourceLittleEndian: byteOrder === 'little_endian',
      axes: [
        detectorAxis('x', width, resourceId, 'PIXEL_SIZE', 'mm', header.PIXEL_SIZE),
        detectorAxis('y', height, resourceId, 'PIXEL_SIZE', 'mm', header.PIXEL_SIZE),
      ],
      components: [{ id: 'value', kind: 'intensity' }],
      metadata: { smv },
      limits: microscopyLimits,
    })
    return singleDatasetDocument({
      context,
      reader: smvReaderDescriptor,
      metadata: { width, height, headerBytes, byteOrder },
      datasetId: 'image',
      datasetName: 'Detector image',
      dataset,
    })
  },
})
