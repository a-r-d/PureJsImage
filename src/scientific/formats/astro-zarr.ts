import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { discoverZarrRoot, normalizeZarrObjectPath, type ZarrStoreLimits } from '../../zarr/core.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
} from '../dataset.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { singleDatasetDocument } from '../readers/shared.ts'
import { arrayUnit, readSkyAxes } from './astro-zarr-coordinates.ts'

import { createZarrRasterDataset } from './zarr-raster.ts'

export interface AstroZarrLimits extends ZarrStoreLimits {
  /** Aggregate number of coordinate values materialized during open. */
  readonly maxCoordinateValues: number
  /** Aggregate number of coordinate storage chunks or outer shards at open. */
  readonly maxCoordinateChunks: number
  /** Maximum bytes in one output block. Transposed planes also need one block of scratch. */
  readonly maxRegionBytes: number
  readonly rowsPerBlock: number
}

export const openSkyStore = async (
  context: Readonly<ScientificOpenContext>,
  limits: Readonly<AstroZarrLimits>,
) => {
  const { primary, companions, signal } = context
  throwIfAborted(signal)
  if (companions === undefined)
    throw invalidInput('Astronomy Zarr requires a directory of companion objects')
  const name = normalizeZarrObjectPath(primary.name)
  const leaf = name.slice(name.lastIndexOf('/') + 1)
  if (leaf !== '.zgroup' && leaf !== 'zarr.json') {
    throw unsupportedOperation('Astronomy Zarr requires a group .zgroup or zarr.json')
  }
  const root = await discoverZarrRoot(
    {
      async resolve(relative, readSignal) {
        throwIfAborted(readSignal)
        if (relative === name) return primary
        const object = await companions.resolve(
          { kind: 'relative-name', name: relative },
          readSignal ? { signal: readSignal } : {},
        )
        throwIfAborted(readSignal)
        return object
      },
    },
    name,
    limits,
    signal,
  )
  const { store, format } = root
  try {
    if (root.nodeType !== 'group') throw unsupportedOperation('Astronomy Zarr requires a group')
    if ((format === 2) !== (leaf === '.zgroup')) {
      throw invalidInput('Astronomy Zarr group name is inconsistent with its format')
    }
    const group = root.metadata.attributes
    if (group.ome !== undefined || group.multiscales !== undefined || group.omero !== undefined) {
      throw unsupportedOperation('Astronomy Zarr does not interpret OME or multiscale groups')
    }
    return { store, format, group }
  } catch (error) {
    await store.close()
    throw error
  }
}

export const openAstroZarr = async (
  context: Readonly<ScientificOpenContext>,
  reader: ScientificReaderDescriptor,
  arrayPath: string,
  limits: Readonly<AstroZarrLimits>,
): Promise<ScientificDocument> => {
  const { signal } = context
  const { store, format, group } = await openSkyStore(context, limits)
  try {
    const image = await store.openArray(arrayPath, signal)
    const unit = arrayUnit(image)
    const variable =
      typeof image.attributes.long_name === 'string' ? image.attributes.long_name : arrayPath
    const { axes, metadataPaths, coordinateAttributes } = await readSkyAxes(
      store,
      image,
      limits,
      signal,
    )
    const metadata = normalizeScientificMetadataObject({
      zarrFormat: format,
      path: arrayPath,
      chunkShape: image.chunkShape,
      groupAttributes: group,
      attributes: image.attributes,
      coordinateAttributes,
    })
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      components: [
        { id: 'value', kind: 'scalar', name: variable, ...(unit === undefined ? {} : { unit }) },
      ],
      sampleType: image.dataType,
      metadata,
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'any-axis-pair' },
        seriesReads: { kind: 'any-axis' },
      },
    })
    if (format === 2)
      metadataPaths.push('.zgroup', '.zattrs', `${arrayPath}/.zarray`, `${arrayPath}/.zattrs`)
    else metadataPaths.push('zarr.json', `${arrayPath}/zarr.json`)
    const lifetime = new AbortController()
    const document = await singleDatasetDocument({
      context,
      reader,
      datasetId: arrayPath,
      datasetName: variable,
      metadata,
      dataset: createZarrRasterDataset(store, image, descriptor, lifetime.signal, limits),
      resources: await store.identityResources(metadataPaths, signal),
    })
    throwIfAborted(signal)
    return Object.freeze({
      ...document,
      async openDataset(id: string, options?: Readonly<AbortOptions>) {
        throwIfAborted(lifetime.signal)
        return document.openDataset(id, options)
      },
      close() {
        lifetime.abort(invalidInput('Astronomy Zarr document is closed'))
        return store.close()
      },
    })
  } catch (error) {
    await store.close()
    throw error
  }
}
