import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChildren, xmlLocalName } from '../../xml.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext, ScientificResource } from '../reader.ts'

// A real 134 by 145 scan has over 30 MB of XML. Keep only its header,
// one batch of complete spectra and the external array index in memory.
const xmlLimit = 128 * 1024 * 1024
const fragmentLimit = 1024 * 1024
const batchSize = 128 * 1024
const spectrumLimit = 65536
const channelLimit = 1_000_000

export interface ImzmlArray {
  readonly offset: number
  readonly length: number
  readonly bytes: 4 | 8
  readonly unit: string | undefined
}
interface Spectrum {
  readonly mz: ImzmlArray
  readonly intensity: ImzmlArray
}
export interface ImzmlIndex {
  readonly mode: 'continuous' | 'processed'
  readonly uuid: string
  readonly width: number
  readonly height: number
  readonly axes: readonly ScientificAxisDescriptor[]
  readonly spectra: readonly Spectrum[]
}

type Groups = ReadonlyMap<string, XmlElement>
type Terms = ReadonlyMap<string, XmlElement>

const one = (parent: XmlElement, name: string) => {
  const children = xmlChildren(parent, name)
  const child = children[0]
  const count = parent.attributes.count
  if (!child || children.length !== 1 || (count !== undefined && count !== '1'))
    throw invalidInput(`Expected one imzML ${name}`)
  return child
}

// Only expand direct, bounded parameter groups. Never follow XML locations.
const terms = (node: XmlElement, groups: Groups): Terms => {
  const result = new Map<string, XmlElement>()
  const add = (term: XmlElement) => {
    const code = term.attributes.accession
    if (!code || result.has(code)) throw invalidInput('Missing or duplicate imzML accession')
    if (result.size >= 128) throw limitExceeded('Too many imzML parameters')
    result.set(code, term)
  }
  for (const ref of xmlChildren(node, 'referenceableParamGroupRef')) {
    const group = groups.get(ref.attributes.ref ?? '')
    if (!group) throw invalidInput('Unknown imzML parameter group')
    for (const child of xmlChildren(group, 'cvParam')) add(child)
  }
  for (const child of xmlChildren(node, 'cvParam')) add(child)
  return result
}

const positive = (value: string | undefined, label: string) => {
  const number = Number(value)
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1)
    throw invalidInput(`Invalid imzML ${label}`)
  return number
}
const field = (params: Terms, code: string) => positive(params.get(code)?.attributes.value, code)

const spatial = (
  id: 'x' | 'y',
  length: number,
  settings: Terms,
  resourceId: string,
): ScientificAxisDescriptor => {
  const locator = id === 'x' ? 'IMS:1000046' : 'IMS:1000047'
  const pixel = settings.get(locator)
  if (!pixel) return { id, length, kind: 'space', coordinates: { type: 'index' } }
  const value = pixel.attributes.value ?? ''
  const step = Number(value)
  if (
    !/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
    !Number.isFinite(step) ||
    step <= 0
  )
    throw invalidInput('Invalid imzML pixel size')
  if (pixel.attributes.unitAccession !== 'UO:0000017')
    throw unsupportedOperation('imzML pixel size must be in micrometers')
  return {
    id,
    length,
    kind: 'space',
    unit: 'µm',
    coordinates: { type: 'linear', origin: 0, step },
    calibration: {
      kind: 'derived',
      resourceId,
      locator,
      formula: `(position ${id} - 1) * pixel size ${id}`,
    },
  }
}

const header = (xml: string, resourceId: string) => {
  const root = parseXmlDocument(`${xml}</spectrumList></run></mzML>`, { maxElements: 32768 })
  if (root.name !== 'mzML') throw invalidInput('Expected imzML mzML element')
  const groups = new Map<string, XmlElement>()
  for (const list of xmlChildren(root, 'referenceableParamGroupList')) {
    for (const group of xmlChildren(list, 'referenceableParamGroup')) {
      const id = group.attributes.id
      if (!id || groups.has(id)) throw invalidInput('Missing or duplicate imzML group id')
      if (group.children.length > 128 || xmlChildren(group, 'referenceableParamGroupRef').length)
        throw unsupportedOperation('Unsupported imzML parameter group')
      groups.set(id, group)
    }
  }
  const content = terms(one(one(root, 'fileDescription'), 'fileContent'), groups)
  const continuous = content.has('IMS:1000030')
  if (continuous === content.has('IMS:1000031'))
    throw invalidInput('Declare exactly one imzML acquisition mode')
  const raw = content.get('IMS:1000080')?.attributes.value?.trim() ?? ''
  const uuid = raw.startsWith('{') && raw.endsWith('}') ? raw.slice(1, -1) : raw
  if (!/^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(uuid))
    throw invalidInput('Invalid imzML IBD UUID')
  const settings = terms(one(one(root, 'scanSettingsList'), 'scanSettings'), groups)
  const width = field(settings, 'IMS:1000042')
  const height = field(settings, 'IMS:1000043')
  const count = positive(one(one(root, 'run'), 'spectrumList').attributes.count, 'spectrum count')
  if (width * height > spectrumLimit) throw limitExceeded('imzML exceeds 65536 positions')
  if (width * height !== count)
    throw unsupportedOperation('imzML requires a complete rectangular scan')
  return {
    groups,
    continuous,
    uuid: uuid.replaceAll('-', '').toLowerCase(),
    width,
    height,
    axes: [spatial('x', width, settings, resourceId), spatial('y', height, settings, resourceId)],
  }
}

const arrayTerms = new Set([
  'MS:1000514',
  'MS:1000515', // m/z and intensity
  'MS:1000521',
  'MS:1000523',
  'MS:1000576', // float32, float64, uncompressed
  'IMS:1000101',
  'IMS:1000102',
  'IMS:1000103',
  'IMS:1000104', // external IBD storage
])
const array = (node: XmlElement, groups: Groups, size: number) => {
  const params = terms(node, groups)
  for (const key of params.keys()) {
    if (!arrayTerms.has(key)) throw unsupportedOperation(`Unsupported imzML array term ${key}`)
  }
  const mz = params.has('MS:1000514')
  const single = params.has('MS:1000521')
  if (mz === params.has('MS:1000515') || single === params.has('MS:1000523'))
    throw invalidInput('Ambiguous imzML array type')
  const external = params.get('IMS:1000101')?.attributes.value
  const binary = one(node, 'binary')
  if (
    (external !== 'true' && external !== '1') ||
    (node.attributes.encodedLength ?? '0') !== '0' ||
    binary.text.trim() ||
    binary.children.length
  )
    throw unsupportedOperation('imzML requires external arrays')
  const offset = field(params, 'IMS:1000102')
  const length = field(params, 'IMS:1000103')
  if (length > channelLimit) throw limitExceeded('imzML exceeds 1000000 channels per spectrum')
  const bytes: 4 | 8 = single ? 4 : 8
  // Some exporters omit MS:1000576. Still require the exact unpacked byte count.
  if (
    field(params, 'IMS:1000104') !== bytes * length ||
    (node.attributes.arrayLength !== undefined &&
      positive(node.attributes.arrayLength, 'arrayLength') !== length) ||
    offset < 16 ||
    offset > size - bytes * length
  )
    throw invalidInput('Invalid imzML IBD array extent')
  const attrs = params.get(mz ? 'MS:1000514' : 'MS:1000515')?.attributes
  if (mz && attrs?.unitAccession && attrs.unitAccession !== 'MS:1000040')
    throw unsupportedOperation('Expected an imzML mass-to-charge array')
  const unit = attrs?.unitAccession === 'MS:1000131' ? 'counts' : attrs?.unitName
  return { isMz: mz, bytes, offset, length, unit }
}

const spectrum = (node: XmlElement, groups: Groups, size: number): Spectrum => {
  const list = one(node, 'binaryDataArrayList')
  const arrays = xmlChildren(list, 'binaryDataArray')
  if (!arrays[0] || !arrays[1] || arrays.length !== 2 || list.attributes.count !== '2')
    throw unsupportedOperation('imzML requires two binary arrays')
  const a = array(arrays[0], groups, size)
  const b = array(arrays[1], groups, size)
  const declared = node.attributes.defaultArrayLength
  if (
    a.isMz === b.isMz ||
    a.length !== b.length ||
    (declared !== undefined &&
      declared !== '0' &&
      positive(declared, 'defaultArrayLength') !== a.length)
  )
    throw invalidInput('Expected paired imzML m/z and intensity arrays')
  return a.isMz ? { mz: a, intensity: b } : { mz: b, intensity: a }
}

const decodeXml = (bytes: Uint8Array) => {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 256))
  const encoding = /^<\?xml\s[^?]*encoding\s*=\s*["']([^"']+)["']/i.exec(prefix)?.[1] ?? 'utf-8'
  if (!/^(?:utf-?8|iso-8859-1)$/i.test(encoding))
    throw unsupportedOperation('imzML XML requires UTF-8 or ISO-8859-1')
  return new TextDecoder(encoding, { fatal: true })
}

export const readImzmlIndex = async (
  context: Readonly<ScientificOpenContext>,
  ibd: ScientificResource,
): Promise<ImzmlIndex> => {
  const { source, id } = context.primary
  if (source.size > xmlLimit) throw limitExceeded('imzML XML exceeds 128 MiB')
  let decoder: TextDecoder | undefined
  let info: ReturnType<typeof header> | undefined
  let first: Spectrum | undefined
  let count = 0
  const spectra: Spectrum[] = []
  const extents: ImzmlArray[] = []
  let xml = ''
  for (let offset = 0; offset < source.size; offset += batchSize) {
    throwIfAborted(context.signal)
    const length = Math.min(batchSize, source.size - offset)
    const bytes = await readExactly(source, offset, length, context)
    throwIfAborted(context.signal)
    decoder ??= decodeXml(bytes)
    try {
      xml += decoder.decode(bytes, { stream: offset + length < source.size })
    } catch {
      throw invalidInput('Invalid imzML XML encoding')
    }
    if (xml.length > fragmentLimit) throw limitExceeded('imzML XML fragment exceeds 1 MiB')
    if (!info) {
      const start = xml.search(/<spectrumList[\s>]/)
      if (start < 0) continue
      const end = xml.indexOf('>', start)
      if (end < 0) continue
      info = header(xml.slice(0, end + 1), id)
      xml = xml.slice(end + 1)
      const uuid = await readExactly(ibd.source, 0, 16, context)
      throwIfAborted(context.signal)
      for (let i = 0; i < 16; i++)
        if (uuid[i] !== Number.parseInt(info.uuid.slice(2 * i, 2 * i + 2), 16))
          throw invalidInput('imzML UUID does not match IBD')
    }
    const last = xml.lastIndexOf('</spectrum>')
    if (last < 0) continue
    const end = last + '</spectrum>'.length
    const batch = parseXmlDocument(`<batch>${xml.slice(0, end)}</batch>`, { maxElements: 32768 })
    xml = xml.slice(end)
    if (batch.text.trim()) throw invalidInput('Unexpected imzML spectrum list text')
    const { width, height, groups, continuous } = info
    for (const node of batch.children) {
      if (xmlLocalName(node.name) !== 'spectrum') throw invalidInput('Expected imzML spectrum')
      const scan = terms(one(one(node, 'scanList'), 'scan'), groups)
      const x = field(scan, 'IMS:1000050')
      const y = field(scan, 'IMS:1000051')
      if (scan.has('IMS:1000052') && field(scan, 'IMS:1000052') !== 1)
        throw unsupportedOperation('imzML z stacks are unsupported')
      const index = (y - 1) * width + x - 1
      if (x > width || y > height || spectra[index])
        throw invalidInput('Duplicate or out-of-bounds imzML scan position')
      const point = spectrum(node, groups, ibd.source.size)
      first ??= point
      const { mz, intensity } = point
      if (intensity.bytes !== first.intensity.bytes || intensity.unit !== first.intensity.unit)
        throw unsupportedOperation('Mixed imzML intensity encodings or units')
      if (
        continuous &&
        (mz.bytes !== first.mz.bytes ||
          mz.offset !== first.mz.offset ||
          mz.length !== first.mz.length)
      )
        throw invalidInput('Continuous imzML spectra must share the same m/z array')
      if (!continuous || count === 0) extents.push(mz)
      extents.push(intensity)
      spectra[index] = point
      count++
    }
  }
  if (
    !info ||
    count !== info.width * info.height ||
    !/^\s*<\/spectrumList>\s*<\/run>\s*<\/mzML>\s*$/.test(xml)
  )
    throw invalidInput('Incomplete imzML spectrum list')
  extents.sort((a, b) => a.offset - b.offset)
  let end = 16
  for (const span of extents) {
    if (span.offset < end) throw invalidInput('Overlapping imzML IBD arrays')
    end = span.offset + span.length * span.bytes
  }
  const { width, height, uuid, axes } = info
  return { mode: info.continuous ? 'continuous' : 'processed', uuid, width, height, axes, spectra }
}
