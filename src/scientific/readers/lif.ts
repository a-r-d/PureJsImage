import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChild, xmlChildren } from '../../xml.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { checkExtent, indexAxis, microscopyLimits, uint64, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const lifReaderDescriptor = Object.freeze({
  id: 'purejsimage/lif',
  version: '1.0.0',
  format: 'Leica LIF',
  extensions: Object.freeze(['lif']),
  mediaTypes: Object.freeze(['application/x-leica-lif']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})
const signature = (bytes: Uint8Array) =>
  bytes.length >= 13 && viewOf(bytes).getUint32(0, true) === 112 && bytes[8] === 42
const decode = (bytes: Uint8Array) => new TextDecoder('utf-16le').decode(bytes)
const integer = (node: XmlElement, key: string) => {
  const value = Number(node.attributes[key])
  if (!node.attributes[key]?.trim() || !Number.isSafeInteger(value) || value < 0)
    throw invalidInput(`Invalid LIF ${key}`)
  return value
}
const imageElements = function* (root: XmlElement): Generator<XmlElement> {
  for (const child of root.children) {
    if (child.name === 'Element' && xmlChild(child, 'Memory')) yield child
    yield* imageElements(child)
  }
}

const sampleType = (node: XmlElement, bits: number): RasterSampleType => {
  const type = integer(node, 'DataType')
  if (Number(node.attributes.BitInc ?? 0) !== 0)
    throw unsupportedOperation('Bit-packed LIF channels are unsupported')
  if (type === 0 && bits > 0) {
    if (bits <= 8) return 'uint8'
    if (bits <= 16) return 'uint16'
    if (bits === 32) return 'uint32'
  }
  if (type === 1 && bits === 32) return 'float32'
  if (type === 1 && bits === 64) return 'float64'
  throw unsupportedOperation('Unsupported LIF channel data type or resolution')
}

const channelInfo = (node: XmlElement, index: number) => {
  const bits = integer(node, 'Resolution')
  const type = sampleType(node, bits)
  const properties = xmlChildren(node, 'ChannelProperty')
  const property = (key: string) => properties.find((p) => xmlChild(p, 'Key')?.text.trim() === key)
  const dye = property('DyeName')
  const detector = property('DetectorName')
  const name =
    node.attributes.NameOfMeasuredQuantity?.trim() ||
    (dye && xmlChild(dye, 'Value')?.text.trim()) ||
    (detector && xmlChild(detector, 'Value')?.text.trim()) ||
    node.attributes.LUTName?.trim() ||
    `Channel ${index}`
  const unit = node.attributes.Unit?.trim()
  return {
    index,
    offset: integer(node, 'BytesInc'),
    bits,
    type,
    bytes: rasterSampleBytes(type),
    name,
    ...(unit ? { unit } : {}),
  }
}
type Channel = ReturnType<typeof channelInfo>

// Validate from the innermost stride out. Channels that share a pixel, row
// or plane must fit within a single stride before that group repeats. Sorting
// is only for this check. Reads preserve the original XML channel order.
const checkLayout = (
  channels: readonly Channel[],
  axes: readonly ScientificAxisDescriptor[],
  strides: readonly number[],
  size: number,
) => {
  if (!channels.length) throw invalidInput('LIF image has no channels')
  let ranges = channels
    .map(({ offset, bytes }) => ({ start: offset, end: offset + bytes }))
    .sort((a, b) => a.start - b.start)
  let previousEnd = 0
  for (const range of ranges) {
    if (range.start < previousEnd) throw invalidInput('Overlapping LIF channels')
    previousEnd = range.end
  }
  const dimensions = axes
    .map((axis, i) => ({ length: axis.length, stride: strides[i] ?? 0 }))
    .sort((a, b) => a.stride - b.stride)
  for (const { length, stride } of dimensions) {
    if (length === 0) throw invalidInput('Empty LIF dimension')
    if (length === 1) continue
    const distance = (length - 1) * stride
    const expanded: typeof ranges = []
    for (const { start, end } of ranges) {
      const last = expanded.at(-1)
      if (last && start < last.end) {
        if (end - last.start > stride) throw invalidInput('Overlapping LIF channels')
        last.end = end + distance
      } else {
        if (end - start > stride) throw invalidInput('Overlapping LIF dimensions')
        expanded.push({ start, end: end + distance })
      }
    }
    ranges = expanded
  }
  for (const { start, end } of ranges) checkExtent(start, end - start, size)
}

const lifDataset = (
  source: ImageSource,
  offset: number,
  dimensions: readonly ScientificAxisDescriptor[],
  strides: readonly number[],
  channels: readonly Channel[],
): ScientificDataset => {
  const first = channels[0]
  if (!first) throw invalidInput('LIF image has no channels')
  const { bytes, type } = first
  const axes = [...dimensions]
  if (channels.length > 1)
    axes.push({
      ...indexAxis('channel', channels.length, 'channel'),
      entries: channels.map(({ name, unit, index }) => ({
        id: String(index),
        name,
        ...(unit ? { unit } : {}),
      })),
    })
  const metadata = {
    ...(channels.every((c) => c.bits === first.bits) ? { bits: first.bits } : {}),
    channels: channels.map(({ index, name, bits, offset, unit }) => ({
      index,
      name,
      bits,
      offset,
      ...(unit ? { unit } : {}),
    })),
  }
  const components = [{ id: 'value', kind: 'intensity' as const }]
  const channelStep = (channels[1]?.offset ?? first.offset) - first.offset
  if (
    strides.every((s) => s % bytes === 0) &&
    channelStep % bytes === 0 &&
    channels.every((c, i) => c.offset === first.offset + i * channelStep)
  ) {
    const axisStrides = strides.map((stride) => stride / bytes)
    if (channels.length > 1) axisStrides.push(channelStep / bytes)
    return createContiguousArrayDataset({
      source,
      dataOffset: offset + first.offset,
      sourceSampleType: type,
      sourceLittleEndian: true,
      axes,
      axisStrides,
      components,
      metadata,
      limits: microscopyLimits,
    })
  }

  // Some cameras pad rows or interleave channels with different sample sizes.
  // Address these layouts in bytes and gather only the requested XY window.
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: type,
    components,
    metadata,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const format = { sampleType: type, channels: 1, planar: false }
  const dx = strides[0] ?? 0
  const dy = strides[1] ?? 0
  return {
    descriptor,
    async *readPlane(request) {
      const { x, y, width, height, fixedIndices, signal } = normalizeScientificPlaneReadRequest(
        descriptor,
        request,
      )
      let start = offset + x * dx + y * dy
      let channel = first
      for (const fixed of fixedIndices) {
        if (fixed.axisId === 'channel') {
          const selected = channels[fixed.index]
          if (!selected) throw invalidInput('Missing LIF channel')
          channel = selected
        } else {
          const axis = dimensions.findIndex((a) => a.id === fixed.axisId)
          start += fixed.index * (strides[axis] ?? 0)
        }
      }
      start += channel.offset
      const stride = bytes * width
      const span = (width - 1) * dx + bytes
      const { maxRegionBytes, maxReadOperations, rowsPerBlock } = microscopyLimits
      if (span > maxRegionBytes || stride > maxRegionBytes || height > maxReadOperations)
        throw limitExceeded('LIF selection exceeds read limits')
      const rows = Math.min(rowsPerBlock, Math.floor(maxRegionBytes / stride))
      const options = signal ? { signal } : {}
      for (let row = 0; row < height; row += rows) {
        const count = Math.min(rows, height - row)
        const data = new Uint8Array(stride * count)
        let target = 0
        for (let line = 0; line < count; line++) {
          throwIfAborted(signal)
          const input = await readExactly(source, start + (row + line) * dy, span, options)
          for (let pixel = 0; pixel < width; pixel++) {
            const end = pixel * dx + bytes
            for (let k = 1; k <= bytes; k++) data[target++] = input[end - k] ?? 0
          }
        }
        yield { x, y: y + row, width, height: count, stride, format, data }
      }
    },
  }
}

export const lifReader: ScientificReader = Object.freeze({
  descriptor: lifReaderDescriptor,
  matchesHeader: signature,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, 64, context)
    return {
      confidence:
        signature(bytes) && decode(bytes.subarray(13)).startsWith('<LMSDataContainerHeader')
          ? 1
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const source = context.primary.source
    const header = await readExactly(source, 0, 13, context)
    if (!signature(header)) throw invalidInput('Missing LIF header')
    const length = viewOf(header).getUint32(9, true) * 2
    if (length > 16777216) throw limitExceeded('LIF XML exceeds 16 MiB')
    if (viewOf(header).getUint32(4, true) !== length + 5)
      throw invalidInput('Invalid LIF XML length')
    const root = parseXmlDocument(decode(await readExactly(source, 13, length, context)), {
      maxCharacters: 8388608,
      maxElements: 100000,
    })
    if (
      root.name !== 'LMSDataContainerHeader' ||
      !['1', '2'].includes(root.attributes.Version ?? '')
    )
      throw unsupportedOperation('Unsupported LIF container version')
    const wide = root.attributes.Version === '2'
    const blocks = new Map<string, { offset: number; size: number }>()
    let position = 13 + length
    while (position < source.size) {
      if (blocks.size >= 16384) throw limitExceeded('Too many LIF memory blocks')
      const fields = await readExactly(source, position, wide ? 22 : 18, context)
      const view = viewOf(fields)
      if (!signature(fields) || fields[fields.length - 5] !== 42)
        throw invalidInput('Invalid LIF memory block')
      const size = wide ? uint64(view, 9) : view.getUint32(9, true)
      const bytes = view.getUint32(fields.length - 4, true) * 2
      if (bytes > 4096 || view.getUint32(4, true) !== bytes + fields.length - 8)
        throw invalidInput('Invalid LIF memory block name')
      const id = decode(await readExactly(source, position + fields.length, bytes, context))
      if (!id || blocks.has(id)) throw invalidInput('Invalid or duplicate LIF memory identifier')
      const offset = position + fields.length + bytes
      checkExtent(offset, size, source.size)
      blocks.set(id, { offset, size })
      position = offset + size
    }
    const arrays = []
    for (const element of imageElements(root)) {
      const data = xmlChild(element, 'Data')
      const image = data && xmlChild(data, 'Image')
      if (!image) continue
      const description = xmlChild(image, 'ImageDescription')
      const dims = description && xmlChild(description, 'Dimensions')
      const channels = description && xmlChild(description, 'Channels')
      const memory = xmlChild(element, 'Memory')
      const id = memory?.attributes.MemoryBlockID
      const block = id && blocks.get(id)
      if (!dims || !channels || !block || !memory || !id || integer(memory, 'Size') !== block.size)
        throw invalidInput('Missing or inconsistent LIF image memory')
      const channelNodes = xmlChildren(channels, 'ChannelDescription')
      if (channelNodes.length > 4096) throw limitExceeded('Too many LIF channels')
      const channelList = channelNodes.map(channelInfo)
      const axes: ScientificAxisDescriptor[] = []
      const strides: number[] = []
      const dimensions = [...xmlChildren(dims, 'DimensionDescription')].sort(
        (a, b) => integer(a, 'DimID') - integer(b, 'DimID'),
      )
      if (dimensions.length > 32) throw limitExceeded('Too many LIF dimensions')
      for (const dimension of dimensions) {
        const code = integer(dimension, 'DimID')
        const name =
          code === 1
            ? 'x'
            : code === 2
              ? 'y'
              : code === 3
                ? 'z'
                : code === 4
                  ? 'time'
                  : `dim${code}`
        const axis = indexAxis(
          name,
          integer(dimension, 'NumberOfElements'),
          code <= 3 ? 'space' : code === 4 ? 'time' : 'index',
        )
        const step = Number(dimension.attributes.Length) / (axis.length - 1)
        const origin = Number(dimension.attributes.Origin)
        const unit = dimension.attributes.Unit
        if (Number(dimension.attributes.BitInc ?? 0) !== 0)
          throw unsupportedOperation('Bit-packed LIF dimensions are unsupported')
        axes.push(
          unit && Number.isFinite(step) && step !== 0 && Number.isFinite(origin)
            ? {
                ...axis,
                unit,
                coordinates: { type: 'linear', origin, step },
                calibration: {
                  kind: 'embedded',
                  resourceId: context.primary.id,
                  locator: `${id}/DimID=${code}`,
                },
              }
            : axis,
        )
        strides.push(integer(dimension, 'BytesInc'))
      }
      if (axes[0]?.id !== 'x' || axes[1]?.id !== 'y')
        throw unsupportedOperation('LIF requires XY images')
      checkLayout(channelList, axes, strides, block.size)
      const name = element.attributes.Name || id
      if (channelList.every((c) => c.type === channelList[0]?.type)) {
        const dataset = lifDataset(source, block.offset, axes, strides, channelList)
        arrays.push({ id, name, dataset })
      } else {
        // A ScientificDataset has exactly one sample type. Keep each detector's native precision.
        for (const channel of channelList) {
          const dataset = lifDataset(source, block.offset, axes, strides, [channel])
          arrays.push({
            id: `${id}/channel/${channel.index}`,
            name: `${name} / ${channel.name}`,
            dataset,
          })
        }
      }
    }
    if (!arrays.length) throw unsupportedOperation('No LIF images found')
    return arrayDocument(context, lifReaderDescriptor, arrays)
  },
})
