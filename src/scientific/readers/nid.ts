import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { bindImageSourceSignal, SourceReader } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const nidReaderDescriptor = Object.freeze({
  id: 'purejsimage/nid',
  version: '1.0.0',
  format: 'Nanosurf NID',
  extensions: Object.freeze(['nid']),
  mediaTypes: Object.freeze(['application/x-nanosurf-nid']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

const signature = new TextEncoder().encode('[DataSet]\r\nVersion=2\r\n')
const matchesHeader = (bytes: Uint8Array) => signature.every((value, i) => bytes[i] === value)

type Section = Map<string, string>
const required = (section: Section, key: string) => {
  const value = section.get(key)
  if (!value) throw invalidInput(`Missing NID ${key}`)
  return value
}
const integer = (raw: string) => {
  if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw invalidInput('Invalid NID integer')
  return Number(raw)
}
const number = (section: Section, key: string) => {
  const raw = required(section, key)
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(raw) || !Number.isFinite(Number(raw)))
    throw invalidInput('Invalid NID calibration')
  return Number(raw)
}

const parseSections = (bytes: Uint8Array) => {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw invalidInput('Invalid NID header encoding')
  }
  const lines = text.split('\r\n', 8193)
  if (lines.length > 8192) throw limitExceeded('NID exceeds 8192 header lines')
  const sections = new Map<string, Section>()
  let current: Section | undefined
  for (const line of lines) {
    if (!line) continue
    if (/[\r\n\0]/u.test(line)) throw invalidInput('Invalid NID line')
    if (line.startsWith('[') && line.endsWith(']')) {
      const name = line.slice(1, -1)
      if (!name || sections.has(name)) throw invalidInput('Empty or duplicate NID section')
      current = new Map()
      sections.set(name, current)
    } else {
      const pos = line.indexOf('=')
      const key = line.slice(0, pos)
      if (!current || pos < 1 || current.has(key))
        throw invalidInput('Invalid or duplicate NID field')
      current.set(key, line.slice(pos + 1).trim())
    }
  }
  return sections
}

const header = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const reader = new SourceReader(bindImageSourceSignal(source, context.signal), 0, 1024)
  const bytes = new Uint8Array(Math.min(source.size, 262144))
  for (let i = 0; i < bytes.length; i++) {
    const value = reader.readBufferedByte() ?? (await reader.readByte())
    bytes[i] = value
    if (value === 33 && bytes[i - 1] === 35 && bytes[i - 2] === 10 && bytes[i - 3] === 13) {
      if (!matchesHeader(bytes)) throw unsupportedOperation('Expected a Nanosurf NID v2 scan')
      return { sections: parseSections(bytes.subarray(0, i - 1)), offset: i + 1 }
    }
  }
  if (source.size > bytes.length) throw limitExceeded('NID header exceeds 256 KiB')
  throw invalidInput('Missing NID binary marker')
}

const axis = (
  section: Section,
  index: 0 | 1,
  length: number,
  resourceId: string,
  name: string,
): ScientificAxisDescriptor => {
  const id = index === 0 ? 'x' : 'y'
  const key = `Dim${index}`
  if (section.get(`${key}Name`) !== `${id.toUpperCase()}*` || section.get(`${key}Unit`) !== 'm')
    throw unsupportedOperation('Expected NID scan coordinates in meters')
  const origin = number(section, `${key}Min`)
  const range = number(section, `${key}Range`)
  const step = range / length
  if (step <= 0 || !Number.isFinite(origin + range)) throw invalidInput('Invalid NID scan extent')
  return {
    id,
    kind: 'space',
    length,
    unit: 'm',
    coordinates: { type: 'linear', origin, step },
    calibration: {
      kind: 'derived',
      resourceId,
      locator: `${name}/${key}`,
      formula: 'min + index * range / resolution',
      note: 'Scan-local position in stored raster order.',
    },
  }
}

const layout = (root: Section, sections: Map<string, Section>) => {
  if (
    root.get('GroupCount') !== '2' ||
    root.get('Gr0-Name') !== 'Scan forward' ||
    root.get('Gr1-Name') !== 'Scan backward'
  )
    throw unsupportedOperation('NID requires a forward and backward scan pair')
  const slots = integer(required(root, 'Gr0-Count'))
  if (!slots || slots > 128) throw limitExceeded('NID supports 1 to 128 channel slots')
  if (integer(required(root, 'Gr1-Count')) !== slots)
    throw invalidInput('NID scan slot counts disagree')
  // GrN-Count counts available slots. A missing slot consumes no image bytes.
  // Require references and section order to agree before assigning offsets.
  const ids: number[] = []
  for (let id = 0; id < slots; id++) if (root.has(`Gr0-Ch${id}`)) ids.push(id)
  const references = Array.from(root.keys()).filter((key) => /^Gr\d+-Ch/u.test(key))
  const records = Array.from(sections.keys()).filter((key) => /^DataSet-\d/u.test(key))
  if (!ids.length || references.length !== ids.length * 2 || records.length !== references.length)
    throw invalidInput('Unpaired or undeclared NID images')
  for (let group = 0; group < 2; group++)
    for (const [index, id] of ids.entries()) {
      const record = group * ids.length + index
      const key = `Gr${group}-Ch${id}`
      const name = `DataSet-${group}:${id}`
      if (references[record] !== key || root.get(key) !== name || records[record] !== name)
        throw invalidInput('Inconsistent NID image references or order')
    }
  return ids
}

const channel = (section: Section, direction: string, width: number, height: number) => {
  if (
    section.get('Version') !== '2' ||
    section.get('Frame') !== `Scan ${direction}` ||
    section.get('SaveMode') !== 'Binary' ||
    section.get('SaveBits') !== '32' ||
    section.get('SaveSign') !== 'Signed' ||
    section.get('SaveOrder') !== 'Intel'
  )
    throw unsupportedOperation('NID requires signed 32-bit Intel scan frames')
  if (
    integer(required(section, 'Points')) !== width ||
    integer(required(section, 'Lines')) !== height ||
    integer(required(section, 'CurLine')) !== height - 1
  )
    throw invalidInput('Incomplete or inconsistent NID frame dimensions')
  const signal = required(section, 'Dim2Name')
  const unit = required(section, 'Dim2Unit')
  const min = number(section, 'Dim2Min')
  const range = number(section, 'Dim2Range')
  if (range <= 0 || !Number.isFinite(min + range)) throw invalidInput('Invalid NID signal range')
  return { signal, unit, min, range }
}

export const nidReader: ScientificReader = Object.freeze({
  descriptor: nidReaderDescriptor,
  matchesHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, signature.length, context)
    return { confidence: matchesHeader(bytes) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id: resourceId } = context.primary
    const { sections, offset } = await header(context)
    const root = sections.get('DataSet')
    const info = sections.get('DataSet-Info')
    if (!root || !info || root.get('SetInfos') !== 'DataSet-Info')
      throw invalidInput('Missing NID scan metadata')
    if (
      info.get('Scan direction') !== 'Up' ||
      info.get('Rotation') !== '0 °' ||
      info.get('Line mode') !== 'Standard'
    )
      throw unsupportedOperation('NID requires a standard unrotated upward scan')
    const width = integer(required(info, 'Points'))
    const height = integer(required(info, 'Lines'))
    if (!width || !height) throw invalidInput('Empty NID scan')
    if (width > 65536 || height > 65536) throw limitExceeded('NID dimensions exceed 65536')
    const ids = layout(root, sections)
    const planeBytes = width * height * 4
    if (offset + planeBytes * ids.length * 2 !== source.size)
      throw invalidInput('Invalid NID payload size')
    const datasets = []
    for (const [index, id] of ids.entries()) {
      throwIfAborted(context.signal)
      const forward = sections.get(`DataSet-0:${id}`)
      const backward = sections.get(`DataSet-1:${id}`)
      if (!forward || !backward) throw invalidInput('Missing NID pair')
      for (const key of [
        'Dim0Name',
        'Dim0Min',
        'Dim0Range',
        'Dim0Unit',
        'Dim1Name',
        'Dim1Min',
        'Dim1Range',
        'Dim1Unit',
        'Dim2Name',
        'Dim2Unit',
        'Dim2Min',
        'Dim2Range',
      ]) {
        if (forward.get(key) !== backward.get(key))
          throw invalidInput('NID scan pair calibrations disagree')
      }
      const pair = `channel/${id}/`
      for (const [group, frame] of [forward, backward].entries()) {
        const name = `DataSet-${group}:${id}`
        const direction = group === 0 ? 'forward' : 'backward'
        const calibration = channel(frame, direction, width, height)
        const dataOffset = offset + (group * ids.length + index) * planeBytes
        // Both rasters in this layout are already registered. Backward
        // describes the acquisition pass and does not reverse the row.
        const dataset = createContiguousArrayDataset({
          source,
          dataOffset,
          sourceSampleType: 'int32',
          sourceLittleEndian: true,
          axes: [axis(frame, 0, width, resourceId, name), axis(frame, 1, height, resourceId, name)],
          components: [{ id: 'counts', kind: 'scalar', unit: 'counts', name: calibration.signal }],
          metadata: {
            nid: {
              channel: id,
              direction,
              pairedDataset: pair + (group === 0 ? 'backward' : 'forward'),
              dataOffset,
              reportedSignal: calibration,
            },
          },
          limits: microscopyLimits,
        })
        datasets.push({
          id: pair + direction,
          name: `${calibration.signal} (${direction})`,
          dataset,
        })
      }
    }
    return arrayDocument(context, nidReaderDescriptor, datasets, {
      scanDirection: 'Up',
      channels: ids,
      software: info.get('Software ver.') ?? null,
    })
  },
})
