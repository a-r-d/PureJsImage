import { combineAbortSignals, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { GeoColorInterpretation } from '../contracts.ts'
import {
  type Role,
  type SatelliteProduct,
  satelliteRoles,
  sentinel,
  sentinel2StacReaderId,
} from '../satellite.ts'
import { openStacAsset, type StacAssetOptions, type StacItem } from '../stac.ts'
import { createGeoTiffReader } from './geotiff.ts'
import type { GeoRasterDocument } from './index.ts'
import { nativeOpticalPlane, type OpticalBand, opticalDocument } from './optical.ts'

const descriptor = Object.freeze({
  id: sentinel2StacReaderId,
  version: '1.0.0',
  format: 'Sentinel-2 Level-2A STAC COGs',
  extensions: Object.freeze([]),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ resources: 'companion-set', regionReads: true }),
})
// Admit full 10980 by 10980 band files. Only requested windows are read.
const reader = createGeoTiffReader({ limits: { maxInputBytes: 536870912, maxPixels: 130000000 } })
// Earth Search asset key and color for each analysis input.
const assets: Partial<Record<Role, readonly [string, GeoColorInterpretation]>> = {
  red: ['red', 'red'],
  green: ['green', 'green'],
  blue: ['blue', 'blue'],
  nir: ['nir', 'nir'],
  quality: ['scl', 'mask'],
}

export interface Sentinel2StacSceneOptions extends StacAssetOptions {
  /** Open only the assets these products need. Include `cloud-mask` to screen clouds.
   * Defaults to every Sentinel-2 product. */
  readonly products?: readonly SatelliteProduct[]
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

// Use only the item's own coefficients. Scene classes must stay unscaled codes.
// `offsetApplied` drops the declared offset from the calibration but keeps it for file checks.
function declared(item: StacItem, key: string, quality: boolean, offsetApplied: boolean) {
  const asset = item.assets.get(key)
  if (!asset) throw unsupportedOperation(`Missing STAC asset ${key}`)
  const bands = asset.fields['raster:bands']
  const band = Array.isArray(bands) && bands.length === 1 ? bands[0] : undefined
  if (!record(band) || band.nodata !== 0 || band.data_type !== (quality ? 'uint8' : 'uint16'))
    throw invalidInput(`Expected one ${key} raster:bands entry with nodata 0`)
  const { scale, offset } = band
  if (quality) {
    if ((scale ?? 1) !== 1 || (offset ?? 0) !== 0) throw invalidInput('Expected unscaled SCL codes')
    return { type: 'uint8' as const }
  }
  if (
    typeof scale !== 'number' ||
    !Number.isFinite(scale) ||
    scale <= 0 ||
    typeof offset !== 'number' ||
    !Number.isFinite(offset)
  )
    throw invalidInput(`Missing ${key} raster:bands scale or offset`)
  return {
    type: 'uint16' as const,
    stated: { scale, offset },
    calibration: { scale, offset: offsetApplied ? 0 : offset },
  }
}

/** Open the band COGs of an Earth Search `sentinel-2-c1-l2a` or `sentinel-2-l2a` item for
 * `analyzeSatelliteRegion`. Each asset uses its own `raster:bands` scale, offset and nodata.
 * `sentinel-2-l2a` items must set `earthsearch:boa_offset_applied`, and their declared offset is
 * not applied again. Only selected assets are opened. */
export async function openSentinel2StacScene(
  item: StacItem,
  options: Sentinel2StacSceneOptions,
): Promise<GeoRasterDocument> {
  const { openSignal, lifetimeSignal } = options
  const signal = combineAbortSignals(openSignal, lifetimeSignal)
  throwIfAborted(signal)
  if (item.collection !== 'sentinel-2-c1-l2a' && item.collection !== 'sentinel-2-l2a')
    throw unsupportedOperation('Expected a sentinel-2-c1-l2a or sentinel-2-l2a STAC item')
  // The older collection stores values with the BOA offset already applied, yet still declares
  // that offset in raster:bands. Its items record this, so the offset is not applied twice.
  const offsetApplied = item.collection === 'sentinel-2-l2a'
  if (offsetApplied && item.properties['earthsearch:boa_offset_applied'] !== true)
    throw unsupportedOperation(
      'Expected earthsearch:boa_offset_applied in a sentinel-2-l2a item. Use sentinel-2-c1-l2a.',
    )
  const roles = satelliteRoles(
    options.products ?? ['ndvi', 'ndwi', 'true-color', 'false-color', 'cloud-mask'],
    false,
  )
  // A mask alone is still reported on the 10 m grid.
  if (roles.size === 1 && roles.has('quality')) roles.add('red')
  // Check all metadata before the first request.
  const selected = [...roles].map((role) => {
    const id = sentinel[role],
      layer = assets[role]
    if (!id || !layer) throw unsupportedOperation(`Missing satellite layer ${role}`)
    const [key, color] = layer
    return { id, key, color, ...declared(item, key, color === 'mask', offsetApplied) }
  })
  const hrefs = new Set(selected.map(({ key }) => item.assets.get(key)?.href))
  if (hrefs.size !== selected.length) throw invalidInput('Sentinel-2 assets share a file')
  const docs: GeoRasterDocument[] = []
  const close = async () => {
    for (const doc of docs.splice(0)) await doc.close?.()
  }
  try {
    const bands: OpticalBand[] = []
    for (const { id, key, color, type, stated, calibration } of selected) {
      const resource = {
        id: key,
        name: `${key}.tif`,
        source: await openStacAsset(item, key, options),
      }
      const doc = await reader.open({ primary: resource, ...(signal ? { signal } : {}) })
      docs.push(doc)
      const first = doc.datasets[0]
      if (!first || doc.datasets.length !== 1)
        throw invalidInput(`Expected one Sentinel-2 ${key} image`)
      const { grid, spatialReference, sampleType, levels, bands: channels, axes } = first.descriptor
      const band = channels[0],
        level = levels[0],
        registration = grid.pixelRegistration
      // The file may repeat the STAC coefficients and nodata but must not contradict them.
      const scale = stated?.scale ?? 1,
        offset = stated?.offset ?? 0
      if (
        !band ||
        !level ||
        channels.length !== 1 ||
        axes.length ||
        sampleType !== type ||
        registration === 'unknown' ||
        (band.scale ?? scale) !== scale ||
        (band.offset ?? offset) !== offset ||
        (grid.noData.kind !== 'none' && (grid.noData.kind !== 'scalar' || grid.noData.value !== 0))
      )
        throw invalidInput(`Sentinel-2 ${key} file disagrees with its STAC metadata`)
      const ds = await doc.openDataset(first.id, signal ? { signal } : {})
      bands.push({
        id,
        dataset: nativeOpticalPlane(ds.scientificDataset, 0, 'Sentinel-2'),
        resources: [resource],
        storage: level.storage,
        spatialReference,
        transform: grid.pixelToWorld,
        registration,
        noData: 0,
        color,
        ...(calibration ? { calibration } : {}),
      })
    }
    const primary = bands[0]?.resources[0]
    if (!primary) throw invalidInput('No Sentinel-2 assets selected')
    return await opticalDocument(
      { primary, ...(lifetimeSignal ? { signal: lifetimeSignal } : {}) },
      descriptor,
      bands,
      { productId: item.id, valueDomain: 'raw digital numbers', calibrationApplied: false },
      close,
    )
  } catch (error) {
    await close()
    throw error
  }
}
