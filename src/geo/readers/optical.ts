import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { ScientificDataset, ScientificMetadataObject } from '../../scientific/dataset.ts'
import {
  arrayDocument,
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReaderDescriptor,
  type ScientificResource,
} from '../../scientific/reader.ts'
import { readExactly } from '../../source.ts'
import type {
  GeoAffineTransform,
  GeoCategory,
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
  async function resolve(relative: string): Promise<ScientificResource>
  async function resolve(
    relative: string,
    optional: boolean,
  ): Promise<ScientificResource | undefined>
  async function resolve(relative: string, optional = false) {
    throwIfAborted(context.signal)
    const name = normalizeScientificRelativeName(prefix + relative)
    const resource = await companions?.resolve({ kind: 'relative-name', name }, context)
    if (!resource && optional) return undefined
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
  return resolve
}

export interface OpticalBand {
  readonly id: string
  readonly dataset: ScientificDataset
  readonly resources: readonly ScientificResource[]
  readonly storage: GeoRasterLevel['storage']
  readonly spatialReference: GeoSpatialReference
  readonly transform: GeoAffineTransform
  readonly registration?: 'pixel-is-area' | 'pixel-is-point'
  readonly calibration?: { readonly scale: number; readonly offset: number; readonly unit?: string }
  readonly noData?: number
  readonly categories?: readonly GeoCategory[]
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
  if (!bands.some((band) => /^(?:SR_)?B\d/u.test(band.id)))
    throw invalidInput('No supported reflectance bands')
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
    const { id, calibration, spatialReference, storage, noData, categories } = band
    const dataType = band.dataset.descriptor.sampleType
    if (dataType !== 'uint8' && dataType !== 'uint16' && dataType !== 'int16')
      throw invalidInput('Unexpected optical sample type')
    const mask = band.color === 'mask'
    if (mask === Boolean(calibration)) throw invalidInput('Invalid optical band calibration')
    const grid = createGeoDatasetFromScientific(await arrays.openDataset(id), {
      id,
      pixelToWorld: band.transform,
      pixelRegistration: band.registration ?? 'pixel-is-area',
      spatialReference,
      storage,
      sourceFormat: { id: descriptor.id, name: descriptor.format },
      noData: noData === undefined ? { kind: 'none' } : { kind: 'scalar', value: noData },
      formatEvidence: { ...metadata, band: id, ...calibration },
      bands: [
        {
          sourceComponentIndex: 0,
          name: id,
          dataType,
          colorInterpretation: band.color,
          categorical: mask,
          ...(noData === undefined ? {} : { noData }),
          ...(categories ? { categories } : {}),
          ...calibration,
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
      if (!grid) throw invalidInput('Unknown optical band')
      return grid
    },
    ...(close ? { close } : {}),
  })
}
