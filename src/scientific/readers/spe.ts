import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChildren, xmlLocalName } from '../../xml.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { cameraSequence } from '../formats/spe-sif.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const speReaderDescriptor = Object.freeze({
  id: 'purejsimage/spe',
  version: '1.0.0',
  format: 'Princeton Instruments SPE 3',
  extensions: Object.freeze(['spe']),
  mediaTypes: Object.freeze(['application/x-princeton-spe']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const firstPixel = 4100
const magic = 0x01234567
const footerLimit = 4_194_304

const footer = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  throwIfAborted(context.signal)
  const h = viewOf(await readExactly(source, 0, firstPixel, context))
  if (h.getUint32(2996, true) !== magic) throw invalidInput('Invalid SPE header signature')
  if (h.getFloat32(1992, true) !== 3)
    throw unsupportedOperation('Only SPE version 3.0 is supported')
  if (h.getUint16(4098, true) !== 0x5555) throw invalidInput('Invalid SPE header terminator')
  const offset = Number(h.getBigUint64(678, true))
  if (!Number.isSafeInteger(offset) || offset <= firstPixel || offset >= source.size)
    throw invalidInput('Invalid SPE XML footer offset')
  if (source.size - offset > footerLimit) throw limitExceeded('SPE XML exceeds 4 MiB')
  throwIfAborted(context.signal)
  const bytes = await readExactly(source, offset, source.size - offset, context)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw invalidInput('Invalid SPE XML encoding')
  }
  const root = parseXmlDocument(text, { maxCharacters: footerLimit, maxElements: 65536 })
  if (xmlLocalName(root.name) !== 'SpeFormat' || root.attributes.version !== '3.0')
    throw invalidInput('SPE XML root does not match version 3.0')
  return { root, offset }
}

const one = (parent: XmlElement, name: string) => {
  const nodes = xmlChildren(parent, name)
  if (nodes.length !== 1 || !nodes[0]) throw invalidInput(`Expected one SPE ${name}`)
  return nodes[0]
}

const integer = (node: XmlElement, name: string, allowZero = false) => {
  const raw = node.attributes[name]
  if (
    !raw ||
    !/^\d+$/u.test(raw) ||
    !Number.isSafeInteger(Number(raw)) ||
    (!allowZero && !Number(raw))
  )
    throw invalidInput(`Invalid SPE ${name}`)
  return Number(raw)
}

const calibrationTable = (root: XmlElement) => {
  const table = new Map<string, XmlElement>()
  const nodes = xmlChildren(root, 'Calibrations')
  if (nodes.length > 1) throw invalidInput('Duplicate SPE calibration table')
  for (const entry of nodes[0]?.children ?? []) {
    const id = entry.attributes.id
    if (!id || table.has(id)) throw invalidInput('Missing or duplicate SPE calibration id')
    table.set(id, entry)
  }
  return table
}

const references = (node: XmlElement, table: ReadonlyMap<string, XmlElement>) => {
  const result = new Map<string, XmlElement>()
  const list = node.attributes.calibrations
  if (!list) return result
  for (const token of list.split(',')) {
    const item = table.get(token.trim())
    if (!item) throw invalidInput('Unknown SPE calibration id')
    const name = xmlLocalName(item.name)
    if (result.has(name)) throw unsupportedOperation('Ambiguous SPE calibration references')
    if ((item.attributes.orientation ?? 'Normal') !== 'Normal')
      throw unsupportedOperation('Only normal SPE calibration orientation is supported')
    result.set(name, item)
  }
  return result
}

const wavelengthMapping = (node: XmlElement) => {
  const list = one(node, 'Wavelength')
  const unit = list.attributes.unit ?? node.attributes.unit
  if (unit !== undefined && !/^(?:nm|nanometers)$/iu.test(unit))
    throw unsupportedOperation('SPE wavelength mapping requires nanometers')
  const raw = list.text.trim()
  if (!raw || list.children.length) throw invalidInput('Invalid SPE wavelength list')
  if (raw.length > 2_097_152) throw limitExceeded('SPE wavelength list exceeds limits')
  const values: number[] = []
  let start = 0
  let increasing = true
  let decreasing = true
  let positive = true
  while (start <= raw.length) {
    if (values.length >= 65536) throw limitExceeded('SPE exceeds 65536 wavelengths')
    const end = raw.indexOf(',', start)
    const field = raw.slice(start, end < 0 ? undefined : end).trim()
    const value = Number(field)
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(field) || !Number.isFinite(value))
      throw invalidInput('Invalid SPE wavelength')
    const previous = values.at(-1)
    if (previous !== undefined) {
      if (value <= previous) increasing = false
      if (value >= previous) decreasing = false
    }
    if (value <= 0) positive = false
    values.push(value)
    if (end < 0) break
    start = end + 1
  }
  return { values, usable: positive && (increasing || decreasing), id: node.attributes.id }
}

interface Region {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly xBinning: number
  readonly yBinning: number
}

const sensorRegion = (
  mapping: XmlElement,
  info: XmlElement | undefined,
  width: number,
  height: number,
): Region => {
  const region = {
    x: integer(mapping, 'x', true),
    y: integer(mapping, 'y', true),
    width: integer(mapping, 'width'),
    height: integer(mapping, 'height'),
    xBinning: integer(mapping, 'xBinning'),
    yBinning: integer(mapping, 'yBinning'),
  }
  if (
    region.width !== width * region.xBinning ||
    region.height !== height * region.yBinning ||
    !Number.isSafeInteger(region.x + region.width) ||
    !Number.isSafeInteger(region.y + region.height) ||
    (info &&
      (region.x + region.width > integer(info, 'width') ||
        region.y + region.height > integer(info, 'height')))
  )
    throw invalidInput('SPE sensor region or binning disagrees with its dimensions')
  return region
}

const sensorAxis = (
  id: 'x' | 'y',
  length: number,
  resourceId: string,
  region?: Region,
): ScientificAxisDescriptor => {
  if (!region) return indexAxis(id, length, 'space')
  const step = id === 'x' ? region.xBinning : region.yBinning
  return {
    id,
    kind: 'space',
    length,
    unit: 'pixel',
    coordinates: { type: 'linear', origin: region[id] + (step - 1) / 2, step },
    calibration: {
      kind: 'derived',
      resourceId,
      locator: 'Calibrations/SensorMapping',
      formula: 'offset + index * binning + (binning - 1) / 2',
    },
  }
}

const horizontalAxis = (
  resourceId: string,
  width: number,
  region: Region | undefined,
  wavelengths: ReturnType<typeof wavelengthMapping> | undefined,
) => {
  const spatial = sensorAxis('x', width, resourceId, region)
  if (!wavelengths) return { axis: spatial }
  const offset = region?.x ?? 0
  const binning = region?.xBinning ?? 1
  if (
    offset + width * binning > wavelengths.values.length ||
    (!region && width !== wavelengths.values.length)
  )
    throw invalidInput('SPE wavelength mapping does not cover the region')
  const values: number[] = []
  for (let i = 0; i < width; i++) {
    let sum = 0
    for (let j = 0; j < binning; j++)
      sum += wavelengths.values[offset + i * binning + j] ?? Number.NaN
    if (!Number.isFinite(sum)) throw invalidInput('Invalid SPE wavelength bin')
    values.push(sum / binning)
  }
  // Zero-order acquisitions can carry an XML list spanning negative
  // wavelengths. Retain the reported centers without labeling a physical axis.
  if (!wavelengths.usable) return { axis: spatial, unverifiedWavelengths: values }
  const locator = `Calibrations/WavelengthMapping/${wavelengths.id}`
  const axis: ScientificAxisDescriptor = {
    id: 'x',
    name: 'Wavelength',
    kind: 'spectral',
    unit: 'nm',
    length: width,
    coordinates: { type: 'lookup', values },
    calibration:
      binning === 1
        ? { kind: 'embedded', resourceId, locator }
        : {
            kind: 'derived',
            resourceId,
            locator,
            formula: 'mean of contributing detector wavelength centers',
          },
  }
  return { axis }
}

export const speReader: ScientificReader = Object.freeze({
  descriptor: speReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    if (
      source.size <= firstPixel ||
      viewOf(await readExactly(source, 1992, 4, context)).getFloat32(0, true) !== 3
    )
      return { confidence: 0 }
    return {
      confidence:
        viewOf(await readExactly(source, 2996, 4, context)).getUint32(0, true) === magic ? 1 : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id: resourceId } = context.primary
    const { root, offset } = await footer(context)
    const frame = one(one(root, 'DataFormat'), 'DataBlock')
    const frames = integer(frame, 'count')
    const frameSize = integer(frame, 'size')
    const frameStride = integer(frame, 'stride')
    const pixel = frame.attributes.pixelFormat
    const type =
      pixel === 'MonochromeUnsigned16'
        ? 'uint16'
        : pixel === 'MonochromeFloating32'
          ? 'float32'
          : undefined
    if (frame.attributes.type !== 'Frame' || !type || frame.attributes.compression)
      throw unsupportedOperation('SPE requires uncompressed uint16 or float32 frames')
    if (frameStride < frameSize || frameStride * frames !== offset - firstPixel)
      throw invalidInput('SPE frame stride or count disagrees with XML offset')
    const regions = xmlChildren(frame, 'DataBlock')
    if (!regions.length || regions.length !== frame.children.length)
      throw unsupportedOperation('SPE requires rectangular regions')
    if (regions.length > 256) throw limitExceeded('SPE exceeds 256 regions')
    const table = calibrationTable(root)
    const common = references(frame, table)
    const wave = common.get('WavelengthMapping')
    const wavelengths = wave ? wavelengthMapping(wave) : undefined
    const datasets = []
    let position = 0
    let channels = 0
    for (const [index, block] of regions.entries()) {
      throwIfAborted(context.signal)
      if (
        block.attributes.type !== 'Region' ||
        integer(block, 'count') !== 1 ||
        block.children.length ||
        (block.attributes.pixelFormat ?? pixel) !== pixel ||
        block.attributes.compression
      )
        throw unsupportedOperation('SPE requires one packed array per region')
      const width = integer(block, 'width')
      const height = integer(block, 'height')
      const size = integer(block, 'size')
      if (
        size !== width * height * rasterSampleBytes(type) ||
        integer(block, 'stride') !== size ||
        size > frameSize - position
      )
        throw invalidInput('Inconsistent SPE region extent')
      const refs = references(block, table)
      if (refs.has('WavelengthMapping') || common.has('SensorMapping'))
        throw unsupportedOperation('SPE expects a frame wavelength map and region sensor mappings')
      const mapping = refs.get('SensorMapping')
      const sensor = refs.get('SensorInformation')
      if (
        mapping &&
        sensor &&
        wavelengths &&
        integer(sensor, 'width') !== wavelengths.values.length
      )
        throw invalidInput('SPE wavelength mapping does not cover the full sensor')
      const region = mapping ? sensorRegion(mapping, sensor, width, height) : undefined
      channels += width
      if (channels > 1_048_576) throw limitExceeded('SPE region coordinate count exceeds limits')
      const { axis, unverifiedWavelengths } = horizontalAxis(resourceId, width, region, wavelengths)
      const dataset = cameraSequence({
        source,
        dataOffset: firstPixel + position,
        frameStride,
        frames,
        sampleType: type,
        x: axis,
        y: sensorAxis('y', height, resourceId, region),
        metadata: {
          spe: {
            index,
            frameStride,
            frameSize,
            regionOffset: position,
            ...(region ? { sensor: { ...region } } : {}),
            ...(unverifiedWavelengths ? { unverifiedWavelengths } : {}),
          },
        },
      })
      datasets.push({ id: `roi/${index}`, name: `Region ${index + 1}`, dataset })
      position += size
    }
    if (position !== frameSize) throw invalidInput('SPE regions do not fill the frame')
    return arrayDocument(context, speReaderDescriptor, datasets, {
      frames,
      frameStride,
      frameSize,
      footerOffset: offset,
    })
  },
})
