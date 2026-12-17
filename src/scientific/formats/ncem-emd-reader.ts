import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput } from '../../errors.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  type ScientificAxisKind,
  type ScientificDataset,
  type ScientificMetadataObject,
} from '../dataset.ts'
import {
  createScientificDatasetIdentity,
  identifyScientificDataset,
  type ScientificDatasetIdentity,
  type ScientificDocument,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificReaderDescriptor,
} from '../reader.ts'
import { resourceHasHint } from '../readers/shared.ts'
import { probeHdf5Signature } from './hdf5.ts'
import {
  type Hdf5DatasetObject,
  type Hdf5File,
  type Hdf5OpenOptions,
  openHdf5File,
} from './hdf5-file.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from './hdf5-raster.ts'
import {
  inspectNcemEmd,
  type NcemEmdInspectionLimits,
  type NcemEmdNumericGroup,
  ncemEmdVersionPart,
} from './ncem-emd.ts'

export interface NcemEmdReaderOptions {
  readonly hdf5?: Readonly<Hdf5OpenOptions>
  readonly inspection?: Readonly<NcemEmdInspectionLimits>
  readonly maxPlaneBytes?: number
}

interface NcemEmdDatasetEntry {
  readonly id: string
  readonly name: string
  readonly group: NcemEmdNumericGroup
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly identity: ScientificDatasetIdentity
  readonly dataset: ScientificDataset
}

const defaultMaxPlaneBytes = 268_435_456

const positiveSafeInteger = (label: string, value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${label} must be a positive safe integer`)
  }
  return value
}

const axisKind = (name: string | undefined): ScientificAxisKind => {
  const normalized = name?.toLowerCase() ?? ''
  if (normalized.includes('time')) return 'time'
  if (normalized.includes('energy') || normalized.includes('wavelength')) return 'spectral'
  if (normalized.includes('reciprocal') || normalized.includes('diffraction')) {
    return 'reciprocal-space'
  }
  if (normalized.includes('angle')) return 'angle'
  if (normalized.includes('channel')) return 'channel'
  if (/\b(position|x|y|z)\b/.test(normalized)) return 'space'
  return 'other'
}

const datasetName = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return name.length === 0 ? path : name
}

const descriptorFor = (
  group: NcemEmdNumericGroup,
  object: Hdf5DatasetObject,
  resourceId: string,
  acquisitionMetadata: ScientificMetadataObject,
): NormalizedScientificDatasetDescriptor => {
  const type = hdf5SampleType(object.metadata.datatype)
  const axes = group.dimensions.map((dimension, index) => ({
    id: `dim${index + 1}`,
    ...(dimension.name === undefined ? {} : { name: dimension.name }),
    kind: axisKind(dimension.name),
    length: dimension.length,
    ...(dimension.unit === undefined ? {} : { unit: dimension.unit }),
    coordinates: dimension.coordinates,
    ...(dimension.coordinates.type === 'index'
      ? {}
      : {
          calibration: {
            kind: 'embedded' as const,
            resourceId,
            locator: `${dimension.path} values and attributes`,
          },
        }),
  }))
  const axisIds = axes.map(({ id }) => id)
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: type,
    components: [{ id: 'value', name: 'Value', kind: 'scalar' }],
    metadata: {
      ncemEmd: {
        groupPath: group.path,
        dataPath: group.dataPath,
        acquisition: acquisitionMetadata,
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: axes.length >= 2 ? { kind: 'any-axis-pair' } : { kind: 'none' },
      seriesReads: { kind: 'axes', axes: axisIds },
    },
  })
}

export const ncemEmdReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/ncem-emd',
  version: '1.0.0',
  format: 'NCEM EMD 0.2',
  extensions: Object.freeze(['emd']),
  mediaTypes: Object.freeze(['application/x-hdf5']),
  capabilities: Object.freeze({
    datasets: 'numeric-groups',
    selectedReads: true,
  }),
})

const createDocument = async (
  context: Readonly<ScientificOpenContext>,
  options: Readonly<NcemEmdReaderOptions>,
  maxPlaneBytes: number,
): Promise<ScientificDocument> => {
  const file = await openHdf5File(context.primary.source, {
    ...(options.hdf5 ?? {}),
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  try {
    const inspection = await inspectNcemEmd(file, {
      ...(options.inspection ?? {}),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    const acquisition = normalizeScientificMetadataObject(inspection.metadata)
    const entries: NcemEmdDatasetEntry[] = []
    for (const group of inspection.numericGroups) {
      throwIfAborted(context.signal)
      const object = await file.get(
        group.dataPath,
        context.signal === undefined ? {} : { signal: context.signal },
      )
      if (object?.kind !== 'dataset') {
        throw invalidInput(`NCEM EMD numeric data ${JSON.stringify(group.dataPath)} is missing`)
      }
      const id = group.path
      const descriptor = descriptorFor(group, object, context.primary.id, acquisition)
      const identity = await createScientificDatasetIdentity({
        reader: ncemEmdReaderDescriptor,
        datasetId: id,
        resources: [context.primary],
      })
      const dataset = identifyScientificDataset(
        new Hdf5ScientificDataset(
          file,
          [group.dataPath],
          object.metadata.datatype,
          descriptor,
          maxPlaneBytes,
        ),
        identity,
      )
      entries.push(
        Object.freeze({
          id,
          name: datasetName(group.path),
          group,
          descriptor,
          identity,
          dataset,
        }),
      )
    }
    const metadata = normalizeScientificMetadataObject({
      version: `0.${inspection.version.minor}`,
      numericGroupCount: entries.length,
      acquisition,
    })
    return Object.freeze({
      reader: Object.freeze({
        id: ncemEmdReaderDescriptor.id,
        version: ncemEmdReaderDescriptor.version,
      }),
      format: ncemEmdReaderDescriptor.format,
      metadata,
      datasets: Object.freeze(
        entries.map((entry) =>
          Object.freeze({
            id: entry.id,
            name: entry.name,
            descriptor: entry.descriptor,
            identity: entry.identity,
            metadata: normalizeScientificMetadataObject({
              groupPath: entry.group.path,
              dataPath: entry.group.dataPath,
            }),
          }),
        ),
      ),
      async openDataset(id: string, openOptions: Readonly<AbortOptions> = {}) {
        throwIfAborted(openOptions.signal ?? context.signal)
        const entry = entries.find((candidate) => candidate.id === id)
        if (entry === undefined) throw invalidInput(`Unknown NCEM EMD dataset ${id}`)
        return entry.dataset
      },
      close() {
        file.close()
      },
    })
  } catch (error: unknown) {
    file.close()
    throw error
  }
}

export const createNcemEmdReader = (
  options: Readonly<NcemEmdReaderOptions> = {},
): ScientificReader => {
  const maxPlaneBytes = positiveSafeInteger(
    'NCEM EMD reader maxPlaneBytes',
    options.maxPlaneBytes ?? defaultMaxPlaneBytes,
  )
  return Object.freeze({
    descriptor: ncemEmdReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const hinted = resourceHasHint(
        context.primary,
        ncemEmdReaderDescriptor.extensions,
        ncemEmdReaderDescriptor.mediaTypes,
      )
      const signatureOffset = await probeHdf5Signature(context.primary.source, {
        maxOffsets: hinted ? 8 : 1,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      })
      if (signatureOffset === undefined) {
        return Object.freeze({ confidence: 0, reason: 'HDF5 signature is absent' })
      }
      let file: Hdf5File | undefined
      try {
        file = await openHdf5File(context.primary.source, {
          ...(options.hdf5 ?? {}),
          knownSignatureOffset: signatureOffset,
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        })
        const simulation = (await file.get('/4DSTEM_simulation', context))?.kind === 'group'
        const attributes = await file.attributes(
          simulation ? '/4DSTEM_simulation' : '/',
          ['version_major', 'version_minor'],
          context.signal === undefined ? {} : { signal: context.signal },
        )
        const names = new Map(attributes?.map((attribute) => [attribute.name, attribute]))
        const major = names.get('version_major')
        const minor = names.get('version_minor')
        const roots = await Promise.all(
          (simulation ? ['/4DSTEM_simulation/data'] : ['/data', '/signals']).map((path) =>
            file?.get(path, context.signal === undefined ? {} : { signal: context.signal }),
          ),
        )
        const matches =
          major !== undefined &&
          minor !== undefined &&
          ncemEmdVersionPart(major, 'version_major') === 0 &&
          ncemEmdVersionPart(minor, 'version_minor') === (simulation ? 5 : 2) &&
          (roots.some((root) => root?.kind === 'group') ||
            resourceHasHint(context.primary, ['emd'], []))
        return Object.freeze({
          confidence: matches ? 0.99 : 0,
          reason: matches ? 'Recognized NCEM EMD version and layout' : 'NCEM EMD version is absent',
        })
      } catch (error: unknown) {
        throwIfAborted(context.signal)
        if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') throw error
        if (!(error instanceof ImageError)) throw error
        return Object.freeze({ confidence: 0, reason: 'NCEM EMD structure is absent' })
      } finally {
        file?.close()
      }
    },
    open(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      return createDocument(context, options, maxPlaneBytes)
    },
  })
}

export const ncemEmdReader = createNcemEmdReader()
