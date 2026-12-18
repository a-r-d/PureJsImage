import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import type { ScientificDataset, ScientificMetadataObject } from '../../scientific/dataset.ts'
import {
  arrayDocument,
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReaderDescriptor,
  type ScientificResource,
} from '../../scientific/reader.ts'
import type {
  GeoAffineTransform,
  GeoColorInterpretation,
  GeoRasterLevel,
  GeoSpatialReference,
} from '../contracts.ts'
import type { GeoRasterDocument } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'

export async function metadataText(context: ScientificOpenContext, resource: ScientificResource) {
  throwIfAborted(context.signal)
  if (resource.source.size > 2 * 1024 * 1024)
    throw limitExceeded('Satellite metadata exceeds 2 MiB')
  const bytes = await readExactly(resource.source, 0, resource.source.size, context)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw invalidInput('Expected UTF-8 satellite metadata')
  }
}

export function productFiles(context: ScientificOpenContext) {
  const { primary, companions } = context
  const path = normalizeScientificRelativeName(primary.name)
  const prefix = path.slice(0, path.lastIndexOf('/') + 1)
  const seen = new Set([primary.id])
  return async (relative: string) => {
    throwIfAborted(context.signal)
    const name = normalizeScientificRelativeName(prefix + relative)
    const resource = await companions?.resolve({ kind: 'relative-name', name }, context)
    if (
      !resource ||
      seen.has(resource.id) ||
      (resource.name !== undefined &&
        resource.name !== name &&
        resource.name !== name.split('/').pop())
    )
      throw invalidInput(`Missing or mismatched product companion ${name}`)
    seen.add(resource.id)
    return resource
  }
}

export interface OpticalBand {
  readonly id: string
  readonly dataset: ScientificDataset
  readonly resources: readonly ScientificResource[]
  readonly storage: GeoRasterLevel['storage']
  readonly spatialReference: GeoSpatialReference
  readonly transform: GeoAffineTransform
  readonly scale: number
  readonly offset: number
  readonly color: GeoColorInterpretation
}

// Retain a separate grid per native band. No resampling, stacking or
// radiometric conversion is implicit in a DN read.
export async function opticalDocument(
  context: ScientificOpenContext,
  descriptor: ScientificReaderDescriptor,
  bands: readonly OpticalBand[],
  metadata: ScientificMetadataObject,
  close?: () => Promise<void>,
): Promise<GeoRasterDocument> {
  if (!bands.length) throw invalidInput('No supported reflectance bands')
  const arrays = await arrayDocument(
    context,
    descriptor,
    bands.map(({ id, dataset, resources }) => ({ id, name: id, dataset, resources })),
    metadata,
    close,
  )
  const grids = new Map<string, ReturnType<typeof createGeoDatasetFromScientific>>()
  const datasets = []
  for (const band of bands) {
    const { id, scale, offset, spatialReference, storage } = band
    const grid = createGeoDatasetFromScientific(await arrays.openDataset(id), {
      id,
      pixelToWorld: band.transform,
      pixelRegistration: 'pixel-is-area',
      spatialReference,
      storage,
      sourceFormat: { id: descriptor.id, name: descriptor.format },
      noData: { kind: 'scalar', value: 0 },
      formatEvidence: { ...metadata, band: id, scale, offset },
      bands: [
        {
          sourceComponentIndex: 0,
          name: id,
          dataType: 'uint16',
          colorInterpretation: band.color,
          categorical: false,
          noData: 0,
          scale,
          offset,
        },
      ],
    })
    grids.set(id, grid)
    datasets.push(
      Object.freeze({
        id,
        name: id,
        descriptor: grid.descriptor,
        diagnostics: grid.descriptor.diagnostics,
      }),
    )
  }
  return Object.freeze({
    reader: arrays.reader,
    format: descriptor.format,
    metadata: arrays.metadata,
    datasets: Object.freeze(datasets),
    async openDataset(id: string, options?: { readonly signal?: AbortSignal }) {
      throwIfAborted(options?.signal ?? context.signal)
      const grid = grids.get(id)
      if (!grid) throw invalidInput('Unknown reflectance band')
      return grid
    },
    ...(close ? { close } : {}),
  })
}
