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
import { metadataText, opticalDocument, type OpticalBand, productFiles } from './optical.ts'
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
function nativePlane(image: ScientificDataset, quality: boolean): ScientificDataset {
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
    sampleType: 'uint16',
    components: d.components,
    ...(quality ? {} : { noDataValue: 0 }),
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

const colors: readonly GeoColorInterpretation[] = [
  'other',
  'blue',
  'green',
  'red',
  'nir',
  'swir',
  'swir',
  'mask',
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
    const match = /^LC0([89])_(L2SP|L2SR)_\d{6}_\d{8}_\d{8}_02_T[12]$/u.exec(id ?? '')
    if (
      !id ||
      !match ||
      context.primary.name?.split('/').pop() !== `${id}_MTL.txt` ||
      product('PROCESSING_LEVEL') !== match[2] ||
      product('COLLECTION_NUMBER') !== '02' ||
      field('IMAGE_ATTRIBUTES', 'SPACECRAFT_ID') !== `LANDSAT_${match[1]}` ||
      product('OUTPUT_FORMAT') !== 'GEOTIFF'
    )
      throw unsupportedOperation('Expected Landsat 8 or 9 Collection 2 Level-2 GeoTIFF bands')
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
      for (const [index, color] of colors.entries()) {
        const n = index + 1
        const quality = color === 'mask'
        const bandId = quality ? 'QA_PIXEL' : `SR_B${n}`
        const filename = product(quality ? 'FILE_NAME_QUALITY_L1_PIXEL' : `FILE_NAME_BAND_${n}`)
        if (filename === undefined) continue
        if (filename !== `${id}_${bandId}.TIF`)
          throw invalidInput('Landsat band name disagrees with product')
        const file = await resolve(filename, quality)
        if (!file) continue
        let calibration: OpticalBand['calibration']
        if (!quality) {
          const scale = decimal(
            field('LEVEL2_SURFACE_REFLECTANCE_PARAMETERS', `REFLECTANCE_MULT_BAND_${n}`),
          )
          const offset = decimal(
            field('LEVEL2_SURFACE_REFLECTANCE_PARAMETERS', `REFLECTANCE_ADD_BAND_${n}`),
          )
          if (!(scale > 0)) throw invalidInput('Invalid Landsat reflectance scale')
          calibration = { scale, offset }
        } else if (product('DATA_TYPE_QUALITY_L1_PIXEL') !== 'UINT16')
          throw invalidInput('Expected Landsat uint16 QA_PIXEL')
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
          sampleType !== 'uint16' ||
          channels.length !== 1 ||
          axes.length ||
          grid.pixelRegistration === 'unknown' ||
          (registration !== undefined && registration !== grid.pixelRegistration) ||
          (grid.noData.kind !== 'none' &&
            (quality || grid.noData.kind !== 'scalar' || grid.noData.value !== 0))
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
          dataset: nativePlane(ds.scientificDataset, quality),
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
        { productId: id, valueDomain: 'raw digital numbers', calibrationApplied: false },
        close,
      )
    } catch (error) {
      await close()
      throw error
    }
  },
}
export const landsatReader = Object.freeze(reader)
