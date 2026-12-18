import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import {
  arrayDocument,
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificResource,
} from '../../scientific/reader.ts'
import { createContiguousArrayDataset } from '../../scientific/readers/interchange-shared.ts'
import { readExactly } from '../../source.ts'
import {
  type GeoAffineTransform,
  type GeoSpatialReference,
  geoRasterSchemaVersion,
  normalizeGeoSpatialReference,
} from '../contracts.ts'
import { geoCoordinateSystemTypeFromWkt } from '../crs.ts'
import type { GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'
import { decimal, gridSize } from './terrain-grid.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/ehdr',
  version: '1.0.0',
  format: 'EHdr',
  extensions: Object.freeze(['bil']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

async function companion(context: ScientificOpenContext, suffix: 'hdr' | 'prj') {
  const { name } = context.primary
  if (!name || !context.companions || !/^.+\.bil$/iu.test(name)) return undefined
  const stem = normalizeScientificRelativeName(name).slice(0, -3)
  for (const ext of [suffix, suffix.toUpperCase()]) {
    throwIfAborted(context.signal)
    const match = await context.companions.resolve(
      { kind: 'relative-name', name: stem + ext },
      context,
    )
    if (match) return match
  }
  return undefined
}

async function text(resource: ScientificResource, context: ScientificOpenContext) {
  const { source } = resource
  if (source.size > 65536) throw limitExceeded('EHdr sidecar exceeds 64 KiB')
  const value = new TextDecoder().decode(await readExactly(source, 0, source.size, context)).trim()
  if (!value || value.includes('\0')) throw invalidInput('Expected an EHdr text sidecar')
  return value
}

const supported = new Set([
  'NCOLS',
  'NROWS',
  'BYTEORDER',
  'LAYOUT',
  'PIXELTYPE',
  'NBITS',
  'NBANDS',
  'SKIPBYTES',
  'BANDROWBYTES',
  'TOTALROWBYTES',
  'BANDGAPBYTES',
  'XDIM',
  'YDIM',
  'ULXMAP',
  'ULYMAP',
  'XLLCORNER',
  'YLLCORNER',
  'CELLSIZE',
  'NODATA',
  'NODATA_VALUE',
])
function parse(header: string, bytes: number) {
  const fields = new Map<string, string>()
  for (const line of header.split(/[\r\n]+/u)) {
    if (!line.trim()) continue
    const parts = line.trim().toUpperCase().split(/\s+/u)
    const [key, value] = parts
    if (!key || !supported.has(key)) throw unsupportedOperation('Unsupported EHdr field')
    if (parts.length !== 2 || !value || fields.has(key))
      throw invalidInput('Invalid or duplicate EHdr field')
    fields.set(key, value)
  }
  const number = (key: string) => decimal(fields.get(key))
  const width = number('NCOLS'),
    height = number('NROWS')
  const count = gridSize(width, height, 2147483647)
  const order = fields.get('BYTEORDER')
  if (order !== 'I' && order !== 'M' && order !== 'LSBFIRST' && order !== 'MSBFIRST')
    throw unsupportedOperation('Expected explicit EHdr byte order')
  const corner = ['XLLCORNER', 'YLLCORNER', 'CELLSIZE'].some((key) => fields.has(key))
  const center = ['ULXMAP', 'ULYMAP', 'XDIM', 'YDIM'].some((key) => fields.has(key))
  if (corner && center) throw invalidInput('Conflicting EHdr origins')
  // The older GridFloat labels omit sample type and depth. Accept that
  // convention only with a complete corner grid and exact dense byte count.
  const gridFloat =
    corner &&
    (order === 'MSBFIRST' || order === 'LSBFIRST') &&
    !fields.has('NBITS') &&
    !fields.has('PIXELTYPE') &&
    !fields.has('LAYOUT')
  if (
    !gridFloat &&
    (fields.get('PIXELTYPE') !== 'FLOAT' ||
      fields.get('NBITS') !== '32' ||
      fields.get('LAYOUT') !== 'BIL')
  )
    throw unsupportedOperation('Expected a float32 EHdr BIL or GridFloat label')
  if (
    (fields.has('NBANDS') && number('NBANDS') !== 1) ||
    (fields.has('SKIPBYTES') && number('SKIPBYTES') !== 0) ||
    (fields.has('BANDGAPBYTES') && number('BANDGAPBYTES') !== 0) ||
    (fields.has('TOTALROWBYTES') && number('TOTALROWBYTES') !== 4 * width) ||
    (fields.has('BANDROWBYTES') && number('BANDROWBYTES') !== 4 * width)
  )
    throw unsupportedOperation('Expected one tightly packed EHdr band')
  if (count * 4 !== bytes) throw invalidInput('EHdr raster size disagrees with header')
  if (fields.has('NODATA') && fields.has('NODATA_VALUE'))
    throw invalidInput('Ambiguous EHdr no-data')
  const marker = fields.get('NODATA') ?? fields.get('NODATA_VALUE')
  const noData = marker === undefined ? undefined : decimal(marker)
  if (noData !== undefined && !Number.isFinite(Math.fround(noData)))
    throw invalidInput('EHdr no-data exceeds float32')
  let transform: GeoAffineTransform | undefined
  if (corner) {
    const step = number('CELLSIZE')
    transform = [step, 0, number('XLLCORNER'), 0, -step, number('YLLCORNER') + height * step]
  } else if (center) {
    const dx = number('XDIM'),
      dy = number('YDIM')
    transform = [dx, 0, number('ULXMAP') - dx / 2, 0, -dy, number('ULYMAP') + dy / 2]
  }
  if (
    transform &&
    (!(transform[0] > 0) || !(transform[4] < 0) || !transform.every(Number.isFinite))
  )
    throw invalidInput('Invalid EHdr cell spacing')
  return {
    width,
    height,
    little: order === 'I' || order === 'LSBFIRST',
    gridFloat,
    noData,
    transform,
    origin: corner ? 'lower-left-corner' : center ? 'upper-left-center' : 'none',
  }
}

function reference(
  hdr: ScientificResource,
  prj: ScientificResource | undefined,
  wkt: string | undefined,
): GeoSpatialReference {
  return normalizeGeoSpatialReference({
    schemaVersion: geoRasterSchemaVersion,
    coordinateSystemType: geoCoordinateSystemTypeFromWkt(wkt),
    applicationAxes: { x: { name: 'X' }, y: { name: 'Y' } },
    formalAxes: [],
    evidence: [
      {
        kind: 'sidecar',
        sourceId: hdr.id,
        locator: hdr.name ?? hdr.id,
        citation: 'EHdr grid geometry',
      },
      ...(prj && wkt
        ? [
            {
              kind: 'sidecar' as const,
              sourceId: prj.id,
              locator: prj.name ?? prj.id,
              metadata: normalizeScientificMetadataObject({ originalWkt: wkt }),
            },
          ]
        : []),
    ],
    state: wkt ? 'incomplete' : 'unknown',
    diagnostics: [
      {
        severity: 'warning',
        code: wkt ? 'incomplete-crs' : 'unknown-crs',
        message: wkt
          ? 'The PRJ text is preserved without resolving its datum or authority.'
          : 'No EHdr coordinate reference was supplied.',
      },
    ],
  })
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const hdr = await companion(context, 'hdr')
    if (!hdr) return { confidence: 0 }
    const prefix = new TextDecoder().decode(
      await readExactly(hdr.source, 0, Math.min(4096, hdr.source.size), context),
    )
    const matches =
      !/^\s*ENVI\b/iu.test(prefix) &&
      /^\s*NCOLS\s+\d+/imu.test(prefix) &&
      /^\s*NROWS\s+\d+/imu.test(prefix) &&
      /^\s*BYTEORDER\s+/imu.test(prefix)
    return { confidence: matches ? 0.98 : 0 }
  },
  async open(context) {
    throwIfAborted(context.signal)
    const hdr = await companion(context, 'hdr')
    if (!hdr) throw invalidInput('EHdr needs a named BIL file and matching HDR sidecar')
    const { width, height, little, gridFloat, transform, noData, origin } = parse(
      await text(hdr, context),
      context.primary.source.size,
    )
    const prj = await companion(context, 'prj')
    const wkt = prj ? await text(prj, context) : undefined
    if (wkt && wkt.length > 4096) throw limitExceeded('EHdr PRJ exceeds 4,096 characters')
    const byteOrder = little ? 'little-endian' : 'big-endian'
    const metadata = normalizeScientificMetadataObject({
      origin,
      byteOrder,
      gridFloat,
      ...(wkt ? { originalWkt: wkt } : {}),
    })
    const dataset = createContiguousArrayDataset({
      source: context.primary.source,
      sourceSampleType: 'float32',
      sourceLittleEndian: little,
      dataOffset: 0,
      axes: [
        { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
        { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
      ],
      components: [{ id: 'value', kind: 'scalar' }],
      ...(noData === undefined ? {} : { noDataValue: noData }),
      limits: { maxRegionBytes: 67108864, maxReadOperations: 1048576, rowsPerBlock: 32 },
      metadata,
    })
    const id = transform ? 'grid' : 'band-1'
    const resources = prj ? [context.primary, hdr, prj] : [context.primary, hdr]
    const arrays = await arrayDocument(
      context,
      descriptor,
      [{ id, name: descriptor.format, dataset, resources }],
      metadata,
    )
    const base = { reader: arrays.reader, format: descriptor.format, metadata }
    if (!transform)
      return Object.freeze({
        ...base,
        pixelSpace: arrays,
        datasets: Object.freeze([]),
        async openDataset() {
          throw invalidInput('EHdr raster has no map grid. Read pixelSpace instead.')
        },
      })
    const grid = createGeoDatasetFromScientific(await arrays.openDataset(id), {
      id,
      pixelRegistration: 'pixel-is-area',
      pixelToWorld: transform,
      spatialReference: reference(hdr, prj, wkt),
      sourceFormat: { id: 'ehdr', name: descriptor.format },
      formatEvidence: metadata,
      ...(noData === undefined ? {} : { noData: { kind: 'scalar', value: noData } }),
      bands: [
        {
          name: 'Value',
          sourceComponentIndex: 0,
          dataType: 'float32',
          colorInterpretation: 'undefined',
          categorical: false,
          ...(noData === undefined ? {} : { noData }),
        },
      ],
      storage: { organization: 'contiguous', byteOrder, compression: 'none', metadata },
    })
    return Object.freeze({
      ...base,
      datasets: Object.freeze([
        Object.freeze({
          id,
          name: descriptor.format,
          descriptor: grid.descriptor,
          diagnostics: grid.descriptor.diagnostics,
        }),
      ]),
      async openDataset(key: string, options?: { readonly signal?: AbortSignal }) {
        throwIfAborted(options?.signal ?? context.signal)
        if (key !== id) throw invalidInput('Unknown EHdr grid')
        return grid
      },
    })
  },
}
export const ehdrReader = Object.freeze(reader)
