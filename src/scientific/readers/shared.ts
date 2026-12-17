import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificDataset,
  ScientificMetadataObject,
  ScientificPlaneReadRequest,
} from '../dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
} from '../dataset.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReaderDescriptor,
  ScientificResource,
} from '../reader.ts'
import { createScientificDatasetIdentity, identifyScientificDataset } from '../reader.ts'

/** Catalog selection and subsequent probes must interpret the same name and MIME hints. */
export const scientificResourceHints = (
  resource: Pick<ScientificResource, 'name' | 'mediaType'>,
) => {
  const path = resource.name?.replace(/[?#].*$/u, '') ?? ''
  const leaf = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const dot = leaf.lastIndexOf('.')
  const extension = dot < 0 || dot === leaf.length - 1 ? undefined : leaf.slice(dot + 1)
  const mediaType = resource.mediaType?.split(';', 1)[0]?.trim().toLowerCase() || undefined
  return { leaf, extension, mediaType }
}

export const resourceHasHint = (
  resource: Readonly<ScientificResource>,
  extensions: readonly string[],
  mediaTypes: readonly string[],
): boolean => {
  const { extension, mediaType } = scientificResourceHints(resource)
  return (
    (extension !== undefined && extensions.includes(extension)) ||
    (mediaType !== undefined && mediaTypes.includes(mediaType))
  )
}

export const descriptorWithFormatMetadata = (
  dataset: ScientificDataset,
  key: string,
  formatMetadata: ScientificMetadataObject,
): ScientificDataset => {
  const readSeries = dataset.readSeries
  const metadata = normalizeScientificMetadataObject({
    ...(dataset.descriptor.metadata ?? {}),
    [key]: formatMetadata,
  })
  const descriptor: NormalizedScientificDatasetDescriptor = normalizeScientificDatasetDescriptor({
    ...dataset.descriptor,
    metadata,
  })
  return Object.freeze({
    descriptor,
    readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      return dataset.readPlane(request)
    },
    ...(readSeries === undefined
      ? {}
      : {
          readSeries(request: Parameters<typeof readSeries>[0]) {
            return readSeries.call(dataset, request)
          },
        }),
  })
}

interface SingleDatasetDocumentOptions {
  readonly context: Readonly<ScientificOpenContext>
  readonly reader: ScientificReaderDescriptor
  readonly metadata: ScientificMetadataObject
  readonly dataset: ScientificDataset
  readonly datasetId: string
  readonly datasetName?: string
  readonly resources?: readonly Pick<ScientificResource, 'id' | 'source'>[]
}

export const singleDatasetDocument = async (
  options: Readonly<SingleDatasetDocumentOptions>,
): Promise<ScientificDocument> => {
  const metadata = normalizeScientificMetadataObject(options.metadata)
  const identity = await createScientificDatasetIdentity({
    reader: options.reader,
    datasetId: options.datasetId,
    resources: options.resources ?? [options.context.primary],
  })
  const dataset = identifyScientificDataset(options.dataset, identity)
  const summary = Object.freeze({
    id: options.datasetId,
    ...(options.datasetName === undefined ? {} : { name: options.datasetName }),
    descriptor: dataset.descriptor,
    identity,
  })
  return Object.freeze({
    reader: Object.freeze({ id: options.reader.id, version: options.reader.version }),
    format: options.reader.format,
    metadata,
    datasets: Object.freeze([summary]),
    async openDataset(id: string, openOptions?: Readonly<AbortOptions>) {
      const signal = openOptions?.signal ?? options.context.signal
      throwIfAborted(signal)
      if (id !== options.datasetId) {
        throw invalidInput(`Unknown ${options.reader.format} dataset ${id}`)
      }
      return dataset
    },
  })
}

/** Attach each array to its container resource, even when its bytes come from a subrange. */
export const arrayDocument = async (
  context: Readonly<ScientificOpenContext>,
  reader: ScientificReaderDescriptor,
  datasets: readonly {
    readonly id: string
    readonly name: string
    readonly dataset: ScientificDataset
    readonly resources?: readonly Pick<ScientificResource, 'id' | 'source'>[]
  }[],
  metadata: ScientificMetadataObject = {},
  close?: () => void | Promise<void>,
): Promise<ScientificDocument> => {
  const byId = new Map<string, ScientificDataset>()
  const summaries = []
  for (const { id, name, dataset, resources } of datasets) {
    throwIfAborted(context.signal)
    if (byId.has(id)) throw invalidInput(`Duplicate dataset ${id}`)
    const identity = await createScientificDatasetIdentity({
      reader,
      datasetId: id,
      resources: resources ?? [context.primary],
    })
    byId.set(id, identifyScientificDataset(dataset, identity))
    summaries.push(Object.freeze({ id, name, descriptor: dataset.descriptor, identity }))
  }
  return Object.freeze({
    reader: Object.freeze({ id: reader.id, version: reader.version }),
    format: reader.format,
    metadata: normalizeScientificMetadataObject(metadata),
    datasets: Object.freeze(summaries),
    async openDataset(id: string, options?: Readonly<AbortOptions>) {
      throwIfAborted(options?.signal ?? context.signal)
      const dataset = byId.get(id)
      if (!dataset) throw invalidInput(`Unknown ${reader.format} dataset ${id}`)
      return dataset
    },
    ...(close ? { close } : {}),
  })
}
