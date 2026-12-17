import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import {
  type FieldBasis,
  FieldText,
  fieldCount,
  fieldPrefix,
  fieldTriple,
  scalarGrid,
  textHeader,
} from '../formats/field-grid.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const openDxReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/opendx',
  version: '1.0.0',
  format: 'OpenDX',
  extensions: Object.freeze(['dx']),
  mediaTypes: Object.freeze(['application/x-opendx']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyz' }),
})

const positions = /^object\s+(\d+|"[^"]+")\s+class\s+gridpositions\s+counts\s+(.+)$/iu
const connections = /^object\s+(\d+|"[^"]+")\s+class\s+gridconnections\s+counts\s+(.+)$/iu
const scalars =
  /^object\s+(\d+|"[^"]+")\s+class\s+array\s+type\s+(double|float)\s+(?:rank\s+0\s+)?items\s+(\d+)\s+data\s+follows$/iu

const vector = async (reader: FieldText, name: 'origin' | 'delta') => {
  const line = await reader.required()
  const match = /^(origin|delta)\s+(.+)$/iu.exec(line)
  if (match?.[1]?.toLowerCase() !== name || !match[2]) throw invalidInput(`Missing OpenDX ${name}`)
  return fieldTriple(match[2])
}

const attributes = async (reader: FieldText) => {
  let units: string | undefined
  let line = await reader.next()
  while (line && /^attribute\s/iu.test(line)) {
    const match = /^attribute\s+"([^"]+)"\s+string\s+"([^"]+)"$/iu.exec(line)
    if (!match) throw unsupportedOperation('Unsupported OpenDX attribute')
    const key = match[1]?.toLowerCase()
    if (key === 'dep' && match[2] !== 'positions')
      throw unsupportedOperation('OpenDX data must depend on grid positions')
    if (key === 'units' || key === 'unit') {
      if (units !== undefined) throw invalidInput('Repeated OpenDX units')
      units = match[2]?.trim()
    }
    line = await reader.next()
  }
  return { line, units }
}

const footer = async (
  reader: FieldText,
  line: string | undefined,
  ids: ReadonlyMap<string, string>,
) => {
  let name = 'Scalar field'
  if (line && /^object\s/iu.test(line)) {
    const field = /^object\s+(\d+|"[^"]+")\s+class\s+field$/iu.exec(line)?.[1]
    if (!field) throw unsupportedOperation('OpenDX requires one scalar field')
    if ([...ids.values()].includes(field)) throw invalidInput('Duplicate OpenDX object number')
    name = field.replace(/^"|"$/gu, '')
    const seen = new Set<string>()
    line = await reader.next()
    while (line && /^component\s/iu.test(line)) {
      const match = /^component\s+"([^"]+)"\s+value\s+(\d+|"[^"]+")$/iu.exec(line)
      const key = match?.[1]
      if (!key || ids.get(key) !== match?.[2] || seen.has(key))
        throw invalidInput('Invalid OpenDX field reference')
      seen.add(key)
      line = await reader.next()
    }
    if (seen.size !== ids.size) throw invalidInput('Missing OpenDX field component')
  }
  if (line?.toLowerCase() === 'end') line = await reader.next()
  if (line !== undefined) throw invalidInput('Unexpected data after the OpenDX scalar field')
  return name
}

export const openDxReader: ScientificReader = Object.freeze({
  descriptor: openDxReaderDescriptor,
  matchesHeader: textHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    if (
      !resourceHasHint(
        context.primary,
        openDxReaderDescriptor.extensions,
        openDxReaderDescriptor.mediaTypes,
      )
    )
      return { confidence: 0 }
    const header = (await fieldPrefix(context))
      .split('\n')
      .map((s) => s.trim())
      .find((s) => s && !s.startsWith('#'))
    return { confidence: header && positions.test(header) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const reader = new FieldText(context)
    const points = positions.exec(await reader.required())
    if (!points?.[1] || !points[2])
      throw unsupportedOperation('OpenDX requires regular gridpositions')
    const gridCounts = fieldTriple(points[2], fieldCount)
    const origin = await vector(reader, 'origin')
    const gridVectors: FieldBasis = [
      await vector(reader, 'delta'),
      await vector(reader, 'delta'),
      await vector(reader, 'delta'),
    ]
    const geometry = await attributes(reader)
    const edges = connections.exec(geometry.line ?? '')
    if (!edges?.[1] || !edges[2]) throw invalidInput('Missing OpenDX gridconnections')
    const shape = fieldTriple(edges[2], fieldCount)
    if (!shape.every((n, i) => n === gridCounts[i]))
      throw invalidInput('OpenDX grid counts disagree')
    const data = scalars.exec(await reader.required())
    if (!data?.[1] || !data[2])
      throw unsupportedOperation('OpenDX requires inline scalar float or double data')
    if (fieldCount(data[3]) !== gridCounts[0] * gridCounts[1] * gridCounts[2])
      throw invalidInput('OpenDX item count disagrees with grid counts')
    const ids = new Map([
      ['positions', points[1]],
      ['connections', edges[1]],
      ['data', data[1]],
    ])
    if (new Set(ids.values()).size !== 3) throw invalidInput('Duplicate OpenDX object number')
    const { source } = await reader.samples(gridCounts)
    const values = await attributes(reader)
    const name = await footer(reader, values.line, ids)
    const { dataset, metadata } = scalarGrid({
      key: 'openDx',
      source,
      resourceId: context.primary.id,
      origin,
      gridCounts,
      gridVectors,
      fastest: 'z',
      ...(geometry.units ? { lengthUnit: geometry.units } : {}),
      ...(values.units ? { valueUnit: values.units } : {}),
      fields: { name, arrayType: data[2].toLowerCase(), association: 'positions' },
    })
    return singleDatasetDocument({
      context,
      reader: openDxReaderDescriptor,
      dataset,
      metadata,
      datasetId: 'field',
      datasetName: name,
    })
  },
})
