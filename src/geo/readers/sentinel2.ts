import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChildren, xmlLocalName } from '../../xml.ts'
import { xmlRootPrefix } from '../../xml-prefix.ts'
import {
  type GeoColorInterpretation,
  geoRasterSchemaVersion,
  normalizeGeoSpatialReference,
} from '../contracts.ts'
import type { GeoRasterReader } from './index.ts'
import { metadataText, type OpticalBand, opticalDocument, productFiles } from './optical.ts'
import { openSentinelBand } from './sentinel2-jp2.ts'
import { decimal } from './terrain-grid.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/sentinel2',
  version: '1.0.0',
  format: 'Sentinel-2 Level-2A SAFE',
  extensions: Object.freeze(['xml']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ resources: 'companion-set', regionReads: true }),
})

function child(parent: XmlElement, key: string, resolution?: number) {
  const nodes = xmlChildren(parent, key).filter(
    (n) => resolution === undefined || n.attributes.resolution === String(resolution),
  )
  if (nodes.length !== 1 || !nodes[0]) throw invalidInput(`Expected one Sentinel-2 ${key}`)
  return nodes[0]
}
function field(parent: XmlElement, key: string) {
  const e = child(parent, key)
  if (e.children.length || !e.text.trim()) throw invalidInput(`Invalid Sentinel-2 ${key}`)
  return e.text.trim()
}
function document(text: string, name: string) {
  const root = parseXmlDocument(text, { maxCharacters: 2097152, maxElements: 100000 })
  if (xmlLocalName(root.name) !== name) throw invalidInput(`Expected Sentinel-2 ${name}`)
  return root
}
function reference(node: XmlElement, sourceId: string, tile: string) {
  const code = field(node, 'HORIZONTAL_CS_CODE')
  const zone = Number(tile.slice(1, 3))
  const north = /^T\d{2}[N-X]/u.test(tile)
  if (!zone || zone > 60 || code !== `EPSG:${(north ? 32600 : 32700) + zone}`)
    throw unsupportedOperation('Expected Sentinel-2 WGS84 UTM zone matching the granule')
  const unit = { name: 'metre', symbol: 'm' }
  return normalizeGeoSpatialReference({
    schemaVersion: geoRasterSchemaVersion,
    coordinateSystemType: 'projected',
    authority: 'EPSG',
    code: Number(code.slice(5)),
    horizontalUnit: unit,
    formalAxes: [
      { name: 'Easting', direction: 'east', unit, order: 0 },
      { name: 'Northing', direction: 'north', unit, order: 1 },
    ],
    applicationAxes: {
      x: { name: 'Easting', formalAxisIndex: 0 },
      y: { name: 'Northing', formalAxisIndex: 1 },
    },
    evidence: [{ kind: 'sidecar', sourceId, locator: 'Tile_Geocoding.HORIZONTAL_CS_CODE' }],
    state: 'complete',
    confidence: 1,
    diagnostics: [],
  })
}

// BOA offset IDs are zero-based and include B8A and the absent cirrus band B10.
const specs = new Map<string, readonly [number, number, GeoColorInterpretation]>([
  ['B01', [0, 60, 'other']],
  ['B02', [1, 10, 'blue']],
  ['B03', [2, 10, 'green']],
  ['B04', [3, 10, 'red']],
  ['B05', [4, 20, 'other']],
  ['B06', [5, 20, 'other']],
  ['B07', [6, 20, 'other']],
  ['B08', [7, 10, 'nir']],
  ['B8A', [8, 20, 'nir']],
  ['B09', [9, 60, 'other']],
  ['B11', [11, 20, 'swir']],
  ['B12', [12, 20, 'swir']],
])
type BandInfo = Pick<OpticalBand, 'color' | 'noData' | 'calibration' | 'categories'> & {
  type: 'uint8' | 'uint16'
}

function auxiliaryBand(characteristics: XmlElement, kind: string): BandInfo {
  if (kind === 'SCL') {
    const entries = xmlChildren(
      child(characteristics, 'Scene_Classification_List'),
      'Scene_Classification_ID',
    )
    const categories = entries
      .map((n) => ({
        value: decimal(field(n, 'SCENE_CLASSIFICATION_INDEX')),
        label: field(n, 'SCENE_CLASSIFICATION_TEXT'),
      }))
      .sort((a, b) => a.value - b.value)
    if (
      categories.length !== 12 ||
      categories.some((c, i) => c.value !== i) ||
      categories[0]?.label !== 'SC_NODATA'
    )
      throw invalidInput('Invalid Sentinel-2 scene classes')
    return { type: 'uint8', color: 'mask', noData: 0, categories }
  }
  // The QI probability masks are percentages. Zero is a real probability.
  if (kind === 'MSK_CLDPRB' || kind === 'MSK_SNWPRB')
    return { type: 'uint8', color: 'other', calibration: { scale: 1, offset: 0, unit: '%' } }
  const node = child(
    child(characteristics, 'QUANTIFICATION_VALUES_LIST'),
    `${kind}_QUANTIFICATION_VALUE`,
  )
  const q = decimal(node.text.trim())
  const water = kind === 'WVP'
  if (
    node.children.length ||
    !Number.isSafeInteger(q) ||
    q <= 0 ||
    node.attributes.unit !== (water ? 'cm' : 'none')
  )
    throw invalidInput(`Invalid Sentinel-2 ${kind} quantification`)
  return {
    type: 'uint16',
    color: 'other',
    noData: 0,
    calibration: { scale: 1 / q, offset: 0, ...(water ? { unit: 'cm' } : {}) },
  }
}
const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { name, source } = context.primary
    if (name?.split('/').pop() !== 'MTD_MSIL2A.xml') return { confidence: 0 }
    const prefix = xmlRootPrefix(
      new TextDecoder().decode(await readExactly(source, 0, Math.min(source.size, 2048), context)),
    )
    return { confidence: /^<(?:[\w.-]+:)?Level-2A_User_Product[\s>]/u.test(prefix) ? 0.99 : 0 }
  },
  async open(context) {
    const resolve = productFiles(context)
    const product = document(await metadataText(context, context.primary), 'Level-2A_User_Product')
    const general = child(product, 'General_Info')
    const info = child(general, 'Product_Info')
    const uri = field(info, 'PRODUCT_URI')
    const productId =
      /^S2[A-Z]_MSIL2A_(\d{8}T\d{6})_N\d{4}_R\d{3}_(T\d{2}[C-HJ-NP-X][A-HJ-NP-Z]{2})_\d{8}T\d{6}\.SAFE$/u.exec(
        uri,
      )
    if (
      !productId?.[2] ||
      field(info, 'PRODUCT_TYPE') !== 'S2MSI2A' ||
      field(child(info, 'Query_Options'), 'PRODUCT_FORMAT') !== 'SAFE_COMPACT'
    )
      throw unsupportedOperation('Expected Sentinel-2 Level-2A metadata')
    const granule = child(child(child(info, 'Product_Organisation'), 'Granule_List'), 'Granule')
    const granuleId = granule.attributes.granuleIdentifier
    if (!granuleId || granule.attributes.imageFormat !== 'JPEG2000')
      throw unsupportedOperation('Expected one Sentinel-2 JPEG2000 granule')
    const characteristics = child(general, 'Product_Image_Characteristics')
    const missing = xmlChildren(characteristics, 'Special_Values').filter(
      (n) => field(n, 'SPECIAL_VALUE_TEXT') === 'NODATA',
    )
    if (missing.length !== 1 || !missing[0] || field(missing[0], 'SPECIAL_VALUE_INDEX') !== '0')
      throw unsupportedOperation('Expected Sentinel-2 no-data code 0')
    const q = decimal(
      field(child(characteristics, 'QUANTIFICATION_VALUES_LIST'), 'BOA_QUANTIFICATION_VALUE'),
    )
    if (!Number.isSafeInteger(q) || q <= 0) throw invalidInput('Invalid Sentinel-2 quantification')
    const offsets = new Map<number, number>()
    for (const entry of xmlChildren(
      child(characteristics, 'BOA_ADD_OFFSET_VALUES_LIST'),
      'BOA_ADD_OFFSET',
    )) {
      const key = decimal(entry.attributes.band_id),
        value = decimal(entry.text.trim())
      if (
        entry.children.length ||
        !Number.isInteger(key) ||
        key < 0 ||
        key > 12 ||
        offsets.has(key) ||
        !Number.isSafeInteger(value)
      )
        throw invalidInput('Invalid Sentinel-2 reflectance offset')
      offsets.set(key, value)
    }
    let folder: string | undefined
    const files = new Map<string, string>()
    const auxiliary = new Map<string, { filename: string; kind: string; res: number }>()
    function addAuxiliary(kind: string, res: number, filename: string) {
      const key = `${kind}_${res}m`
      if (auxiliary.has(key)) throw invalidInput('Duplicate Sentinel-2 auxiliary band')
      auxiliary.set(key, { kind, res, filename })
    }
    for (const item of xmlChildren(granule, 'IMAGE_FILE')) {
      const path = item.text.trim()
      const m =
        /^GRANULE\/(L2A_(T\d{2}[A-Z]{3})_A\d{6}_\d{8}T\d{6})\/IMG_DATA\/R(10|20|60)m\/(T\d{2}[A-Z]{3})_(\d{8}T\d{6})_([A-Z0-9]{3})_(10|20|60)m$/u.exec(
          path,
        )
      if (
        item.children.length ||
        !m ||
        !m[1] ||
        !m[2] ||
        !m[6] ||
        m[2] !== m[4] ||
        m[3] !== m[7] ||
        (folder && folder !== m[1]) ||
        productId[1] !== m[5] ||
        productId[2] !== m[2] ||
        !granuleId.includes(`_${m[2]}_`)
      )
        throw invalidInput('Mismatched Sentinel-2 image path')
      folder = m[1]
      const id = m[6],
        spec = specs.get(id)
      if (id === 'WVP' || id === 'AOT' || (id === 'SCL' && m[3] !== '10'))
        addAuxiliary(id, Number(m[3]), `${path}.jp2`)
      if (!spec || Number(m[3]) !== spec[1]) continue
      if (files.has(id)) throw invalidInput('Duplicate Sentinel-2 native band')
      files.set(id, `${path}.jp2`)
    }
    if (!folder || !files.size) throw invalidInput('Missing Sentinel-2 native bands')
    const tile = await resolve(`GRANULE/${folder}/MTD_TL.xml`)
    const root = document(await metadataText(context, tile), 'Level-2A_Tile_ID')
    if (field(child(root, 'General_Info'), 'TILE_ID') !== granuleId)
      throw invalidInput('Sentinel-2 tile identifier mismatch')
    const geo = child(child(root, 'Geometric_Info'), 'Tile_Geocoding')
    const spatialReference = reference(geo, tile.id, productId[2])
    for (const qi of xmlChildren(root, 'Quality_Indicators_Info'))
      for (const group of xmlChildren(qi, 'Pixel_Level_QI'))
        for (const item of xmlChildren(group, 'MASK_FILENAME')) {
          const kind = item.attributes.type
          if (kind !== 'MSK_CLDPRB' && kind !== 'MSK_SNWPRB') continue
          const filename = item.text.trim()
          const res = filename.endsWith('_20m.jp2') ? 20 : 60
          if (item.children.length || filename !== `GRANULE/${folder}/QI_DATA/${kind}_${res}m.jp2`)
            throw invalidInput('Mismatched Sentinel-2 probability path')
          addAuxiliary(kind, res, filename)
        }
    const bands: OpticalBand[] = []
    let extent: string | undefined
    const addBand = async (id: string, res: number, filename: string, kind?: string) => {
      const file = await resolve(filename, kind !== undefined)
      if (!file) return
      let details: BandInfo
      if (kind) details = auxiliaryBand(characteristics, kind)
      else {
        const spec = specs.get(id)
        const raw = spec && offsets.get(spec[0])
        if (!spec || raw === undefined) throw invalidInput(`Missing Sentinel-2 ${id} offset`)
        details = {
          type: 'uint16',
          color: spec[2],
          noData: 0,
          calibration: { scale: 1 / q, offset: raw / q },
        }
      }
      const size = child(geo, 'Size', res),
        pos = child(geo, 'Geoposition', res)
      const width = decimal(field(size, 'NCOLS')),
        height = decimal(field(size, 'NROWS'))
      const x = decimal(field(pos, 'ULX')),
        y = decimal(field(pos, 'ULY'))
      const bounds = [x, y, width * res, height * res].join()
      if (
        (extent !== undefined && bounds !== extent) ||
        decimal(field(pos, 'XDIM')) !== res ||
        decimal(field(pos, 'YDIM')) !== -res
      )
        throw invalidInput('Sentinel-2 band grids disagree')
      extent = bounds
      const { type, ...properties } = details
      const image = await openSentinelBand(
        file.source,
        width,
        height,
        type,
        properties.noData,
        { id, filename, granuleId },
        context,
      )
      bands.push({
        ...image,
        id,
        resources: [context.primary, tile, file],
        spatialReference,
        transform: [res, 0, x, 0, -res, y],
        ...properties,
      })
    }
    for (const [id, [, res]] of specs) {
      const filename = files.get(id)
      if (filename) await addBand(id, res, filename)
    }
    for (const [id, { res, filename, kind }] of auxiliary) await addBand(id, res, filename, kind)
    return opticalDocument(context, descriptor, bands, {
      productId: uri,
      granuleId,
      valueDomain: 'raw digital numbers',
      calibrationApplied: false,
    })
  },
}
export const sentinel2Reader = Object.freeze(reader)

export type { Sentinel2StacSceneOptions } from './sentinel2-stac.ts'
export { openSentinel2StacScene } from './sentinel2-stac.ts'
