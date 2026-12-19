import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ImageSource } from '../../source.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import {
  type Hdf5Attribute,
  hdf5FloatAttributeValue,
  hdf5IntegerAttributeValue,
  hdf5StringAttributeValue,
} from '../formats/hdf5-attributes.ts'
import { recordSpectralChunkGrid } from '../formats/hdf5-chunk-cache.ts'
import { openHdf5File } from '../formats/hdf5-file.ts'
import { Hdf5ScientificDataset, hdf5SampleType, packedHdf5Samples } from '../formats/hdf5-raster.ts'
import { attributeMap, openHdf5Document } from '../formats/hdf5-reader.ts'
import { hyperSpyDescriptor } from '../formats/hyperspy.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { resourceHasHint } from './shared.ts'

export const hspyReaderDescriptor = Object.freeze({
  id: 'purejsimage/hspy',
  version: '1.0.0',
  format: 'HyperSpy HSpy',
  extensions: Object.freeze(['hspy']),
  mediaTypes: Object.freeze(['application/x-hspy']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const axisValue = (attr: Hdf5Attribute) => {
  const { datatype } = attr
  if (datatype.kind === 'enum' && datatype.byteLength === 1 && attr.dataspace.kind === 'scalar') {
    const member = datatype.members.find((m) => m.value === BigInt(attr.data[0] ?? -1))
    if (member?.name === 'TRUE' || member?.name === 'FALSE') return member.name === 'TRUE'
  }
  if (datatype.kind === 'integer') {
    const value = hdf5IntegerAttributeValue(attr)
    if (attr.name === 'navigate' && (value === 1n || value === 0n)) return value === 1n
    return Number(value)
  }
  if (datatype.kind === 'float') return hdf5FloatAttributeValue(attr)
  return hdf5StringAttributeValue(attr)
}

// Older releases wrote ordinary .hdf5 filenames. Confirm the root metadata
// and legacy parameter groups instead of classifying arbitrary payload text.
async function hyperSpyContainer(context: ScientificOpenContext) {
  const { source } = context.primary
  const prefix = await source.read(0, Math.min(source.size, 1024), context)
  if (!new TextDecoder().decode(prefix).includes('Experiments\0')) return false
  let remaining = 16384,
    reads = 16
  const bounded: ImageSource = {
    size: source.size,
    read(offset, length, options) {
      if (--reads < 0 || length > remaining) throw limitExceeded('HyperSpy probe limit')
      remaining -= length
      return source.read(offset, length, options)
    },
  }
  try {
    const file = await openHdf5File(bounded, {
      knownSignatureOffset: 0,
      metadataCache: { pageBytes: 1024 },
      ...(context.signal ? { signal: context.signal } : {}),
    })
    try {
      const root = await attributeMap(file, '/', ['file_format', 'file_format_version'], context)
      const format = root.get('file_format')
      if (format)
        return (
          hdf5StringAttributeValue(format) === 'HyperSpy' &&
          (await file.get('/Experiments', context))?.kind === 'group'
        )
      if (root.has('file_format_version')) return false
      const first = (await file.list('/Experiments', context)).find((link) => link.kind === 'hard')
      if (!first) return false
      const path = `/Experiments/${first.name}`
      return (
        (await file.get(`${path}/mapped_parameters`, context))?.kind === 'group' &&
        (await file.get(`${path}/original_parameters`, context))?.kind === 'group'
      )
    } finally {
      file.close()
    }
  } catch (error) {
    throwIfAborted(context.signal)
    if (error instanceof ImageError) return false
    throw error
  }
}

export const hspyReader: ScientificReader = Object.freeze({
  descriptor: hspyReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { extensions, mediaTypes } = hspyReaderDescriptor
    const { primary } = context
    const hinted = resourceHasHint(primary, extensions, mediaTypes)
    if (!hinted && !resourceHasHint(primary, ['h5', 'hdf5'], ['application/x-hdf5']))
      return { confidence: 0 }
    if ((await probeHdf5Signature(primary.source, context)) === undefined) return { confidence: 0 }
    if (hinted) return { confidence: 0.95 }
    return { confidence: (await hyperSpyContainer(context)) ? 0.95 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    return openHdf5Document(context, hspyReaderDescriptor, async (file, options) => {
      const root = await attributeMap(file, '/', ['file_format', 'file_format_version'], options)
      const format = root.get('file_format')
      const version = root.get('file_format_version')
      const legacy = !format && !version
      if (
        legacy
          ? (await file.get('/Experiments', options))?.kind !== 'group'
          : !format || hdf5StringAttributeValue(format) !== 'HyperSpy'
      )
        throw invalidInput('Missing HyperSpy file_format')
      const preNavigation =
        legacy || (version && /^1\.[012]$/u.test(hdf5StringAttributeValue(version)))
      const experiments = await file.list('/Experiments', options)
      if (experiments.length > 1024) throw limitExceeded('Too many HyperSpy experiments')
      const entries = []
      for (const experiment of experiments) {
        if (experiment.kind !== 'hard') continue
        const path = `/Experiments/${experiment.name}`
        const data = await file.get(`${path}/data`, options)
        if (data?.kind !== 'dataset')
          throw unsupportedOperation('Expected a dense HyperSpy dataset')
        const { datatype, dataspace } = data.metadata
        if (
          legacy &&
          (dataspace.rank !== 1 ||
            (await file.get(`${path}/mapped_parameters`, options))?.kind !== 'group' ||
            (await file.get(`${path}/original_parameters`, options))?.kind !== 'group')
        )
          throw invalidInput('Missing legacy HyperSpy experiment metadata')
        const packed = packedHdf5Samples(datatype)
        const axes = []
        for (let i = 0; i < dataspace.rank; i++) {
          const attrs = await file.attributes(
            `${path}/axis-${i}`,
            ['_type', 'size', 'name', 'units', 'scale', 'offset', 'navigate'],
            options,
          )
          if (!attrs) throw invalidInput('Missing HyperSpy axis')
          const axis = Object.fromEntries(attrs.map((a) => [a.name, axisValue(a)]))
          // HyperSpy 1.0-1.2 stored no navigation flag on a lone signal axis.
          if (preNavigation && dataspace.rank === 1 && axis.navigate === undefined)
            axis.navigate = false
          if (
            preNavigation &&
            packed?.components[0]?.kind === 'red' &&
            dataspace.rank >= 2 &&
            axis.navigate === undefined
          )
            axis.navigate = i < dataspace.rank - 2
          axes.push(axis)
        }
        const descriptor = hyperSpyDescriptor(
          path,
          hdf5SampleType(packed?.first ?? datatype),
          dataspace.dimensions,
          axes,
          context.primary.id,
          packed?.components,
        )
        recordSpectralChunkGrid(descriptor, data, context.hdf5ChunkCacheBytes)
        entries.push({
          id: experiment.name,
          name: experiment.name,
          dataset: new Hdf5ScientificDataset(file, [data.path], datatype, descriptor, 268435456),
        })
      }
      return entries
    })
  },
})
