import { invalidInput, unsupportedOperation } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../../scientific/dataset.ts'
import { readExactly } from '../../source.ts'
import type { GeoColorInterpretation } from '../contracts.ts'
import { geoTiffReader } from './geotiff.ts'
import type { GeoRasterDocument, GeoRasterReader } from './index.ts'
import { metadataText, type OpticalBand, opticalDocument, productFiles } from './optical.ts'
import { decimal } from './terrain-grid.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/landsat',
  version: '1.0.0',
  format: 'Landsat Collection 2 Level-2',
  extensions: Object.freeze(['txt']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ resources: 'companion-set', regionReads: true }),
})
const root = 'LANDSAT_METADATA_FILE'

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const list = (v: unknown): v is readonly unknown[] => Array.isArray(v)

// Collection 2 coefficients describe original DNs, not a display rendering
// or downsampled overview. Keep only the native plane.
function nativePlane(image: ScientificDataset, noData: number | undefined): ScientificDataset {
  const d = image.descriptor
  const info = d.metadata?.['purejsimage:tiff']
  const pages = record(info) ? info.pages : undefined
  const page = list(pages) && pages.length === 1 ? pages[0] : undefined
  if (!record(page) || page.photometric !== 1 || !list(page.tags))
    throw unsupportedOperation('Expected one BlackIsZero Landsat image')
  for (const tag of page.tags) {
    if (!record(tag) || tag.tag !== 274) continue
    const values = record(tag.value) ? tag.value.values : undefined
    if (!list(values) || values.length !== 1 || values[0] !== 1)
      throw unsupportedOperation('Expected top-left Landsat orientation')
  }
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: d.axes,
    sampleType: d.sampleType,
    components: d.components,
    ...(noData === undefined ? {} : { noDataValue: noData }),
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
    ...(d.metadata ? { metadata: d.metadata } : {}),
  })
  return {
    descriptor,
    readPlane(request) {
      return image.readPlane(normalizeScientificPlaneReadRequest(descriptor, request))
    },
  }
}
// The same keywords also occur in the Level-1 groups. Never take a scale
// or file name from an unqualified global key search.
function fields(text: string) {
  const groups = new Map<string, Map<string, string>>()
  let group = '',
    started = false,
    closed = false,
    ended = false
  for (const line of text.split(/\r?\n/u)) {
    const entry = line.trim()
    if (!entry) continue
    if (ended) throw invalidInput('Data after Landsat END')
    if (entry === 'END' && closed) {
      ended = true
      continue
    }
    const match = /^([A-Z][A-Z0-9_]*)\s*=\s*(?:"([^"]*)"|([^"\s]+))$/u.exec(entry)
    const key = match?.[1],
      v = match?.[2] ?? match?.[3]
    if (!key || !v || closed) throw invalidInput('Invalid Landsat MTL record')
    if (key === 'GROUP') {
      if (!started) {
        if (v !== root) throw invalidInput('Expected Landsat metadata')
        started = true
        continue
      }
      if (group || v === root || groups.has(v)) throw invalidInput('Invalid Landsat group')
      group = v
      groups.set(v, new Map())
    } else if (key === 'END_GROUP') {
      if (!started || v !== (group || root)) throw invalidInput('Unmatched Landsat group')
      if (!group) closed = true
      group = ''
    } else {
      const entries = groups.get(group)
      if (!entries || entries.has(key)) throw invalidInput('Ambiguous Landsat field')
      entries.set(key, v)
    }
  }
  if (!ended) throw invalidInput('Incomplete Landsat metadata')
  return (id: string, key: string) => groups.get(id)?.get(key)
}

/** Interpret the raw Collection 2 Landsat 8/9 QA_PIXEL flags. Confidence fields retain their two-bit codes. */
export function decodeLandsatPixelQuality(word: number) {
  if (!Number.isInteger(word) || word < 0 || word > 65535)
    throw invalidInput('Expected a uint16 Landsat QA_PIXEL sample')
  return {
    fill: Boolean(word & 1),
    dilatedCloud: Boolean(word & 2),
    cirrus: Boolean(word & 4),
    cloud: Boolean(word & 8),
    cloudShadow: Boolean(word & 16),
    snow: Boolean(word & 32),
    clear: Boolean(word & 64),
    water: Boolean(word & 128),
    cloudConfidence: (word >>> 8) & 3,
    cloudShadowConfidence: (word >>> 10) & 3,
    snowConfidence: (word >>> 12) & 3,
    cirrusConfidence: word >>> 14,
  }
}

/** Collection 2 QA_RADSAT flags for OLI. Band 9 occupies bit 8. */
export function decodeLandsatRadiometricSaturation(word: number) {
  if (!Number.isInteger(word) || word < 0 || word > 65535)
    throw invalidInput('Expected a uint16 Landsat QA_RADSAT sample')
  const saturatedBands: number[] = []
  for (let band = 1; band <= 9; band++)
    if (band !== 8 && word & (1 << (band - 1))) saturatedBands.push(band)
  return { saturatedBands, terrainOcclusion: Boolean(word & 2048) }
}

/** Collection 2 SR_QA_AEROSOL. Level retains the original two-bit code. */
export function decodeLandsatAerosolQuality(word: number) {
  if (!Number.isInteger(word) || word < 0 || word > 255)
    throw invalidInput('Expected a uint8 Landsat SR_QA_AEROSOL sample')
  return {
    fill: Boolean(word & 1),
    validRetrieval: Boolean(word & 2),
    water: Boolean(word & 4),
    interpolated: Boolean(word & 32),
    level: word >>> 6,
  }
}

const colors: readonly GeoColorInterpretation[] = [
  'other',
  'blue',
  'green',
  'red',
  'nir',
  'swir',
  'swir',
]
interface BandSpec {
  id: string
  key: string
  type: 'uint16' | 'uint8' | 'int16'
  color: GeoColorInterpretation
  calibration?: NonNullable<OpticalBand['calibration']>
}
const radiance = { scale: 0.001, offset: 0, unit: 'W/(m² sr µm)' }
const fraction = { scale: 0.0001, offset: 0 }
const specs: readonly BandSpec[] = [
  ...colors.map(
    (color, i): BandSpec => ({ id: `SR_B${i + 1}`, key: `BAND_${i + 1}`, type: 'uint16', color }),
  ),
  { id: 'QA_PIXEL', key: 'QUALITY_L1_PIXEL', type: 'uint16', color: 'mask' },
  { id: 'QA_RADSAT', key: 'QUALITY_L1_RADIOMETRIC_SATURATION', type: 'uint16', color: 'mask' },
  { id: 'SR_QA_AEROSOL', key: 'QUALITY_L2_AEROSOL', type: 'uint8', color: 'mask' },
  { id: 'ST_B10', key: 'BAND_ST_B10', type: 'uint16', color: 'other' },
  { id: 'ST_TRAD', key: 'THERMAL_RADIANCE', type: 'int16', color: 'other', calibration: radiance },
  { id: 'ST_URAD', key: 'UPWELL_RADIANCE', type: 'int16', color: 'other', calibration: radiance },
  { id: 'ST_DRAD', key: 'DOWNWELL_RADIANCE', type: 'int16', color: 'other', calibration: radiance },
  {
    id: 'ST_ATRAN',
    key: 'ATMOSPHERIC_TRANSMITTANCE',
    type: 'int16',
    color: 'other',
    calibration: fraction,
  },
  { id: 'ST_EMIS', key: 'EMISSIVITY', type: 'int16', color: 'other', calibration: fraction },
  { id: 'ST_EMSD', key: 'EMISSIVITY_STDEV', type: 'int16', color: 'other', calibration: fraction },
  {
    id: 'ST_CDIST',
    key: 'CLOUD_DISTANCE',
    type: 'int16',
    color: 'other',
    calibration: { scale: 0.01, offset: 0, unit: 'km' },
  },
  {
    id: 'ST_QA',
    key: 'QUALITY_L2_SURFACE_TEMPERATURE',
    type: 'int16',
    color: 'other',
    calibration: { scale: 0.01, offset: 0, unit: 'K' },
  },
]
// Thematic Mapper and ETM+ have no coastal band. Six is the thermal band.
const thematic: readonly BandSpec[] = [
  ...[1, 2, 3, 4, 5, 7].map(
    (i, j): BandSpec => ({
      id: `SR_B${i}`,
      key: `BAND_${i}`,
      type: 'uint16',
      color: colors[j + 1] ?? 'swir',
    }),
  ),
  { id: 'ST_B6', key: 'BAND_ST_B6', type: 'uint16', color: 'other' },
  ...specs.filter((b) => b.id === 'QA_PIXEL' || (b.id.startsWith('ST_') && b.id !== 'ST_B10')),
]
const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { source, name } = context.primary
    if (!name?.endsWith('_MTL.txt')) return { confidence: 0 }
    const prefix = new TextDecoder().decode(
      await readExactly(source, 0, Math.min(128, source.size), context),
    )
    return { confidence: /^\s*GROUP\s*=\s*LANDSAT_METADATA_FILE\s/u.test(prefix) ? 0.98 : 0 }
  },
  async open(context) {
    const field = fields(await metadataText(context, context.primary))
    const product = (key: string) => field('PRODUCT_CONTENTS', key)
    const projection = (key: string) => field('PROJECTION_ATTRIBUTES', key)
    const id = product('LANDSAT_PRODUCT_ID')
    const match = /^(LC0[89]|LT0[45]|LE07)_(L2SP|L2SR)_\d{6}_\d{8}_\d{8}_02_T[12]$/u.exec(id ?? '')
    const platform = match?.[1]
    const legacy = platform === 'LT04' || platform === 'LT05' || platform === 'LE07'
    if (
      !id ||
      !match ||
      context.primary.name?.split('/').pop() !== `${id}_MTL.txt` ||
      product('PROCESSING_LEVEL') !== match[2] ||
      product('COLLECTION_NUMBER') !== '02' ||
      field('IMAGE_ATTRIBUTES', 'SPACECRAFT_ID') !== `LANDSAT_${platform?.[3]}` ||
      (legacy && field('IMAGE_ATTRIBUTES', 'SENSOR_ID') !== (platform === 'LE07' ? 'ETM' : 'TM')) ||
      (legacy &&
        (product('FILE_NAME_BAND_6') !== undefined ||
          product('FILE_NAME_BAND_ST_B10') !== undefined)) ||
      product('OUTPUT_FORMAT') !== 'GEOTIFF'
    )
      throw unsupportedOperation(
        'Expected Landsat TM, ETM+ or OLI Collection 2 Level-2 GeoTIFF bands',
      )
    const zone = decimal(projection('UTM_ZONE'))
    if (
      projection('MAP_PROJECTION') !== 'UTM' ||
      projection('DATUM') !== 'WGS84' ||
      !Number.isInteger(zone) ||
      zone < 1 ||
      zone > 60 ||
      decimal(projection('GRID_CELL_SIZE_REFLECTIVE')) !== 30
    )
      throw unsupportedOperation('Expected 30 m WGS84 UTM Landsat bands')
    const width = decimal(projection('REFLECTIVE_SAMPLES')),
      height = decimal(projection('REFLECTIVE_LINES'))
    const resolve = productFiles(context)
    const docs: GeoRasterDocument[] = []
    const close = async () => {
      for (const doc of docs.splice(0)) await doc.close?.()
    }
    const bands: OpticalBand[] = []
    let epsg: number | undefined
    let registration: OpticalBand['registration']
    try {
      for (const spec of legacy ? thematic : specs) {
        const { id: bandId, key, type, color } = spec
        const reflectance = bandId.startsWith('SR_B')
        const filename = product(`FILE_NAME_${key}`)
        if (filename === undefined) continue
        if (filename !== `${id}_${bandId}.TIF`)
          throw invalidInput('Landsat band name disagrees with product')
        const file = await resolve(filename, !reflectance)
        if (!file) continue
        const declared = product(`DATA_TYPE_${key}`)
        if ((!reflectance || declared !== undefined) && declared !== type.toUpperCase())
          throw invalidInput(`Expected Landsat ${type} ${bandId}`)
        if (
          bandId.startsWith('ST_') &&
          (match[2] !== 'L2SP' ||
            decimal(projection('GRID_CELL_SIZE_THERMAL')) !== 30 ||
            decimal(projection('THERMAL_SAMPLES')) !== width ||
            decimal(projection('THERMAL_LINES')) !== height)
        )
          throw invalidInput('Landsat thermal grid disagrees with product')
        const noData = color === 'mask' ? undefined : type === 'int16' ? -9999 : 0
        let calibration = spec.calibration
        if (reflectance || bandId === 'ST_B10' || bandId === 'ST_B6') {
          const quantity = reflectance ? 'REFLECTANCE' : 'TEMPERATURE'
          const group = `LEVEL2_SURFACE_${quantity}_PARAMETERS`
          const scale = decimal(field(group, `${quantity}_MULT_${key}`))
          const offset = decimal(field(group, `${quantity}_ADD_${key}`))
          if (!(scale > 0)) throw invalidInput('Invalid Landsat calibration scale')
          calibration = reflectance ? { scale, offset } : { scale, offset, unit: 'K' }
        }
        const doc = await geoTiffReader.open({
          primary: file,
          ...(context.signal ? { signal: context.signal } : {}),
        })
        docs.push(doc)
        const first = doc.datasets[0]
        if (doc.datasets.length !== 1 || !first)
          throw invalidInput('Expected one registered Landsat image')
        const {
          grid,
          spatialReference,
          sampleType,
          levels,
          bands: channels,
          axes,
        } = first.descriptor
        const level = levels[0]
        if (
          !level ||
          grid.width !== width ||
          grid.height !== height ||
          sampleType !== type ||
          channels.length !== 1 ||
          axes.length ||
          grid.pixelRegistration === 'unknown' ||
          (registration !== undefined && registration !== grid.pixelRegistration) ||
          (grid.noData.kind !== 'none' &&
            (grid.noData.kind !== 'scalar' || grid.noData.value !== noData))
        )
          throw invalidInput('Landsat band layout disagrees with metadata')
        const code = spatialReference.code
        if (
          spatialReference.authority !== 'EPSG' ||
          (code !== 32600 + zone && code !== 32700 + zone) ||
          (epsg !== undefined && code !== epsg)
        )
          throw invalidInput('Landsat UTM zone mismatch')
        epsg = code
        registration = grid.pixelRegistration
        const shift = registration === 'pixel-is-point' ? 0 : 0.5
        const [a, b, c, d, e, f] = grid.pixelToWorld
        if (a !== 30 || b !== 0 || d !== 0 || e !== -30)
          throw invalidInput('Invalid Landsat pixel steps')
        for (const [corner, x, y] of [
          ['UL', 0, 0],
          ['UR', width - 1, 0],
          ['LL', 0, height - 1],
          ['LR', width - 1, height - 1],
        ] as const) {
          const coordinate = (axis: string) =>
            decimal(projection(`CORNER_${corner}_PROJECTION_${axis}_PRODUCT`))
          if (
            Math.abs(coordinate('X') - (c + 30 * (x + shift))) > 0.001 ||
            Math.abs(coordinate('Y') - (f - 30 * (y + shift))) > 0.001
          )
            throw invalidInput('Landsat MTL centers disagree with GeoTIFF edges')
        }
        const ds = await doc.openDataset(first.id)
        bands.push({
          id: bandId,
          dataset: nativePlane(ds.scientificDataset, noData),
          ...(noData === undefined ? {} : { noData }),
          resources: [context.primary, file],
          spatialReference,
          transform: grid.pixelToWorld,
          storage: level.storage,
          color,
          registration,
          ...(calibration ? { calibration } : {}),
        })
      }
      return await opticalDocument(
        context,
        descriptor,
        bands,
        {
          productId: id,
          ...(legacy ? { sensor: platform === 'LE07' ? 'ETM' : 'TM' } : {}),
          valueDomain: 'raw digital numbers',
          calibrationApplied: false,
        },
        close,
      )
    } catch (error) {
      await close()
      throw error
    }
  },
}
export const landsatReader = Object.freeze(reader)
