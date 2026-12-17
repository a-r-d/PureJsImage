import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { imageAxes, imageRecords, imageStrides, scaleImage } from '../formats/planetary-image.ts'
import {
  type PvlNode,
  planetaryPayload,
  pvlChild,
  pvlField,
  pvlInteger,
  pvlNumber,
  pvlText,
  readPvl,
  unquotePvl,
} from '../formats/planetary-pvl.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const pds3ReaderDescriptor = Object.freeze({
  id: 'purejsimage/pds3',
  version: '1.0.0',
  format: 'NASA PDS3',
  extensions: Object.freeze(['img', 'lbl']),
  mediaTypes: Object.freeze(['application/x-pds3']),
  capabilities: Object.freeze({ resources: 'companion-pair', datasets: 'single', axes: 'ranked' }),
})

export interface Pds3ReaderOptions {
  /** Preserve stored samples by default. Physical values mask special codes and apply the IMAGE scale and offset. */
  readonly values?: 'raw' | 'physical'
}

const imagePointer = (parent: PvlNode) => {
  const pointer = pvlField(parent, '^IMAGE')
  if (!pointer) throw invalidInput('Missing PDS3 image pointer')
  const tuple = pointer.match(/^\(\s*("[^"]+"|'[^']+')\s*,\s*([^,()]+?)\s*\)$/u)
  const file = tuple?.[1] ?? (/^("[^"]+"|'[^']+')$/u.test(pointer) ? pointer : undefined)
  const position = tuple?.[2] ?? (file ? '1 <BYTES>' : pointer)
  const address = position.match(/^(\d+)(?:\s*<(BYTES?|RECORDS?)>)?$/iu)
  const index = Number(address?.[1])
  if (!Number.isSafeInteger(index) || index < 1) throw invalidInput('Invalid PDS3 image pointer')
  const recordBytes = address?.[2]?.toUpperCase().startsWith('BYTE')
    ? 1
    : pvlInteger(parent, 'RECORD_BYTES')
  const offset = (index - 1) * recordBytes
  if (!Number.isSafeInteger(offset)) throw limitExceeded('PDS3 image pointer exceeds safe integers')
  return { filename: file ? unquotePvl(file) : null, offset }
}

const dataType = (name: string, bits: number): RasterSampleType => {
  if (['IEEE_REAL', 'MSB_REAL', 'PC_REAL', 'LSB_REAL'].includes(name)) {
    if (bits === 32) return 'float32'
    if (bits === 64) return 'float64'
  }
  if (/^(?:(?:MSB|LSB|SUN|PC|MAC|VAX)_)?(?:UNSIGNED_)?INTEGER$/u.test(name)) {
    const unsigned = name.includes('UNSIGNED')
    if (bits === 8) return unsigned ? 'uint8' : 'int8'
    if (bits === 16) return unsigned ? 'uint16' : 'int16'
    if (bits === 32) return unsigned ? 'uint32' : 'int32'
  }
  throw unsupportedOperation('Unsupported PDS3 sample type or width')
}

const imageLayout = (image: PvlNode) => {
  const width = pvlInteger(image, 'LINE_SAMPLES'),
    height = pvlInteger(image, 'LINES'),
    bands = pvlInteger(image, 'BANDS', 1)
  const bits = pvlInteger(image, 'SAMPLE_BITS')
  const declaredType = pvlText(image, 'SAMPLE_TYPE')?.toUpperCase() ?? ''
  const sampleType = dataType(declaredType, bits)
  const little = /^(?:LSB|PC|VAX)_/u.test(declaredType)
  const storage =
    pvlText(image, 'BAND_STORAGE_TYPE')?.toUpperCase() ?? (bands === 1 ? 'BAND_SEQUENTIAL' : '')
  const organization =
    storage === 'BAND_SEQUENTIAL'
      ? 'BSQ'
      : storage === 'LINE_INTERLEAVED'
        ? 'BIL'
        : storage === 'SAMPLE_INTERLEAVED'
          ? 'BIP'
          : null
  if (!organization) throw unsupportedOperation('Unknown PDS3 band organization')
  const prefix = pvlInteger(image, 'LINE_PREFIX_BYTES', 0),
    suffix = pvlInteger(image, 'LINE_SUFFIX_BYTES', 0)
  const records = organization === 'BSQ' ? height * bands : height
  const payload = width * rasterSampleBytes(sampleType) * (organization === 'BSQ' ? 1 : bands)
  return {
    width,
    height,
    bands,
    sampleType,
    declaredType,
    little,
    storage,
    organization,
    records,
    payload,
    prefix,
    suffix,
  } as const
}

const imageCalibration = (image: PvlNode, sampleType: RasterSampleType) => {
  const scale = pvlNumber(image, 'SCALING_FACTOR', 1),
    offset = pvlNumber(image, 'OFFSET', 0)
  const constants: Record<string, number> = {}
  for (const key of [
    'MISSING_CONSTANT',
    'INVALID_CONSTANT',
    'NOT_APPLICABLE_CONSTANT',
    'UNKNOWN_CONSTANT',
    'NULL',
    'LOW_REPR_SATURATION',
    'LOW_INSTR_SATURATION',
    'HIGH_REPR_SATURATION',
    'HIGH_INSTR_SATURATION',
  ]) {
    if (!image.fields.has(key)) continue
    const value = pvlNumber(image, key)
    const code = sampleType === 'float32' ? Math.fround(value) : value
    if (!Number.isFinite(code)) throw invalidInput('Invalid PDS3 special code')
    constants[key] = code
  }
  const minimum = pvlNumber(image, 'VALID_MINIMUM', -Infinity),
    maximum = pvlNumber(image, 'VALID_MAXIMUM', Infinity)
  if (minimum > maximum) throw invalidInput('Inverted PDS3 valid range')
  return { scale, offset, constants, minimum, maximum }
}

export const createPds3Reader = (options: Readonly<Pds3ReaderOptions> = {}): ScientificReader => {
  const values = options.values ?? 'raw'
  if (values !== 'raw' && values !== 'physical')
    throw invalidInput('PDS3 values must be raw or physical')
  const physical = values === 'physical'
  const descriptor = physical
    ? Object.freeze({
        ...pds3ReaderDescriptor,
        version: '1.0.0+physical',
        capabilities: Object.freeze({ ...pds3ReaderDescriptor.capabilities, values }),
      })
    : pds3ReaderDescriptor
  return Object.freeze({
    descriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      if (!resourceHasHint(primary, descriptor.extensions, descriptor.mediaTypes))
        return { confidence: 0 }
      const prefix = new TextDecoder().decode(
        await primary.source.read(0, Math.min(512, primary.source.size), context),
      )
      return {
        confidence:
          /^\s*(?:PDS_VERSION_ID\s*=\s*["']?PDS3\b|ODL_VERSION_ID\s*=\s*["']?ODL3\b)/iu.test(prefix)
            ? 0.97
            : 0,
      }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { root, labelBytes } = await readPvl(context)
      if (pvlText(root, 'PDS_VERSION_ID') !== 'PDS3' && pvlText(root, 'ODL_VERSION_ID') !== 'ODL3')
        throw invalidInput('Invalid PDS3 label')
      const container = root.children.some((c) => c.name === 'UNCOMPRESSED_FILE')
        ? pvlChild(root, 'OBJECT', 'UNCOMPRESSED_FILE')
        : root
      if (container !== root && root.fields.has('^IMAGE'))
        throw invalidInput('Ambiguous PDS3 image pointers')
      const image = pvlChild(container, 'OBJECT', 'IMAGE')
      const recordType = pvlText(container, 'RECORD_TYPE')?.toUpperCase()
      if (
        (recordType &&
          recordType !== 'FIXED_LENGTH' &&
          recordType !== 'STREAM' &&
          recordType !== 'UNDEFINED') ||
        !['NONE', 'UNCOMPRESSED'].includes(
          pvlText(image, 'ENCODING_TYPE')?.toUpperCase() ?? 'NONE',
        ) ||
        (pvlText(image, 'INTERCHANGE_FORMAT')?.toUpperCase() ?? 'BINARY') !== 'BINARY'
      )
        throw unsupportedOperation('Unsupported PDS3 encoding or record layout')
      const { filename, offset } = imagePointer(container)
      if (filename === null) {
        const declared = pvlInteger(container, 'LABEL_RECORDS', 0)
        const headerBytes = declared ? declared * pvlInteger(container, 'RECORD_BYTES') : labelBytes
        if (!Number.isSafeInteger(headerBytes) || headerBytes < labelBytes || offset < headerBytes)
          throw invalidInput('PDS3 image overlaps its label')
      }
      const layout = imageLayout(image)
      const {
        width,
        height,
        bands,
        sampleType,
        little,
        organization,
        records,
        payload,
        prefix,
        suffix,
      } = layout
      const {
        constants,
        minimum,
        maximum,
        scale,
        offset: valueOffset,
      } = imageCalibration(image, sampleType)
      const unit = pvlText(image, 'UNIT')
      const resource = await planetaryPayload(context, filename)
      const data = imageRecords(resource.source, offset, records, payload, prefix, suffix)
      const hasMask =
        Object.keys(constants).length > 0 || Number.isFinite(minimum) || Number.isFinite(maximum)
      const noDataValue = physical && hasMask ? Number.NaN : constants.MISSING_CONSTANT
      const metadata = {
        pds3: {
          filename,
          offset,
          productId: pvlText(root, 'PRODUCT_ID'),
          targetName: pvlText(root, 'TARGET_NAME'),
          sampleType: layout.declaredType,
          sampleBitMask: pvlText(image, 'SAMPLE_BIT_MASK'),
          bandStorageType: layout.storage,
          linePrefixBytes: prefix,
          lineSuffixBytes: suffix,
          unit,
          scalingFactor: scale,
          valueOffset,
          specialConstants: constants,
          validMinimum: Number.isFinite(minimum) ? minimum : null,
          validMaximum: Number.isFinite(maximum) ? maximum : null,
          values,
        },
      }
      const dataset = createContiguousArrayDataset({
        ...data,
        sourceSampleType: sampleType,
        sourceLittleEndian: little,
        axes: imageAxes(width, height, bands),
        axisStrides: imageStrides(organization, width, height, bands),
        components: [
          {
            id: 'value',
            kind: 'scalar',
            ...(unit && (physical || (scale === 1 && valueOffset === 0)) ? { unit } : {}),
          },
        ],
        limits: microscopyLimits,
        metadata,
        ...(noDataValue === undefined ? {} : { noDataValue }),
        ...(physical
          ? { transform: hasMask ? { scale: 1, offset: 0 } : { scale, offset: valueOffset } }
          : {}),
      })
      return singleDatasetDocument({
        context,
        reader: descriptor,
        datasetId: 'image',
        metadata,
        resources: filename === null ? [context.primary] : [context.primary, resource],
        dataset:
          physical && hasMask
            ? scaleImage(
                dataset,
                scale,
                valueOffset,
                new Set(Object.values(constants)),
                minimum,
                maximum,
              )
            : dataset,
      })
    },
  })
}
export const pds3Reader = createPds3Reader()
