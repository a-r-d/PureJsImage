import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import type {
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificPlaneReadRequest,
} from '../dataset.ts'
import { type Pds4Image, parsePds4Label, pds4LabelLimit } from '../formats/pds4-label.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificReaderDescriptor,
  type ScientificResource,
} from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const pds4ReaderDescriptor = Object.freeze({
  id: 'purejsimage/pds4',
  version: '1.0.0',
  format: 'NASA PDS4',
  extensions: Object.freeze(['xml']),
  mediaTypes: Object.freeze(['application/x-pds4+xml']),
  capabilities: Object.freeze({ resources: 'companion-set', datasets: 'multiple', axes: 'ranked' }),
})

export interface Pds4ReaderOptions {
  /** Return stored samples by default. Physical values mask special codes before linear scaling. */
  readonly values?: 'raw' | 'physical'
}

const imageDataset = (
  resource: ScientificResource,
  fileName: string,
  image: Pds4Image,
  physical: boolean,
): ScientificDataset => {
  const { layout, sampleType, dataType, scalingFactor, valueOffset, unit, special } = image
  const { sample, line, band } = layout
  const axes: ScientificAxisDescriptor[] = [
    { ...indexAxis('x', sample.length, 'space'), name: 'Sample' },
    { ...indexAxis('y', line.length, 'space'), name: 'Line' },
  ]
  const axisStrides = [sample.stride, line.stride]
  if (band) {
    axes.push({ ...indexAxis('band', band.length, 'channel'), name: 'Band' })
    axisStrides.push(band.stride)
  }
  const { constants, excluded, minimum, maximum } = special
  const masked = physical && Object.keys(constants).length > 0
  const noDataValue = masked ? Number.NaN : constants.missing_constant
  const hasUnit = unit !== null && (physical || (scalingFactor === 1 && valueOffset === 0))
  const dataset = createContiguousArrayDataset({
    source: resource.source,
    dataOffset: image.offset,
    sourceSampleType: sampleType,
    sourceLittleEndian: dataType.includes('LSB'),
    axes,
    axisStrides,
    components: [{ id: 'value', kind: 'scalar', ...(hasUnit ? { unit } : {}) }],
    ...(noDataValue === undefined ? {} : { noDataValue }),
    ...(physical
      ? {
          transform: masked
            ? { scale: 1, offset: 0 }
            : { scale: scalingFactor, offset: valueOffset },
        }
      : {}),
    metadata: {
      pds4: {
        fileName,
        arrayType: image.arrayType,
        localIdentifier: image.localIdentifier,
        description: image.description,
        offset: image.offset,
        axisIndexOrder: layout.axisIndexOrder,
        storageAxes: layout.storageAxes,
        dataType,
        unit,
        scalingFactor,
        valueOffset,
        specialConstants: constants,
        values: physical ? 'physical' : 'raw',
      },
    },
    limits: microscopyLimits,
  })
  if (!masked) return dataset

  // The interchange reader widens only the selected block to float64. Mask
  // in the stored domain before applying the scale, even if it is zero or
  // the offset is large enough to collapse distinct stored codes.
  return Object.freeze({
    descriptor: dataset.descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      for await (const block of dataset.readPlane(request)) {
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let i = 0; i < view.byteLength; i += 8) {
          const value = view.getFloat64(i)
          const invalid = value < minimum || value > maximum || excluded.has(value)
          view.setFloat64(i, invalid ? Number.NaN : value * scalingFactor + valueOffset)
        }
        yield block
      }
    },
  })
}

const openPds4 = async (
  context: Readonly<ScientificOpenContext>,
  descriptor: ScientificReaderDescriptor,
  physical: boolean,
) => {
  const { primary, companions, signal } = context
  throwIfAborted(signal)
  if (primary.source.size > pds4LabelLimit) throw limitExceeded('PDS4 XML label exceeds 4 MiB')
  const label = parsePds4Label(await readExactly(primary.source, 0, primary.source.size, context))
  const prefix = primary.name?.slice(0, primary.name.lastIndexOf('/') + 1) ?? ''
  const resources = new Map<string, ScientificResource>()
  const ids = new Set([primary.id])
  const datasets = []
  for (const { fileName, fileSize, images } of label.groups) {
    const name = normalizeScientificRelativeName(prefix + fileName)
    let resource = resources.get(name)
    if (!resource) {
      throwIfAborted(signal)
      resource = await companions?.resolve({ kind: 'relative-name', name }, context)
      throwIfAborted(signal)
      if (!resource) throw invalidInput(`Missing PDS4 companion ${name}`)
      if (ids.has(resource.id)) throw invalidInput(`Ambiguous PDS4 companion ${name}`)
      ids.add(resource.id)
      resources.set(name, resource)
    }
    if (fileSize !== undefined && resource.source.size !== fileSize)
      throw invalidInput(`PDS4 companion ${name} disagrees with file_size`)
    for (const image of images) {
      datasets.push({
        id: image.id,
        name: image.name,
        dataset: imageDataset(resource, fileName, image, physical),
        resources: [primary, resource],
      })
    }
  }
  return arrayDocument(context, descriptor, datasets, label.metadata)
}

export const pds4Reader: ScientificReader = Object.freeze({
  descriptor: pds4ReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    const { extensions, mediaTypes } = pds4ReaderDescriptor
    if (!resourceHasHint(primary, extensions, mediaTypes)) return { confidence: 0 }
    const prefix = new TextDecoder().decode(
      await primary.source.read(0, Math.min(primary.source.size, 8192), context),
    )
    const product = /<(?:[A-Za-z_][\w.-]*:)?Product_Observational[\s>]/u.test(prefix)
    const signature =
      prefix.includes('pds.nasa.gov/pds4/pds/v1') || prefix.includes('File_Area_Observational')
    return { confidence: product && signature ? 0.98 : 0 }
  },
  open(context: Readonly<ScientificOpenContext>) {
    return openPds4(context, pds4ReaderDescriptor, false)
  },
})

export const createPds4Reader = (options: Readonly<Pds4ReaderOptions> = {}): ScientificReader => {
  if (options.values === undefined || options.values === 'raw') return pds4Reader
  if (options.values !== 'physical') throw invalidInput('PDS4 values must be raw or physical')
  const descriptor = Object.freeze({
    ...pds4ReaderDescriptor,
    version: `${pds4ReaderDescriptor.version}+physical`,
    capabilities: Object.freeze({ ...pds4ReaderDescriptor.capabilities, values: 'physical' }),
  })
  return Object.freeze({
    ...pds4Reader,
    descriptor,
    open(context: Readonly<ScientificOpenContext>) {
      return openPds4(context, descriptor, true)
    },
  })
}
