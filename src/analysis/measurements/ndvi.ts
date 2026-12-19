import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { descriptor } from '../../geo/readers/sentinel2-safe-descriptor.ts'
import {
  calibratedPlane,
  difference,
  qualityWindow,
  sentinelCloudMask,
} from '../../geo/satellite.ts'
import {
  arrayValue,
  finiteNumber,
  positiveInteger,
  recordValue,
  type ScientificAxisDescriptor,
} from '../../scientific/dataset.ts'
import type {
  MeasurementArrays,
  MeasurementDefinition,
  NdviSelection,
  PreparedMeasurement,
  SentinelBand,
  SentinelGrid,
} from './model.ts'
import { maxChannels, maxPixels, maxSubsetBytes, type NdviRequest } from './request.ts'
import type { MeasurementLimits } from './source.ts'

export const sentinelReader = Object.freeze({ id: descriptor.id, version: descriptor.version })

export function sentinelGrid(value: unknown, resolution: 10 | 20): SentinelGrid {
  const grid = recordValue(value, 'Sentinel-2 grid')
  const width = positiveInteger(grid.width, 'Band width')
  const height = positiveInteger(grid.height, 'Band height')
  const epsg = positiveInteger(grid.epsg, 'UTM code')
  const transform = arrayValue(grid.pixelToWorld, 'Sentinel-2 grid transform')
  const x = finiteNumber(transform[2], 'Upper left easting')
  const y = finiteNumber(transform[5], 'Upper left northing')
  if (
    grid.pixelRegistration !== 'pixel-is-area' ||
    (Math.floor(epsg / 100) !== 326 && Math.floor(epsg / 100) !== 327) ||
    epsg % 100 < 1 ||
    epsg % 100 > 60 ||
    transform.length !== 6 ||
    transform[0] !== resolution ||
    transform[1] !== 0 ||
    transform[3] !== 0 ||
    transform[4] !== -resolution ||
    !Number.isSafeInteger(width * height) ||
    !Number.isFinite(x + width * resolution) ||
    !Number.isFinite(y - height * resolution)
  )
    throw invalidInput('Expected a north-up Sentinel-2 UTM area grid')
  return Object.freeze({
    width,
    height,
    epsg,
    pixelRegistration: 'pixel-is-area',
    pixelToWorld: Object.freeze([resolution, 0, x, 0, -resolution, y] as const),
  })
}

export function sentinelAxes(
  grid: SentinelGrid,
): readonly [ScientificAxisDescriptor, ScientificAxisDescriptor] {
  const [dx, , x, , , y] = grid.pixelToWorld
  const axis = (
    id: 'x' | 'y',
    length: number,
    corner: number,
    step: number,
  ): ScientificAxisDescriptor =>
    Object.freeze({
      id,
      kind: 'space',
      length,
      unit: 'm',
      coordinates: Object.freeze({ type: 'linear', origin: corner + step / 2, step }),
      calibration: Object.freeze({
        kind: 'sidecar',
        resourceId: 'tile',
        locator: 'Tile_Geocoding.Geoposition',
        formula: 'corner + (index + 0.5) * pixel size',
      }),
    })
  return Object.freeze([axis('x', grid.width, x, dx), axis('y', grid.height, y, -dx)])
}

export function sentinelBand(id: 'B04' | 'B08', value: unknown): SentinelBand {
  const band = recordValue(value, 'Sentinel-2 reflectance band')
  const scale = finiteNumber(band.scale, 'Reflectance scale')
  const offset = finiteNumber(band.offset, 'Reflectance offset')
  if (scale <= 0 || scale > 1 || !Number.isFinite(offset + 65535 * scale) || band.noData !== 0)
    throw invalidInput('Invalid Sentinel-2 BOA calibration or nodata')
  return Object.freeze({
    id,
    sampleType: 'uint16',
    noData: 0,
    scale,
    offset,
    calibrationApplied: false,
    unit: 'reflectance',
    source: 'primary',
    locator: 'BOA_QUANTIFICATION_VALUE, BOA_ADD_OFFSET',
  })
}

type NdviDefinition = MeasurementDefinition & {
  readonly request: NdviRequest
  readonly selection: NdviSelection
}

export function ndviDefinition(
  request: NdviRequest,
  grid: SentinelGrid,
  bands: NdviSelection['bands'],
  storage: readonly unknown[],
): NdviDefinition {
  const { roi, maskClouds } = request
  const { x, y, width, height } = roi
  if (x + width > grid.width || y + height > grid.height)
    throw invalidInput('NDVI region is outside the 10 m grid')
  const quality = maskClouds
    ? ({ id: 'SCL_20m', roi: qualityWindow(roi), excluded: [0, 1, 3, 8, 9, 10] } as const)
    : null
  const ids = quality ? (['B04', 'B08', 'SCL_20m'] as const) : (['B04', 'B08'] as const)
  let minimumExecutionReads = 0
  let minimumExecutionBytes = 0
  const tiles = ids.map((id, index) => {
    const tile = recordValue(storage[index], 'Sentinel-2 JP2 tiles')
    const tileWidth = positiveInteger(tile.tileWidth, 'Tile width')
    const tileHeight = positiveInteger(tile.tileHeight, 'Tile height')
    const factor = id === 'SCL_20m' ? 2 : 1
    const region = id === 'SCL_20m' && quality ? quality.roi : roi
    const indexed =
      Math.ceil(grid.width / factor / tileWidth) * Math.ceil(grid.height / factor / tileHeight)
    if (
      grid.width % factor ||
      grid.height % factor ||
      tileWidth * tileHeight > 4194304 ||
      indexed > 4096
    )
      throw invalidInput('Invalid Sentinel-2 tile or quality grid')
    const cols = Math.ceil((region.x + region.width) / tileWidth) - Math.floor(region.x / tileWidth)
    const rows =
      Math.ceil((region.y + region.height) / tileHeight) - Math.floor(region.y / tileHeight)
    const selected = cols * rows
    // At least one SOT header per tile, EOC and one sized part per touched tile.
    minimumExecutionReads += indexed + 1 + selected
    minimumExecutionBytes += 12 * indexed + 2 + 14 * selected
    return { id, tileWidth, tileHeight, indexed, selected }
  })
  const [, , east, , , north] = grid.pixelToWorld
  return {
    reader: sentinelReader,
    request,
    spatialAxes: sentinelAxes(grid),
    selection: {
      kind: 'ndvi',
      grid,
      regionPixelToWorld: [10, 0, east + 10 * x, 0, -10, north - 10 * y],
      selectedIndices: [3, 7],
      sampleType: 'uint16',
      bands,
      quality,
      invalid: 'nodata-or-excluded-or-absolute-sum-at-most-four-epsilons',
      outputs: [{ name: 'ndvi', unit: 'ratio' }],
      tiles,
      minimumExecutionReads,
      minimumExecutionBytes,
    },
  }
}

export function ndviSpecification(
  definition: NdviDefinition,
  identityBytesPerPass: number,
  limits: Required<MeasurementLimits>,
  scope: 'full' | 'preview' = 'full',
): PreparedMeasurement['specification'] {
  const {
    request: {
      roi: { width, height },
    },
    selection,
  } = definition
  const pixels = width * height
  const quality = selection.quality?.roi
  const classBytes = quality ? quality.width * quality.height : 0
  const selectedSampleBytes = pixels * 4 + classBytes
  // Two raw bands, their calibrated planes and optional raw and expanded SCL.
  // The per-plane coverage bitmap dies before the calibrated planes are allocated.
  const maxKernelBytes = 20 * pixels + classBytes + (quality ? pixels : 0)
  if (scope === 'full' && identityBytesPerPass > limits.maxIdentityBytes)
    throw limitExceeded('Measurement exceeds maxIdentityBytes')
  if (maxKernelBytes > limits.maxWorkingBytes)
    throw limitExceeded('NDVI region exceeds maxWorkingBytes')
  if (
    selection.minimumExecutionReads > limits.maxExecutionReads ||
    selection.minimumExecutionBytes > limits.maxExecutionBytes
  )
    throw limitExceeded('Sentinel-2 tile scan lower bound exceeds the execution budget')
  const access = {
    strategy: 'jp2-tile-part-scan',
    maxTileWidth: width,
    maxTileHeight: height,
    maxReadBytes: Math.min(16 * 1024 * 1024, limits.maxExecutionBytes),
    maxKernelBytes,
    maxInFlight: 1,
  } as const
  const forecast = { estimatedExecutionReads: null, estimatedExecutionBytes: null }
  return {
    ...definition,
    output: {
      axes: ['product', 'y', 'x'],
      shape: [1, height, width],
      sampleType: 'float32',
      mask: 'uint8',
      absoluteTolerance: 0,
      relativeTolerance: 0,
    },
    access,
    withSubset: { ...access, ...forecast },
    costs: {
      identityBytesPerPass,
      identityPasses: 2,
      selectedSampleBytes,
      outputBytesWithMask: pixels * 5,
      ...forecast,
      estimatedMilliseconds: null,
      readerWorkingBytes: null,
    },
    limits: { ...limits, maxPixels, maxSelectedChannels: maxChannels, maxSubsetBytes },
    warnings: [
      'Each selected JP2 requires a tile-part header scan. The exact number of parts and encoded tile lengths are unknown until execution.',
      'Two full identity passes cover the product and tile XML, B04, B08 and the SCL band only if requested. JPEG 2000 decoder memory and wall time are unknown.',
    ],
  }
}

export function calculateNdvi(
  definition: NdviDefinition,
  red: Uint16Array,
  nir: Uint16Array,
  classes: Uint8Array | undefined,
): MeasurementArrays {
  const {
    request: { roi },
    selection: {
      bands: [a, b],
      quality,
    },
  } = definition
  if (
    Boolean(classes) !== Boolean(quality) ||
    red.length !== roi.width * roi.height ||
    nir.length !== red.length
  )
    throw invalidInput('NDVI input planes or scene classes differ from the selection')
  const excluded = classes && sentinelCloudMask(roi, classes)
  const values = difference(
    calibratedPlane(nir, b.scale, b.offset, excluded),
    calibratedPlane(red, a.scale, a.offset, excluded),
  )
  const mask = new Uint8Array(values.length)
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) mask[i] = 1
  return { values, mask }
}

export function restoreNdvi(job: Record<string, unknown>, request: NdviRequest) {
  const saved = recordValue(job.selection, 'NDVI selection')
  const bands = arrayValue(saved.bands, 'NDVI bands')
  const definition = ndviDefinition(
    request,
    sentinelGrid(saved.grid, 10),
    [sentinelBand('B04', bands[0]), sentinelBand('B08', bands[1])],
    arrayValue(saved.tiles, 'JP2 tiles'),
  )
  function replay(arrays: MeasurementArrays, options: AbortOptions) {
    throwIfAborted(options.signal)
    const { samples, classes } = arrays
    const pixels = request.roi.width * request.roi.height
    if (!(samples instanceof Uint16Array) || samples.length !== pixels * 2)
      throw invalidInput('Expected interleaved uint16 red and NIR samples')
    const red = new Uint16Array(pixels)
    const nir = new Uint16Array(pixels)
    for (let i = 0; i < pixels; i++) {
      red[i] = samples[2 * i] ?? 0
      nir[i] = samples[2 * i + 1] ?? 0
    }
    return calculateNdvi(definition, red, nir, classes)
  }
  return { definition, replay }
}
