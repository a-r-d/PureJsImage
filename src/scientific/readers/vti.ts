import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import { type XmlElement, xmlChildren } from '../../xml.ts'
import type { ScientificAxisDescriptor, ScientificDataset } from '../dataset.ts'
import { readVtiXml, vtiBinary, vtiSpans } from '../formats/vti.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { xmlRootPrefix } from '../../xml-prefix.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const vtiReaderDescriptor = Object.freeze({
  id: 'purejsimage/vti',
  version: '1.0.0',
  format: 'VTK XML ImageData',
  extensions: Object.freeze(['vti']),
  mediaTypes: Object.freeze(['application/x-vtk-image-data']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xyz' }),
})

const sampleTypes = new Map<string, RasterSampleType>([
  ['Int8', 'int8'],
  ['UInt8', 'uint8'],
  ['Int16', 'int16'],
  ['UInt16', 'uint16'],
  ['Int32', 'int32'],
  ['UInt32', 'uint32'],
  ['Int64', 'int64'],
  ['UInt64', 'uint64'],
  ['Float32', 'float32'],
  ['Float64', 'float64'],
])

const single = (parent: XmlElement, name: string) => {
  const children = xmlChildren(parent, name)
  if (children.length > 1) throw unsupportedOperation(`Multiple VTI ${name} elements`)
  return children[0]
}

const fields = (value: string | undefined, count: number) => {
  if (!value || value.length > 1024) throw invalidInput('Missing or oversized VTI geometry')
  const parts = value.trim().split(/\s+/u)
  if (parts.length !== count || !parts.every((part) => Number.isFinite(Number(part))))
    throw invalidInput('Invalid VTI geometry')
  return parts.map(Number)
}

const geometry = (root: XmlElement, resourceId: string) => {
  const image = single(root, 'ImageData')
  const piece = image && single(image, 'Piece')
  if (!image || !piece) throw invalidInput('Missing VTI image piece')
  const { WholeExtent, Origin, Spacing, Direction } = image.attributes
  const extent = fields(WholeExtent, 6)
  const local = fields(piece.attributes.Extent, 6)
  if (!extent.every(Number.isSafeInteger)) throw invalidInput('Invalid VTI extent')
  if (extent.some((n, i) => n !== local[i]))
    throw unsupportedOperation('Partial VTI pieces are unsupported')
  const origin = fields(Origin ?? '0 0 0', 3)
  const spacing = fields(Spacing ?? '1 1 1', 3)
  const direction = fields(Direction ?? '1 0 0 0 1 0 0 0 1', 9)
  if (spacing.includes(0)) throw invalidInput('VTI spacing cannot be zero')
  if (direction.some((n, i) => (i % 4 === 0 ? Math.abs(n) !== 1 : n !== 0)))
    throw unsupportedOperation('VTI requires axis-aligned directions')
  const axes = (cell: boolean): ScientificAxisDescriptor[] =>
    ['x', 'y', 'z'].map((id, i) => {
      const min = extent[2 * i] ?? 0
      const intervals = (extent[2 * i + 1] ?? 0) - min
      if (intervals < 0 || !Number.isSafeInteger(intervals + 1))
        throw invalidInput('Invalid VTI extent')
      // VTK gives a flat dimension one cell exactly on the point coordinate.
      const centered = cell && intervals > 0
      const length = centered ? intervals : intervals + 1
      const step = (spacing[i] ?? 1) * (direction[4 * i] ?? 1)
      const start = (origin[i] ?? 0) + step * (min + (centered ? 0.5 : 0))
      return {
        id,
        name: id,
        kind: 'space',
        length,
        coordinates: { type: 'linear', origin: start, step },
        calibration: {
          kind: 'derived',
          resourceId,
          locator: 'ImageData.WholeExtent, Origin, Spacing, Direction',
          formula: centered
            ? 'Origin + Direction * Spacing * (minimum + index + 0.5)'
            : 'Origin + Direction * Spacing * (minimum + index)',
        },
      }
    })
  return { piece, axes, metadata: { extent, origin, spacing, direction } }
}

const asciiSource = (text: string, type: RasterSampleType, count: number) => {
  // Each token needs at least one digit and a separator. Check the declared
  // size before allocating, then stream tokens without creating a string array.
  if (count * 2 - 1 > text.length) throw invalidInput('Truncated VTI ASCII array')
  const stride = rasterSampleBytes(type)
  const bytes = new Uint8Array(stride * count)
  const view = new DataView(bytes.buffer)
  const signed = type.startsWith('int')
  let position = 0
  for (const [token] of text.matchAll(/\S+/gu)) {
    if (position >= bytes.length || token.length > 128)
      throw invalidInput('Invalid VTI ASCII array')
    if (type === 'float32' || type === 'float64') {
      const value = Number(token)
      if (Number.isNaN(value) && !/^nan$/iu.test(token)) throw invalidInput('Invalid VTI float')
      if (type === 'float32') view.setFloat32(position, value)
      else view.setFloat64(position, value)
    } else {
      if (!/^[+-]?\d+$/u.test(token)) throw invalidInput('Invalid VTI integer')
      if (stride === 8) {
        const n = BigInt(token)
        if (n !== (signed ? BigInt.asIntN(64, n) : BigInt.asUintN(64, n)))
          throw invalidInput('VTI integer outside sample range')
        view.setBigUint64(position, n)
      } else {
        const n = Number(token)
        const lower = signed ? -(2 ** (8 * stride - 1)) : 0
        if (n < lower || n >= lower + 2 ** (8 * stride))
          throw invalidInput('VTI integer outside sample range')
        if (stride === 4) view.setUint32(position, n)
        else if (stride === 2) view.setUint16(position, n)
        else view.setUint8(position, n)
      }
    }
    position += stride
  }
  if (position !== bytes.length) throw invalidInput('Truncated VTI ASCII array')
  return new MemorySource(bytes)
}

const signature = (prefix: Uint8Array) =>
  /^<VTKFile(?=\s)[^<>]*\stype\s*=\s*["']ImageData["']/u.test(
    xmlRootPrefix(new TextDecoder().decode(prefix)),
  )

export const vtiReader: ScientificReader = Object.freeze({
  descriptor: vtiReaderDescriptor,
  matchesHeader: signature,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const prefix = await readExactly(source, 0, Math.min(512, source.size), context)
    return { confidence: signature(prefix) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id } = context.primary
    const { root, appended } = await readVtiXml(source, context)
    const { byte_order: order, header_type: header = 'UInt32', compressor } = root.attributes
    if (order !== 'LittleEndian' && order !== 'BigEndian')
      throw invalidInput('Invalid VTI byte order')
    if (header !== 'UInt32' && header !== 'UInt64')
      throw unsupportedOperation('Unknown VTI header type')
    if (compressor && compressor !== 'vtkZLibDataCompressor')
      throw unsupportedOperation('Unsupported VTI compressor')
    const { piece, axes, metadata } = geometry(root, id)
    const arrays = []
    for (const association of ['point', 'cell']) {
      const group = single(piece, association === 'point' ? 'PointData' : 'CellData')
      if (!group) continue
      for (const [index, array] of xmlChildren(group, 'DataArray').entries())
        arrays.push({ association, index, array })
    }
    const spans = vtiSpans(
      arrays.map(({ array }) => array),
      appended,
    )
    const entries = []
    const budget = { blocks: 262144 }
    for (const { association, index, array } of arrays) {
      const {
        Name,
        type,
        format = 'ascii',
        NumberOfComponents = '1',
        NumberOfTuples,
        TimeStep,
      } = array.attributes
      if (TimeStep !== undefined) throw unsupportedOperation('Temporal VTI arrays are unsupported')
      const components = Number(NumberOfComponents)
      if (!Number.isSafeInteger(components) || components < 1)
        throw invalidInput('Invalid VTI component count')
      if (components !== 1) continue
      const sampleType = sampleTypes.get(type ?? '')
      if (!sampleType) throw unsupportedOperation('Unknown VTI scalar type')
      const name = Name?.trim() || `array-${index}`
      const dimensions = axes(association === 'cell')
      const count = dimensions.reduce((n, axis) => n * axis.length, 1)
      const size = count * rasterSampleBytes(sampleType)
      if (!Number.isSafeInteger(size)) throw limitExceeded('VTI array exceeds safe integers')
      if (NumberOfTuples !== undefined && Number(NumberOfTuples) !== count)
        throw invalidInput('VTI tuple count differs from its extent')
      let open: () => ImageSource
      const little = order === 'LittleEndian' && format !== 'ascii'
      if (format === 'ascii') {
        const parsed = asciiSource(array.text, sampleType, count)
        open = () => parsed
      } else {
        const span = spans.get(array)
        if (!span) throw unsupportedOperation('Unsupported VTI array encoding')
        open = await vtiBinary(
          span,
          size,
          { little, word: header === 'UInt64' ? 8 : 4, compressed: Boolean(compressor) },
          budget,
          context,
        )
      }
      const create = () =>
        createContiguousArrayDataset({
          source: open(),
          dataOffset: 0,
          sourceSampleType: sampleType,
          sourceLittleEndian: little,
          axes: dimensions,
          components: [{ id: 'value', kind: 'scalar' }],
          limits: microscopyLimits,
          metadata: { association, name, format, ...metadata },
        })
      const dataset: ScientificDataset = {
        descriptor: create().descriptor,
        readPlane(request) {
          return create().readPlane(request)
        },
      }
      entries.push({ id: `${association}/${name}`, name, dataset })
    }
    if (!entries.length) throw unsupportedOperation('No scalar VTI point or cell arrays')
    return arrayDocument(context, vtiReaderDescriptor, entries, metadata)
  },
})
