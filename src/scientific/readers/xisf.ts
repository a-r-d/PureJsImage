import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageLimitOptions, resolveLimits } from '../../limits.ts'
import { type RasterBlock, type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { createImageSource, type ImageInput, type ImageSource, readExactly } from '../../source.ts'
import {
  parseXmlDocument,
  type XmlElement,
  xmlChild,
  xmlChildren,
  xmlLocalName,
} from '../../xml.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
  type ScientificComponentDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import { loadXisfBlock, parseXisfBlock, type XisfBlock, xisfLength } from '../formats/xisf-block.ts'
import { type NumericArray, nativeLittleEndian } from '../numeric-tile.ts'
import {
  createScientificDatasetIdentity,
  identifyScientificDataset,
  type ScientificDocument,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificReaderDescriptor,
} from '../reader.ts'
import { resourceHasHint } from './shared.ts'

const magic = new TextEncoder().encode('XISF0100')
const maxHeaderBytes = 4_194_304
const maxOutputBytes = 8_388_608

export const xisfReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/xisf',
  version: '1.0.0',
  format: 'XISF',
  extensions: Object.freeze(['xisf']),
  mediaTypes: Object.freeze(['application/x-xisf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

const header = async (source: ImageSource, signal?: AbortSignal) => {
  const options = signal === undefined ? {} : { signal }
  throwIfAborted(signal)
  const prefix = await readExactly(source, 0, 16, options)
  throwIfAborted(signal)
  if (!magic.every((byte, i) => prefix[i] === byte))
    throw invalidInput('Invalid XISF 1.0 signature')
  const length = new DataView(prefix.buffer, prefix.byteOffset, 16).getUint32(8, true)
  if (length > maxHeaderBytes) throw limitExceeded('XISF header exceeds 4 MiB')
  const bytes = await readExactly(source, 16, length, options)
  throwIfAborted(signal)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw invalidInput('Invalid XISF header encoding')
  }
  const root = parseXmlDocument(text, {
    maxElements: 32_768,
    maxDepth: 32,
    maxCharacters: maxHeaderBytes,
  })
  if (xmlLocalName(root.name) !== 'xisf') throw invalidInput('Missing XISF root')
  if (root.attributes.version !== '1.0') throw unsupportedOperation('Expected XISF version 1.0')
  const images = xmlChildren(root, 'Image')
  if (!images.length) throw unsupportedOperation('No image in XISF document')
  if (images.length > 256) throw limitExceeded('Too many XISF images')
  const metadata = normalizeScientificMetadataObject({
    version: root.attributes.version,
    imageCount: images.length,
    properties: xmlChildren(root, 'Metadata').flatMap(properties),
    blockProperties: xmlChildren(root, 'Metadata').flatMap(blockProperties),
  })
  return { root, images, headerEnd: 16 + length, metadata }
}

// Keep literal property values, including 64-bit integers. Never resolve metadata references.
const properties = (element: XmlElement) =>
  xmlChildren(element, 'Property')
    .filter(
      (property) => property.attributes.location === undefined && property.children.length === 0,
    )
    .map(({ attributes, text }) => ({
      id: attributes.id ?? '',
      type: attributes.type ?? '',
      value: attributes.value ?? text,
    }))

const blockProperties = (element: XmlElement) =>
  xmlChildren(element, 'Property')
    .filter((item) => item.attributes.location !== undefined)
    .map(({ attributes }) => attributes)

const sampleType = (name: string | undefined): RasterSampleType => {
  switch (name) {
    case 'Byte':
    case 'UInt8':
      return 'uint8'
    case 'UShort':
    case 'UInt16':
      return 'uint16'
    case 'UInt':
    case 'UInt32':
      return 'uint32'
    case 'UInt64':
      return 'uint64'
    case 'Float':
    case 'Float32':
      return 'float32'
    case 'Double':
    case 'Float64':
      return 'float64'
    case undefined:
      throw invalidInput('XISF sampleFormat is missing')
    default:
      throw unsupportedOperation('Unsupported XISF sampleFormat')
  }
}

const components = (colorSpace: string, channels: number): ScientificComponentDescriptor[] => {
  const result: ScientificComponentDescriptor[] = []
  if (colorSpace === 'Gray') result.push({ id: 'gray', kind: 'intensity' })
  else if (colorSpace === 'RGB') {
    result.push(
      { id: 'red', kind: 'red' },
      { id: 'green', kind: 'green' },
      { id: 'blue', kind: 'blue' },
    )
  } else if (colorSpace === 'CIELab') {
    result.push({ id: 'l', kind: 'other' }, { id: 'a', kind: 'other' }, { id: 'b', kind: 'other' })
  } else throw unsupportedOperation('Unsupported XISF color space')
  if (channels < result.length) throw invalidInput('XISF color space needs more channels')
  for (let i = 0; result.length < channels; i += 1) result.push({ id: `alpha-${i}`, kind: 'alpha' })
  return result
}

// Unshuffle only the requested samples. Compression subblocks split a single globally
// shuffled byte array, so a byte lane may span multiple decompressed subblocks.
const copySamples = (
  source: Uint8Array,
  start: number,
  length: number,
  output: Uint8Array,
  dest: number,
  bytes: number,
  block: XisfBlock,
  outputLittleEndian = false,
): void => {
  if (block.compression?.shuffled) {
    const samples = block.decoded / bytes
    const count = length / bytes
    for (let lane = 0; lane < bytes; lane += 1) {
      const from = lane * samples + start / bytes
      const to = dest + (block.littleEndian !== outputLittleEndian ? bytes - 1 - lane : lane)
      for (let i = 0; i < count; i += 1) output[to + i * bytes] = source[from + i] ?? 0
    }
  } else if (block.littleEndian === outputLittleEndian || bytes === 1) {
    output.set(source.subarray(start, start + length), dest)
  } else {
    for (let i = 0; i < length; i += bytes) {
      for (let lane = 0; lane < bytes; lane += 1)
        output[dest + i + lane] = source[start + i + bytes - 1 - lane] ?? 0
    }
  }
}

const imageDataset = (
  source: ImageSource,
  element: XmlElement,
  headerEnd: number,
  maxBlockBytes: number,
): ScientificDataset => {
  const attrs = element.attributes
  const shape = attrs.geometry?.split(':', 4)
  if (!shape) throw invalidInput('Missing XISF image geometry')
  if (shape.length !== 3) throw unsupportedOperation('Only 2D XISF images are supported')
  const width = xisfLength(shape[0], 'width')
  const height = xisfLength(shape[1], 'height')
  const channels = xisfLength(shape[2], 'channels')
  if (channels > 128) throw limitExceeded('Too many XISF channels')
  const type = sampleType(attrs.sampleFormat)
  const bytes = rasterSampleBytes(type)
  const decoded = width * height * channels * bytes
  if (!Number.isSafeInteger(decoded)) throw limitExceeded('XISF image byte count overflows')
  const storage = attrs.pixelStorage ?? 'Planar'
  if (storage !== 'Planar' && storage !== 'Normal')
    throw unsupportedOperation('Unsupported XISF pixelStorage')
  const colorSpace = attrs.colorSpace ?? 'Gray'
  const block = parseXisfBlock(element, headerEnd, source.size, decoded, bytes, maxBlockBytes)
  const cfa = xmlChild(element, 'ColorFilterArray')
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', name: 'X', kind: 'space', length: width, coordinates: { type: 'index' } },
      { id: 'y', name: 'Y', kind: 'space', length: height, coordinates: { type: 'index' } },
    ],
    sampleType: type,
    components: components(colorSpace, channels),
    metadata: {
      'purejsimage:xisf': {
        ...attrs,
        // A sliced inline:base64 location can keep the entire XML header alive.
        ...(attrs.location === 'inline:base64' ? { location: 'inline:base64' } : {}),
        colorSpace,
        pixelStorage: storage,
        byteOrder: block.littleEndian ? 'little' : 'big',
        ...(cfa ? { colorFilterArray: cfa.attributes } : {}),
        fitsKeywords: xmlChildren(element, 'FITSKeyword').map(({ attributes }) => attributes),
        properties: properties(element),
        blockProperties: blockProperties(element),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const planar = storage === 'Planar' && channels > 1
  const format = Object.freeze({ sampleType: type, channels, planar })
  const planes = planar ? channels : 1
  const pixelBytes = bytes * (planar ? 1 : channels)
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const selection = normalizeScientificPlaneReadRequest(descriptor, request)
      const { signal, x, y } = selection
      throwIfAborted(signal)
      const stride = selection.width * pixelBytes
      const rows = Math.min(32, Math.floor(maxOutputBytes / (planes * stride)))
      if (rows < 1) throw limitExceeded('XISF requested row exceeds 8 MiB')
      const options = signal === undefined ? {} : { signal }
      const full = await loadXisfBlock(source, block, signal)
      let reusable: Uint8Array | undefined
      for (let row = 0; row < selection.height; row += rows) {
        throwIfAborted(signal)
        const count = Math.min(rows, selection.height - row)
        const planeStride = count * stride
        const length = planes * planeStride
        const output = reusable?.byteLength === length ? reusable : new Uint8Array(length)
        const grouped = selection.width === width ? count : 1
        const span = grouped * stride
        for (let channel = 0; channel < planes; channel += 1) {
          for (let local = 0; local < count; local += grouped) {
            const start = ((channel * height + y + row + local) * width + x) * pixelBytes
            const target = channel * planeStride + local * stride
            if (full) {
              copySamples(full, start, span, output, target, bytes, block)
            } else {
              const data = await readExactly(source, block.offset + start, span, options)
              throwIfAborted(signal)
              copySamples(data, 0, span, output, target, bytes, block)
            }
          }
        }
        // A late release must not authorize reuse of a newer block.
        let released = false
        yield {
          x,
          y: y + row,
          width: selection.width,
          height: count,
          stride,
          ...(planar ? { planeStride } : {}),
          format,
          data: output,
          release: () => {
            released = true
          },
        }
        reusable = released ? output : undefined
      }
    },
  })
}

export interface XisfReaderLimits {
  /** Maximum stored or decoded bytes per compressed, checksummed or inline image. Defaults to 256 MiB. */
  readonly maxBlockBytes?: number
}

export const createXisfReader = (
  options: Readonly<{ readonly limits?: XisfReaderLimits }> = {},
): ScientificReader => {
  const maxBlockBytes = options.limits?.maxBlockBytes ?? 268_435_456
  if (!Number.isSafeInteger(maxBlockBytes) || maxBlockBytes < 1 || maxBlockBytes > 0x7fff_ffff) {
    throw invalidInput('XISF maxBlockBytes must be an integer from 1 through 2147483647')
  }
  return Object.freeze({
    descriptor: xisfReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const prefix = await context.primary.source.read(
        0,
        magic.length,
        context.signal === undefined ? {} : { signal: context.signal },
      )
      throwIfAborted(context.signal)
      if (!magic.every((byte, i) => prefix[i] === byte))
        return Object.freeze({ confidence: 0, reason: 'XISF signature is absent' })
      const hinted = resourceHasHint(
        context.primary,
        xisfReaderDescriptor.extensions,
        xisfReaderDescriptor.mediaTypes,
      )
      return Object.freeze({ confidence: hinted ? 1 : 0.99, reason: 'XISF 1.0 signature matches' })
    },
    async open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument> {
      const { primary, signal } = context
      const { images, headerEnd, metadata } = await header(primary.source, signal)
      const opened = new Map<string, ScientificDataset>()
      const summaries = []
      for (const [index, element] of images.entries()) {
        throwIfAborted(signal)
        const id = `image-${index}`
        const dataset = imageDataset(primary.source, element, headerEnd, maxBlockBytes)
        const identity = await createScientificDatasetIdentity({
          reader: xisfReaderDescriptor,
          datasetId: id,
          resources: [primary],
        })
        opened.set(id, identifyScientificDataset(dataset, identity))
        summaries.push(
          Object.freeze({
            id,
            name: element.attributes.id || `Image ${index + 1}`,
            descriptor: dataset.descriptor,
            identity,
          }),
        )
      }
      throwIfAborted(signal)
      return Object.freeze({
        reader: Object.freeze({
          id: xisfReaderDescriptor.id,
          version: xisfReaderDescriptor.version,
        }),
        format: xisfReaderDescriptor.format,
        metadata,
        datasets: Object.freeze(summaries),
        async openDataset(id: string, options?: Readonly<AbortOptions>) {
          throwIfAborted(options?.signal ?? signal)
          const dataset = opened.get(id)
          if (!dataset) throw invalidInput(`Unknown XISF dataset ${id}`)
          return dataset
        },
      })
    },
  })
}
export const xisfReader = createXisfReader()

export interface XisfPropertyReadOptions extends AbortOptions, ImageLimitOptions {
  readonly id: string
  /** Zero-based image. Omit to select file-level metadata. */
  readonly image?: number
  /** Maximum stored or decoded bytes for a selected property, default 16 MiB. */
  readonly maxPropertyBytes?: number
}

export interface XisfPropertyValue {
  readonly id: string
  readonly type: string
  /** Literal text for scalar properties. Matrices are in row-major order. */
  readonly value: string | NumericArray
  readonly shape?: readonly number[]
}

const propertyTypes = new Map<
  string,
  { new (count: number): NumericArray; readonly BYTES_PER_ELEMENT: number }
>([
  ['I8', Int8Array],
  ['UI8', Uint8Array],
  ['I16', Int16Array],
  ['UI16', Uint16Array],
  ['I32', Int32Array],
  ['UI32', Uint32Array],
  ['I64', BigInt64Array],
  ['UI64', BigUint64Array],
  ['F32', Float32Array],
  ['F64', Float64Array],
])
const arrayAliases = new Map<string, string>([
  ['ByteArray', 'UI8Vector'],
  ['ByteMatrix', 'UI8Matrix'],
  ['IVector', 'I32Vector'],
  ['IMatrix', 'I32Matrix'],
  ['UIVector', 'UI32Vector'],
  ['UIMatrix', 'UI32Matrix'],
  ['Vector', 'F64Vector'],
  ['Matrix', 'F64Matrix'],
])

/** Read one XISF property on demand, without opening or decoding any image attachment. */
export const readXisfProperty = async (
  input: ImageInput,
  options: XisfPropertyReadOptions,
): Promise<XisfPropertyValue> => {
  const { id, image, signal, maxPropertyBytes = 16 * 1024 * 1024 } = options
  throwIfAborted(signal)
  if (
    !Number.isSafeInteger(maxPropertyBytes) ||
    maxPropertyBytes < 1 ||
    maxPropertyBytes > 0x7fff_ffff
  )
    throw invalidInput('Invalid XISF maxPropertyBytes')
  if (
    typeof id !== 'string' ||
    !id ||
    (image !== undefined && (!Number.isSafeInteger(image) || image < 0))
  )
    throw invalidInput('Invalid XISF property selection')
  const limits = resolveLimits(options)
  const maximum = Math.min(limits.maxDecodedBytes, maxPropertyBytes)
  const source = await createImageSource(input, limits, { ...options, buffering: 'none' })
  const { root, images, headerEnd } = await header(source, signal)
  const owner = image === undefined ? xmlChildren(root, 'Metadata') : [images[image]]
  const matches = owner
    .flatMap((item) => (item ? xmlChildren(item, 'Property') : []))
    .filter((p) => p.attributes.id === id)
  const match = matches[0]
  if (matches.length !== 1 || !match) throw invalidInput('Missing or ambiguous XISF property')
  const { attributes } = match
  const type = attributes.type
  if (!type) throw invalidInput('Missing XISF property type')
  const array = /^(I\d+|UI\d+|F\d+)(Matrix|Vector)$/u.exec(arrayAliases.get(type) ?? type)
  if (!attributes.location) {
    if (array || match.children.length)
      throw unsupportedOperation('Unsupported XISF property representation')
    const value = attributes.value ?? match.text
    if (value.length > maximum || new TextEncoder().encode(value).length > maximum)
      throw limitExceeded('XISF property exceeds maxPropertyBytes')
    return { id, type, value }
  }
  const Samples = propertyTypes.get(array?.[1] ?? '')
  if (!Samples && type !== 'String')
    throw unsupportedOperation('Unsupported XISF property data type')
  const shape = Samples
    ? array?.[2] === 'Matrix'
      ? [xisfLength(attributes.rows, 'rows'), xisfLength(attributes.columns, 'columns')]
      : [xisfLength(attributes.length, 'length')]
    : []
  const count = shape.reduce((n, d) => n * d, 1)
  const size = Samples?.BYTES_PER_ELEMENT ?? 1
  if (count * size > maximum) throw limitExceeded('XISF property exceeds maxPropertyBytes')
  const block = parseXisfBlock(
    match,
    headerEnd,
    source.size,
    Samples ? count * size : undefined,
    size,
    maximum,
  )
  if (block.decoded > maximum) throw limitExceeded('XISF property exceeds maxPropertyBytes')
  const raw =
    (await loadXisfBlock(source, block, signal)) ??
    (await readExactly(source, block.offset, block.encoded, options))
  throwIfAborted(signal)
  if (!Samples) {
    try {
      return { id, type, value: new TextDecoder('utf-8', { fatal: true }).decode(raw) }
    } catch {
      throw invalidInput('Invalid XISF UTF-8 property')
    }
  }
  const value = new Samples(count)
  copySamples(raw, 0, raw.length, new Uint8Array(value.buffer), 0, size, block, nativeLittleEndian)
  return { id, type, value, shape }
}
