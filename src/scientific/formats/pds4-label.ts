import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { parseXmlDocument, type XmlElement, xmlChildren, xmlLocalName } from '../../xml.ts'
import { normalizeScientificRelativeName } from '../reader.ts'

export const pds4LabelLimit = 4_194_304

const sampleTypes = new Map<string, RasterSampleType>([
  ['SignedByte', 'int8'],
  ['UnsignedByte', 'uint8'],
  ['SignedMSB2', 'int16'],
  ['SignedLSB2', 'int16'],
  ['UnsignedMSB2', 'uint16'],
  ['UnsignedLSB2', 'uint16'],
  ['SignedMSB4', 'int32'],
  ['SignedLSB4', 'int32'],
  ['UnsignedMSB4', 'uint32'],
  ['UnsignedLSB4', 'uint32'],
  ['IEEE754MSBSingle', 'float32'],
  ['IEEE754LSBSingle', 'float32'],
  ['IEEE754MSBDouble', 'float64'],
  ['IEEE754LSBDouble', 'float64'],
])

const child = (node: XmlElement | undefined, key: string) => {
  if (!node) return undefined
  const matches = xmlChildren(node, key)
  if (matches.length > 1) throw invalidInput(`Duplicate PDS4 ${key}`)
  return matches[0]
}

const field = (node: XmlElement | undefined, key: string) => {
  const item = child(node, key)
  if (!item) return undefined
  const text = item.text.trim()
  if (!text || item.children.length) throw invalidInput(`Invalid PDS4 ${key}`)
  return text
}

const required = (node: XmlElement | undefined, key: string) => {
  const value = field(node, key)
  if (!value) throw invalidInput(`Missing PDS4 ${key}`)
  return value
}

const integer = (node: XmlElement, key: string, minimum = 1) => {
  const value = required(node, key)
  const n = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < minimum)
    throw invalidInput(`Invalid PDS4 ${key}`)
  return n
}

const byteCount = (node: XmlElement, key: string) => {
  const value = integer(node, key, 0)
  if (child(node, key)?.attributes.unit !== 'byte')
    throw unsupportedOperation(`PDS4 ${key} must be expressed in bytes`)
  return value
}

const decimal = (text: string, key: string) => {
  const value = Number(text)
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(text) || !Number.isFinite(value))
    throw invalidInput(`Invalid PDS4 ${key}`)
  return value
}

const constantNames = new Set([
  'saturated_constant',
  'missing_constant',
  'error_constant',
  'invalid_constant',
  'unknown_constant',
  'not_applicable_constant',
  'high_instrument_saturation',
  'low_instrument_saturation',
  'high_representation_saturation',
  'low_representation_saturation',
  'valid_minimum',
  'valid_maximum',
])

const specialConstants = (node: XmlElement, type: RasterSampleType) => {
  const constants: Record<string, number> = {}
  const excluded = new Set<number>()
  for (const entry of child(node, 'Special_Constants')?.children ?? []) {
    const key = xmlLocalName(entry.name)
    if (!constantNames.has(key))
      throw unsupportedOperation(`Unsupported PDS4 special constant ${key}`)
    if (Object.hasOwn(constants, key) || entry.children.length)
      throw invalidInput(`Invalid PDS4 ${key}`)
    let value = decimal(entry.text.trim(), key)
    // Compare sentinels in the stored type, before unpacking. A decimal
    // spelling such as -3.4028235e38 rounds when stored as IEEE single.
    if (type === 'float32') {
      value = Math.fround(value)
      if (!Number.isFinite(value)) throw invalidInput(`PDS4 ${key} exceeds float32`)
    } else if (type !== 'float64') {
      const range = 2 ** (8 * rasterSampleBytes(type))
      const min = type.startsWith('u') ? 0 : -range / 2
      if (!Number.isInteger(value) || value < min || value >= min + range)
        throw invalidInput(`PDS4 ${key} exceeds ${type}`)
    }
    constants[key] = value
    if (key !== 'valid_minimum' && key !== 'valid_maximum') excluded.add(value)
  }
  const minimum = constants.valid_minimum ?? -Infinity
  const maximum = constants.valid_maximum ?? Infinity
  if (minimum > maximum) throw invalidInput('Invalid PDS4 valid range')
  return { constants, excluded, minimum, maximum }
}

const imageLayout = (node: XmlElement, rank: number) => {
  const axes = xmlChildren(node, 'Axis_Array')
  if (integer(node, 'axes') !== rank || axes.length !== rank)
    throw invalidInput('PDS4 image rank disagrees with the axis count')
  const axisIndexOrder = required(node, 'axis_index_order')
  if (axisIndexOrder !== 'Last Index Fastest')
    throw unsupportedOperation(`Unsupported PDS4 axis_index_order ${axisIndexOrder}`)

  // Use the declared sequence numbers for storage. The public plane is
  // always Sample by Line, including band- and pixel-interleaved images.
  const storageAxes = axes
    .map((axis) => ({
      name: required(axis, 'axis_name'),
      sequence: integer(axis, 'sequence_number'),
      length: integer(axis, 'elements'),
    }))
    .sort((a, b) => a.sequence - b.sequence)
  const entries = new Map<string, { length: number; stride: number }>()
  let stride = 1
  for (let i = rank - 1; i >= 0; i--) {
    const axis = storageAxes[i]
    if (!axis || axis.sequence !== i + 1 || entries.has(axis.name))
      throw invalidInput('PDS4 axes need unique names and consecutive sequence numbers')
    entries.set(axis.name, { length: axis.length, stride })
    stride *= axis.length
    if (!Number.isSafeInteger(stride)) throw limitExceeded('PDS4 image exceeds safe integers')
  }
  const sample = entries.get('Sample')
  const line = entries.get('Line')
  const band = entries.get('Band')
  if (!sample || !line || (rank === 3 && !band))
    throw unsupportedOperation('PDS4 requires Sample, Line and optional Band axes')
  return { sample, line, band, axisIndexOrder, storageAxes }
}

const parseImage = (node: XmlElement, index: number) => {
  const arrayType = xmlLocalName(node.name)
  const layout = imageLayout(node, arrayType === 'Array_3D_Image' ? 3 : 2)
  const element = child(node, 'Element_Array')
  const dataType = required(element, 'data_type')
  const sampleType = sampleTypes.get(dataType)
  if (!sampleType) throw unsupportedOperation(`Unsupported PDS4 image data type ${dataType}`)
  const scalingFactor = decimal(field(element, 'scaling_factor') ?? '1', 'scaling_factor')
  const valueOffset = decimal(field(element, 'value_offset') ?? '0', 'value_offset')
  const localIdentifier = field(node, 'local_identifier')
  const id = localIdentifier ?? `image-${index + 1}`
  return {
    id,
    name: field(node, 'name') ?? id,
    offset: byteCount(node, 'offset'),
    description: field(node, 'description') ?? null,
    arrayType,
    localIdentifier: localIdentifier ?? null,
    dataType,
    sampleType,
    unit: field(element, 'unit') ?? null,
    scalingFactor,
    valueOffset,
    layout,
    special: specialConstants(node, sampleType),
  }
}

export type Pds4Image = ReturnType<typeof parseImage>

const productMetadata = (root: XmlElement) => {
  const identification = child(root, 'Identification_Area')
  const observation = child(root, 'Observation_Area')
  const time = child(observation, 'Time_Coordinates')
  const instruments: string[] = []
  const targets: string[] = []
  if (observation) {
    for (const target of xmlChildren(observation, 'Target_Identification'))
      targets.push(required(target, 'name'))
    for (const system of xmlChildren(observation, 'Observing_System')) {
      for (const item of xmlChildren(system, 'Observing_System_Component')) {
        if (field(item, 'type') === 'Instrument') instruments.push(required(item, 'name'))
      }
    }
  }
  return {
    logicalIdentifier: field(identification, 'logical_identifier') ?? null,
    versionId: field(identification, 'version_id') ?? null,
    title: field(identification, 'title') ?? null,
    processingLevel:
      field(child(observation, 'Primary_Result_Summary'), 'processing_level') ?? null,
    startDateTime: field(time, 'start_date_time') ?? null,
    stopDateTime: field(time, 'stop_date_time') ?? null,
    instruments,
    targets,
  }
}

export const parsePds4Label = (bytes: Uint8Array) => {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw invalidInput('PDS4 labels must be UTF-8 XML')
  }
  const root = parseXmlDocument(text, { maxCharacters: pds4LabelLimit, maxElements: 65_536 })
  if (xmlLocalName(root.name) !== 'Product_Observational')
    throw unsupportedOperation('Expected a PDS4 Product_Observational label')
  const groups = []
  let count = 0
  for (const area of xmlChildren(root, 'File_Area_Observational')) {
    const images: Pds4Image[] = []
    for (const node of area.children) {
      const tag = xmlLocalName(node.name)
      if (tag !== 'Array_2D_Image' && tag !== 'Array_3D_Image') continue
      if (count >= 256) throw limitExceeded('PDS4 label exceeds 256 images')
      images.push(parseImage(node, count++))
    }
    if (!images.length) continue
    const file = child(area, 'File')
    if (!file) throw invalidInput('Missing PDS4 File element')
    const fileName = normalizeScientificRelativeName(required(file, 'file_name'))
    if (fileName.includes('/')) throw invalidInput('PDS4 file_name must be a sibling file')
    const fileSize = child(file, 'file_size') ? byteCount(file, 'file_size') : undefined
    groups.push({ fileName, fileSize, images })
  }
  if (!groups.length) throw unsupportedOperation('PDS4 requires uncompressed 2D or 3D image arrays')
  return { groups, metadata: { pds4: productMetadata(root) } }
}
