import { throwIfAborted } from '../abort.ts'
import { normalizeRasterTileRegion } from '../analysis/raster-contracts.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { validateNumericTile } from '../scientific/numeric-tile.ts'
import type {
  GeoAffineTransform,
  GeoPixelRegion,
  GeoPixelRegistration,
  GeoRasterDataset,
  GeoRasterDescriptor,
  GeoSpatialReference,
} from './contracts.ts'
import { geoSpatialReferencesEqual } from './grid.ts'
import type { GeoRasterDocument } from './readers/index.ts'

export type SatelliteLayer =
  | { readonly product: 'ndvi' | 'ndwi'; readonly unit: 'ratio'; readonly data: Float32Array }
  | {
      readonly product: 'true-color' | 'false-color'
      readonly unit: 'reflectance'
      readonly data: Float32Array
    }
  | { readonly product: 'surface-temperature'; readonly unit: 'K'; readonly data: Float32Array }
  | { readonly product: 'cloud-mask'; readonly unit: 'code'; readonly data: Uint8Array }

export type SatelliteProduct = SatelliteLayer['product']

export interface SatelliteRegionRequest {
  readonly region: GeoPixelRegion
  readonly products: readonly SatelliteProduct[]
  /** Exclude cloudy, shadowed and missing quality pixels from all numerical layers. Defaults to false. */
  readonly maskClouds?: boolean
  readonly signal?: AbortSignal
}

export interface SatelliteRegion {
  readonly region: GeoPixelRegion
  /** Transform for local coordinates in the cropped arrays. */
  readonly pixelToWorld: GeoAffineTransform
  readonly pixelRegistration: GeoPixelRegistration
  readonly spatialReference: GeoSpatialReference
  readonly layers: readonly SatelliteLayer[]
}

const maxPixels = 1048576
const recipes = {
  ndvi: ['nir', 'red'],
  ndwi: ['green', 'nir'],
  'true-color': ['red', 'green', 'blue'],
  'false-color': ['nir', 'red', 'green'],
  'surface-temperature': ['temperature'],
  'cloud-mask': ['quality'],
} as const
export type Role = (typeof recipes)[SatelliteProduct][number]
/** Reader ID of `openSentinel2StacScene`. Defined here so `purejsimage/geo` never imports that module. */
export const sentinel2StacReaderId = 'purejsimage/geo/sentinel2-stac'

const landsat = {
  red: 'SR_B4',
  green: 'SR_B3',
  blue: 'SR_B2',
  nir: 'SR_B5',
  temperature: 'ST_B10',
  quality: 'QA_PIXEL',
}
const thematic = {
  blue: 'SR_B1',
  green: 'SR_B2',
  red: 'SR_B3',
  nir: 'SR_B4',
  temperature: 'ST_B6',
  quality: 'QA_PIXEL',
}
export const sentinel: Partial<Record<Role, string>> = {
  red: 'B04',
  green: 'B03',
  blue: 'B02',
  nir: 'B08',
  quality: 'SCL_20m',
}

/** Check a product selection and list the input roles it needs. */
export function satelliteRoles(products: readonly SatelliteProduct[], maskClouds: boolean) {
  if (
    !Array.isArray(products) ||
    products.length < 1 ||
    products.length > 6 ||
    typeof maskClouds !== 'boolean'
  )
    throw invalidInput('Expected one to six satellite products')
  const selected: readonly SatelliteProduct[] = [...products]
  if (new Set(selected).size !== selected.length) throw invalidInput('Duplicate satellite product')
  const roles = new Set<Role>()
  for (const product of selected) {
    if (typeof product !== 'string' || !Object.hasOwn(recipes, product))
      throw invalidInput('Unknown satellite product')
    for (const role of recipes[product]) roles.add(role)
  }
  if (maskClouds) roles.add('quality')
  return roles
}

export function validateGrid(
  base: GeoRasterDescriptor,
  other: GeoRasterDescriptor,
  factor: number,
) {
  const a = base.grid,
    b = other.grid
  const [dx, rx, x, ry, dy, y] = a.pixelToWorld
  const expected = [dx * factor, rx * factor, x, ry * factor, dy * factor, y]
  if (
    a.pixelRegistration === 'unknown' ||
    a.pixelRegistration !== b.pixelRegistration ||
    a.width !== b.width * factor ||
    a.height !== b.height * factor ||
    !geoSpatialReferencesEqual(base.spatialReference, other.spatialReference) ||
    expected.some((v, i) => v !== b.pixelToWorld[i])
  )
    throw invalidInput('Satellite layers must cover the same registered grid')
}

// Read each requested plane once. Tile shapes and row strides can differ across files.
export async function readPlane(
  dataset: GeoRasterDataset,
  region: GeoPixelRegion,
  byte: boolean,
  signal: AbortSignal | undefined,
) {
  const view = dataset.createView({
    levelId: dataset.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands: [0],
  })
  const n = region.width * region.height
  const samples = byte ? new Uint8Array(n) : new Uint16Array(n)
  const seen = new Uint8Array(n)
  let count = 0
  for await (const tile of view.readPixelRegion({ region, ...(signal ? { signal } : {}) })) {
    try {
      throwIfAborted(signal)
      validateNumericTile(tile)
      const left = tile.x - region.x,
        top = tile.y - region.y
      const data = tile.data
      if (
        tile.componentCount !== 1 ||
        !(data instanceof Uint16Array || data instanceof Uint8Array) ||
        data.BYTES_PER_ELEMENT !== samples.BYTES_PER_ELEMENT ||
        left < 0 ||
        top < 0 ||
        left + tile.width > region.width ||
        top + tile.height > region.height
      )
        throw invalidInput('Invalid satellite tile')
      for (let y = 0; y < tile.height; y++) {
        const dest = (top + y) * region.width + left
        const start = y * tile.rowStrideElements
        if (seen.subarray(dest, dest + tile.width).includes(1))
          throw invalidInput('Overlapping satellite tiles')
        seen.fill(1, dest, dest + tile.width)
        samples.set(data.subarray(start, start + tile.width), dest)
      }
      count += tile.width * tile.height
    } finally {
      tile.release()
    }
  }
  throwIfAborted(signal)
  if (count !== n) throw invalidInput('Incomplete satellite window')
  return samples
}

export function qualityWindow(r: GeoPixelRegion) {
  const x = Math.floor(r.x / 2),
    y = Math.floor(r.y / 2)
  return {
    x,
    y,
    width: Math.ceil((r.x + r.width) / 2) - x,
    height: Math.ceil((r.y + r.height) / 2) - y,
  }
}

async function cloudMask(
  ds: GeoRasterDataset,
  region: GeoPixelRegion,
  s2: boolean,
  legacy: boolean,
  signal: AbortSignal | undefined,
) {
  const band = ds.descriptor.bands[0]
  if (!band?.categorical || band.scale !== undefined || band.offset !== undefined)
    throw invalidInput('Expected raw satellite quality codes')
  if (!s2) {
    const mask = new Uint8Array(region.width * region.height)
    const words = await readPlane(ds, region, false, signal)
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? 0
      // QA_PIXEL bits 1, 3 and 4 flag dilation, cloud and shadow. Only OLI uses bit 2 for cirrus.
      mask[i] = word & 1 ? 255 : word & (legacy ? 26 : 30) ? 1 : 0
    }
    return mask
  }
  const scl = qualityWindow(region)
  const values = await readPlane(ds, scl, true, signal)
  return sentinelCloudMask(region, values)
}

export function sentinelCloudMask(region: GeoPixelRegion, values: Uint8Array | Uint16Array) {
  const scl = qualityWindow(region)
  if (values.length !== scl.width * scl.height)
    throw invalidInput('Invalid Sentinel-2 classification window')
  const mask = new Uint8Array(region.width * region.height)
  for (let y = 0; y < region.height; y++) {
    const row = Math.floor((region.y + y) / 2 - scl.y) * scl.width
    for (let x = 0; x < region.width; x++) {
      const code = values[row + Math.floor((region.x + x) / 2) - scl.x] ?? 255
      if (code > 11) throw invalidInput('Unknown Sentinel-2 scene class')
      mask[y * region.width + x] = code < 2 ? 255 : code === 3 || (code >= 8 && code <= 10) ? 1 : 0
    }
  }
  return mask
}

export function calibratedPlane(
  raw: Uint8Array | Uint16Array,
  scale: number,
  offset: number,
  mask?: Uint8Array,
) {
  const data = new Float64Array(raw.length)
  for (let i = 0; i < raw.length; i++) {
    const dn = raw[i] ?? 0
    data[i] = dn === 0 || (mask && mask[i] !== 0) ? NaN : dn * scale + offset
  }
  return data
}

export function difference(left: Float64Array, right: Float64Array) {
  const result = new Float32Array(left.length)
  for (let i = 0; i < left.length; i++) {
    const a = left[i] ?? NaN,
      b = right[i] ?? NaN
    const sum = a + b
    // Opposite calibrated reflectances can leave a residual near machine precision.
    result[i] = Math.abs(sum) <= Number.EPSILON * 4 ? NaN : (a - b) / sum
  }
  return result
}

function composite(red: Float64Array, green: Float64Array, blue: Float64Array) {
  const result = new Float32Array(red.length * 3)
  for (let i = 0, j = 0; i < red.length; i++, j += 3) {
    const r = red[i] ?? NaN,
      g = green[i] ?? NaN,
      b = blue[i] ?? NaN
    if (!Number.isFinite(r + g + b)) {
      result[j] = result[j + 1] = result[j + 2] = NaN
    } else {
      result[j] = r
      result[j + 1] = g
      result[j + 2] = b
    }
  }
  return result
}

/** Analyze a bounded native-resolution window of a Sentinel-2 L2A or Landsat TM, ETM+ or OLI L2 product.
 * Sentinel-2 can come from a SAFE folder or from `openSentinel2StacScene`.
 * Missing measurements are NaN. Mask codes are 0 unflagged, 1 cloud or shadow, 255 unavailable.
 * Composites contain interleaved linear RGB reflectance without display stretching.
 */
export async function analyzeSatelliteRegion(
  document: GeoRasterDocument,
  request: SatelliteRegionRequest,
): Promise<SatelliteRegion> {
  const { signal, maskClouds = false } = request
  throwIfAborted(signal)
  const s2 =
    document.reader.id === 'purejsimage/geo/sentinel2' ||
    document.reader.id === sentinel2StacReaderId
  if (
    (!s2 && document.reader.id !== 'purejsimage/geo/landsat') ||
    document.metadata.calibrationApplied !== false
  )
    throw unsupportedOperation(
      'Expected an unscaled Sentinel-2 Level-2A or Landsat Level-2 product',
    )
  const roles = satelliteRoles(request.products, maskClouds)
  const products: readonly SatelliteProduct[] = [...request.products]
  const region = normalizeRasterTileRegion(request.region)
  if (region.width * region.height > maxPixels)
    throw limitExceeded('Satellite window exceeds 1,048,576 pixels')
  const legacy = !s2 && (document.metadata.sensor === 'TM' || document.metadata.sensor === 'ETM')
  const ids: Partial<Record<Role, string>> = s2 ? sentinel : legacy ? thematic : landsat
  const selected = new Map<Role, GeoRasterDataset>()
  let base: GeoRasterDescriptor | undefined
  for (const role of roles) {
    const id = ids[role]
    if (!id || !document.datasets.some((d) => d.id === id))
      throw unsupportedOperation(`Missing satellite layer ${id ?? role}`)
    const ds = await document.openDataset(id, signal ? { signal } : {})
    throwIfAborted(signal)
    const descriptor = ds.descriptor
    if (
      descriptor.bands.length !== 1 ||
      descriptor.bands[0]?.name !== id ||
      descriptor.sampleType !== (s2 && role === 'quality' ? 'uint8' : 'uint16')
    )
      throw invalidInput('Unexpected satellite band')
    if (role !== 'quality' || !s2) base ??= descriptor
    selected.set(role, ds)
  }
  // Even a mask-only Sentinel-2 request is expressed in 10 m pixels.
  base ??= document.datasets.find((d) => ['B02', 'B03', 'B04', 'B08'].includes(d.id))?.descriptor
  if (!base) throw unsupportedOperation('Expected a native 10 m Sentinel-2 grid')
  normalizeRasterTileRegion(region, base.grid)
  for (const [role, ds] of selected)
    validateGrid(base, ds.descriptor, s2 && role === 'quality' ? 2 : 1)
  const quality = selected.get('quality')
  const mask = quality ? await cloudMask(quality, region, s2, legacy, signal) : undefined
  const planes = new Map<Role, Float64Array>()
  for (const [role, ds] of selected) {
    if (role === 'quality') continue
    const band = ds.descriptor.bands[0]
    if (
      !band ||
      band.categorical ||
      band.scale === undefined ||
      !Number.isFinite(band.scale) ||
      band.scale <= 0 ||
      band.offset === undefined ||
      !Number.isFinite(band.offset) ||
      band.noData !== 0 ||
      (role === 'temperature' && band.unit !== 'K')
    )
      throw invalidInput('Missing satellite calibration')
    const raw = await readPlane(ds, region, false, signal)
    planes.set(role, calibratedPlane(raw, band.scale, band.offset, maskClouds ? mask : undefined))
  }
  function plane(role: Role) {
    const data = planes.get(role)
    if (!data) throw invalidInput(`Missing satellite input ${role}`)
    return data
  }
  const layers = products.map((product): SatelliteLayer => {
    switch (product) {
      case 'ndvi':
      case 'ndwi': {
        const [a, b] = recipes[product]
        return { product, unit: 'ratio', data: difference(plane(a), plane(b)) }
      }
      case 'true-color':
      case 'false-color': {
        const [r, g, b] = recipes[product]
        return { product, unit: 'reflectance', data: composite(plane(r), plane(g), plane(b)) }
      }
      case 'cloud-mask':
        if (!mask) throw invalidInput('Missing quality mask')
        return { product, unit: 'code', data: mask }
      case 'surface-temperature':
        return { product, unit: 'K', data: new Float32Array(plane('temperature')) }
      default:
        throw invalidInput('Unknown satellite product')
    }
  })
  const [a, b, c, d, e, f] = base.grid.pixelToWorld
  return {
    region,
    layers,
    pixelToWorld: [a, b, c + a * region.x + b * region.y, d, e, f + d * region.x + e * region.y],
    pixelRegistration: base.grid.pixelRegistration,
    spatialReference: base.spatialReference,
  }
}

const ramps = {
  ndvi: [
    [90, 50, 25],
    [243, 232, 195],
    [4, 101, 49],
  ],
  ndwi: [
    [128, 87, 46],
    [243, 239, 215],
    [7, 92, 165],
  ],
  'surface-temperature': [
    [29, 53, 133],
    [74, 191, 204],
    [255, 232, 125],
    [201, 42, 32],
  ],
} as const

function byte(v: number) {
  return Math.round(255 * Math.max(0, Math.min(1, v)))
}

/** Render a satellite layer to interleaved RGBA8. The display range never changes the input.
 * Transparent black means unavailable. Masks use black for unflagged and white for cloud or shadow. */
export function renderSatelliteLayer(
  layer: SatelliteLayer,
  range?: readonly [number, number],
): Uint8ClampedArray {
  const { product, data } = layer
  const rgb = product === 'true-color' || product === 'false-color'
  const size = data.length / (rgb ? 3 : 1)
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > maxPixels ||
    !Object.hasOwn(recipes, product) ||
    (product === 'cloud-mask' ? !(data instanceof Uint8Array) : !(data instanceof Float32Array))
  )
    throw invalidInput('Invalid satellite layer')
  if (product === 'cloud-mask' && range !== undefined)
    throw invalidInput('Cannot stretch mask codes')
  const [low, high] =
    range ?? (rgb ? [0, 0.3] : product === 'surface-temperature' ? [270, 330] : [-1, 1])
  if (
    !Number.isFinite(low) ||
    !Number.isFinite(high) ||
    !(high > low) ||
    !Number.isFinite(high - low)
  )
    throw invalidInput('Invalid satellite display range')
  const out = new Uint8ClampedArray(size * 4)
  if (product === 'cloud-mask') {
    for (let i = 0, j = 0; i < size; i++, j += 4) {
      const code = data[i]
      if (code === 255) continue
      if (code !== 0 && code !== 1) throw invalidInput('Invalid cloud mask code')
      out[j] = out[j + 1] = out[j + 2] = code * 255
      out[j + 3] = 255
    }
  } else if (rgb) {
    for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
      const r = data[i] ?? NaN,
        g = data[i + 1] ?? NaN,
        b = data[i + 2] ?? NaN
      if (!Number.isFinite(r + g + b)) continue
      out[j] = byte((r - low) / (high - low))
      out[j + 1] = byte((g - low) / (high - low))
      out[j + 2] = byte((b - low) / (high - low))
      out[j + 3] = 255
    }
  } else {
    const ramp = ramps[product]
    for (let i = 0, j = 0; i < size; i++, j += 4) {
      const v = data[i] ?? NaN
      if (!Number.isFinite(v)) continue
      const position = Math.max(0, Math.min(1, (v - low) / (high - low))) * (ramp.length - 1)
      const k = Math.min(ramp.length - 2, Math.floor(position))
      const a = ramp[k],
        b = ramp[k + 1]
      if (!a || !b) throw invalidInput('Invalid satellite color stop')
      const t = position - k
      out[j] = Math.round(a[0] + (b[0] - a[0]) * t)
      out[j + 1] = Math.round(a[1] + (b[1] - a[1]) * t)
      out[j + 2] = Math.round(a[2] + (b[2] - a[2]) * t)
      out[j + 3] = 255
    }
  }
  return out
}
