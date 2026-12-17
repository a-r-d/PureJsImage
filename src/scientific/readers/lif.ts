import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChild, xmlChildren } from '../../xml.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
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
  if (!Number.isSafeInteger(value) || value < 0) throw invalidInput(`Invalid LIF ${key}`)
  return value
}
const imageElements = function* (root: XmlElement): Generator<XmlElement> {
  for (const child of root.children) {
    if (child.name === 'Element' && xmlChild(child, 'Memory')) yield child
    yield* imageElements(child)
  }
}

export const lifReader: ScientificReader = Object.freeze({
  descriptor: lifReaderDescriptor,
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
      const channelList = xmlChildren(channels, 'ChannelDescription')
      const first = channelList[0]
      if (!first) throw invalidInput('LIF image has no channels')
      const bits = integer(first, 'Resolution')
      if (
        bits < 1 ||
        bits > 16 ||
        channelList.some(
          (c) =>
            integer(c, 'Resolution') !== bits ||
            integer(c, 'DataType') !== 0 ||
            Number(c.attributes.BitInc ?? 0) !== 0,
        )
      )
        throw unsupportedOperation('LIF requires uniform unsigned byte-aligned channels')
      const bytes = bits <= 8 ? 1 : 2
      const axes: ScientificAxisDescriptor[] = []
      const strides: number[] = []
      const dimensions = [...xmlChildren(dims, 'DimensionDescription')].sort(
        (a, b) => integer(a, 'DimID') - integer(b, 'DimID'),
      )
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
        strides.push(integer(dimension, 'BytesInc') / bytes)
      }
      if (axes[0]?.id !== 'x' || axes[1]?.id !== 'y')
        throw unsupportedOperation('LIF requires XY images')
      const base = integer(first, 'BytesInc')
      if (channelList.length > 1) {
        const step = integer(channelList[1] ?? first, 'BytesInc') - base
        if (step <= 0 || channelList.some((c, i) => integer(c, 'BytesInc') !== base + step * i))
          throw unsupportedOperation('Nonuniform LIF channel offsets')
        axes.push(indexAxis('channel', channelList.length, 'channel'))
        strides.push(step / bytes)
      }
      let extent = bytes
      for (const { axis, stride } of axes
        .map((axis, i) => ({ axis, stride: (strides[i] ?? 0) * bytes }))
        .sort((a, b) => a.stride - b.stride)) {
        if (axis.length > 1 && stride < extent) throw invalidInput('Overlapping LIF dimensions')
        extent += (axis.length - 1) * stride
      }
      checkExtent(base, extent, block.size)
      const dataset = createContiguousArrayDataset({
        source,
        dataOffset: block.offset + base,
        sourceSampleType: bytes === 1 ? 'uint8' : 'uint16',
        sourceLittleEndian: true,
        axes,
        axisStrides: strides,
        components: [{ id: 'value', kind: 'intensity' }],
        metadata: { bits },
        limits: microscopyLimits,
      })
      arrays.push({ id, name: element.attributes.Name ?? id, dataset })
    }
    if (!arrays.length) throw unsupportedOperation('No LIF images found')
    return arrayDocument(context, lifReaderDescriptor, arrays)
  },
})
