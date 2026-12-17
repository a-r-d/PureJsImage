import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { imageAxes, imageRecords, imageStrides } from '../formats/planetary-image.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const vicarReaderDescriptor = Object.freeze({
  id: 'purejsimage/vicar',
  version: '1.0.0',
  format: 'VICAR',
  extensions: Object.freeze(['vic', 'vicar', 'img']),
  mediaTypes: Object.freeze(['application/x-vicar']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

const formats = new Map<string, RasterSampleType>([
  ['BYTE', 'uint8'],
  ['HALF', 'int16'],
  ['FULL', 'int32'],
  ['COMP', 'float32'],
  ['REAL', 'float32'],
  ['DOUB', 'float64'],
])

const labelPattern = /^LBLSIZE\s*=\s*(\d+)(?=\s|\0)/iu
const labelSize = async (context: ScientificOpenContext, offset: number) => {
  throwIfAborted(context.signal)
  const { source } = context.primary
  if (offset >= source.size) throw invalidInput('Missing VICAR label')
  const bytes = await readExactly(source, offset, Math.min(64, source.size - offset), context)
  const size = Number(new TextDecoder().decode(bytes).match(labelPattern)?.[1])
  if (!Number.isSafeInteger(size) || size < 10 || size > source.size - offset)
    throw invalidInput('Invalid VICAR label size')
  if (size > 4194304) throw limitExceeded('VICAR label exceeds 4 MiB')
  return size
}

// A PROPERTY or TASK section may repeat system keywords. Only system
// fields before those sections describe the current pixel layout.
const systemFields = (bytes: Uint8Array) => {
  const text = new TextDecoder('latin1').decode(bytes)
  const token = /\s*([A-Za-z][\w]*)\s*=\s*(?:'((?:[^']|'')*)'|([^\s'\0]+))(?=\s|\0|$)/uy
  const fields = new Map<string, string>()
  let position = 0
  while (position < text.length) {
    token.lastIndex = position
    const match = token.exec(text)
    if (!match) {
      if (/^[\s\0]*$/u.test(text.slice(position))) break
      throw invalidInput('Malformed VICAR system label')
    }
    const key = match[1]?.toUpperCase()
    if (!key || fields.has(key)) throw invalidInput('Duplicate VICAR system field')
    if (key === 'PROPERTY' || key === 'TASK') break
    if (fields.size >= 512) throw limitExceeded('Too many VICAR system fields')
    fields.set(key, (match[2] ?? match[3] ?? '').toUpperCase())
    position = token.lastIndex
  }
  return fields
}

const layout = (fields: Map<string, string>, labelBytes: number) => {
  const count = (key: string, fallback?: number) => {
    const text = fields.get(key)
    if (text === undefined && fallback !== undefined) return fallback
    const value = Number(text)
    if (
      !text ||
      !/^\d+$/u.test(text) ||
      !Number.isSafeInteger(value) ||
      value < (fallback === 0 ? 0 : 1)
    )
      throw invalidInput('Invalid VICAR dimension or record size')
    return value
  }
  const width = count('NS'),
    height = count('NL'),
    bands = count('NB', 1)
  const prefix = count('NBB', 0),
    headerRecords = count('NLB', 0),
    recordBytes = count('RECSIZE')
  const format = fields.get('FORMAT')
  const sampleType = format && formats.get(format)
  if (!sampleType) throw unsupportedOperation('Unsupported VICAR sample type')
  if ((fields.get('TYPE') ?? 'IMAGE') !== 'IMAGE' || (fields.get('COMPRESS') ?? 'NONE') !== 'NONE')
    throw unsupportedOperation('VICAR requires an uncompressed image')
  const dimension = count('DIM', 3)
  if ((dimension !== 3 && (dimension !== 2 || bands !== 1)) || count('N4', 0) !== 0)
    throw unsupportedOperation('Unsupported VICAR rank')
  const organization = fields.get('ORG') ?? (bands === 1 ? 'BSQ' : null)
  if (organization !== 'BSQ' && organization !== 'BIL' && organization !== 'BIP')
    throw unsupportedOperation('Unsupported VICAR organization')
  const n1 = organization === 'BIP' ? bands : width
  const n2 = organization === 'BIP' ? width : organization === 'BIL' ? bands : height
  const n3 = organization === 'BSQ' ? bands : height
  if (count('N1', n1) !== n1 || count('N2', n2) !== n2 || count('N3', n3) !== n3)
    throw invalidInput('VICAR dimensions disagree with organization')
  const payload = n1 * rasterSampleBytes(sampleType) * (format === 'COMP' ? 2 : 1)
  if (prefix + payload !== recordBytes || labelBytes % recordBytes)
    throw invalidInput('VICAR label or pixel record has inconsistent length')
  const floating = sampleType === 'float32' || sampleType === 'float64'
  const byteOrder = sampleType === 'uint8' ? null : fields.get(floating ? 'REALFMT' : 'INTFMT')
  if (
    byteOrder === undefined ||
    (byteOrder !== null &&
      (floating
        ? byteOrder !== 'IEEE' && byteOrder !== 'RIEEE' && byteOrder !== 'VAX'
        : byteOrder !== 'HIGH' && byteOrder !== 'LOW'))
  )
    throw unsupportedOperation('Unknown VICAR byte order or floating-point representation')
  const offset = labelBytes + headerRecords * recordBytes
  const records = n2 * n3
  const end = offset + records * recordBytes
  if (!Number.isSafeInteger(end)) throw limitExceeded('VICAR record offsets exceed safe integers')
  const eol = count('EOL', 0)
  if (eol > 1) throw invalidInput('Invalid VICAR EOL indicator')
  return {
    width,
    height,
    bands,
    sampleType,
    format,
    organization,
    recordBytes,
    records,
    offset,
    prefix,
    payload,
    headerRecords,
    end,
    eol,
    byteOrder,
  } as const
}

// VAX F and D store the most significant word first, each word little-endian.
// Convert only requested spans. The common array reader expects big-endian bytes.
function vaxSource(source: ImageSource, size: number): ImageSource {
  return {
    size: source.size,
    async read(offset, length, options) {
      if (length % size) throw invalidInput('Unaligned VAX request')
      const raw = await readExactly(source, offset, length, options)
      const input = new DataView(raw.buffer, raw.byteOffset, length)
      const bytes = new Uint8Array(length)
      const output = new DataView(bytes.buffer)
      for (let i = 0; i < length; i += size) {
        const first = input.getUint16(i, true)
        const exponent = (first >>> 7) & 255
        if (!exponent) {
          if (first & 0x8000) throw invalidInput('Reserved VAX floating operand')
          continue
        }
        let mantissa = (first & 127) + 128
        for (let j = 2; j < size; j += 2) mantissa = mantissa * 65536 + input.getUint16(i + j, true)
        const value =
          (first & 0x8000 ? -mantissa : mantissa) * 2 ** (exponent - 128 - (size * 8 - 8))
        if (size === 4) output.setFloat32(i, value)
        else output.setFloat64(i, value)
      }
      return bytes
    },
  }
}

export const vicarReader: ScientificReader = Object.freeze({
  descriptor: vicarReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const bytes = await source.read(0, Math.min(source.size, 64), context)
    return { confidence: labelPattern.test(new TextDecoder().decode(bytes)) ? 0.98 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const labelBytes = await labelSize(context, 0)
    const fields = systemFields(await readExactly(source, 0, labelBytes, context))
    const image = layout(fields, labelBytes)
    const {
      offset,
      records,
      payload,
      prefix,
      width,
      height,
      bands,
      sampleType,
      organization,
      byteOrder,
    } = image
    const data = imageRecords(source, offset, records, payload, prefix, 0)
    const eolBytes = image.eol === 1 ? await labelSize(context, image.end) : 0
    if (eolBytes % image.recordBytes) throw invalidInput('Unaligned VICAR EOL label')
    const metadata = {
      vicar: {
        labelBytes,
        eolBytes,
        format: image.format,
        organization,
        byteOrder,
        recordBytes: image.recordBytes,
        binaryHeaderRecords: image.headerRecords,
        prefixBytes: prefix,
        offset,
      },
    }
    const dataset = createContiguousArrayDataset({
      ...data,
      source:
        byteOrder === 'VAX' ? vaxSource(data.source, rasterSampleBytes(sampleType)) : data.source,
      sourceSampleType: sampleType,
      sourceLittleEndian: byteOrder === 'LOW' || byteOrder === 'RIEEE',
      axes: imageAxes(width, height, bands),
      axisStrides: imageStrides(organization, width, height, bands),
      components:
        image.format === 'COMP'
          ? [
              { id: 'real', kind: 'scalar' },
              { id: 'imaginary', kind: 'scalar' },
            ]
          : [{ id: 'value', kind: 'scalar' }],
      limits: microscopyLimits,
      metadata,
    })
    return singleDatasetDocument({
      context,
      reader: vicarReaderDescriptor,
      datasetId: 'image',
      metadata,
      dataset,
    })
  },
})
