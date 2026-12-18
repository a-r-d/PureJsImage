import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../../scientific/dataset.ts'
import { arrayDocument } from '../../scientific/reader.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { geoRasterSchemaVersion, normalizeGeoSpatialReference } from '../contracts.ts'
import type { GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'
import { ascii, gridReference, gridSize } from './terrain-grid.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/usgsdem',
  version: '1.0.0',
  format: 'USGS DEM',
  extensions: Object.freeze(['dem']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})
const missing = -32767

// Record fields have fixed widths and may use Fortran D exponents.
function numberAt(record: string, offset: number, width = 24) {
  const field = record
    .slice(offset, offset + width)
    .trim()
    .replace(/[dD]/u, 'E')
  if (
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(field) ||
    !Number.isFinite(Number(field))
  )
    throw invalidInput('Invalid USGS DEM number')
  return Number(field)
}
function integer(record: string, offset: number, width = 6) {
  const field = record.slice(offset, offset + width).trim()
  if (!/^[+-]?\d+$/u.test(field)) throw invalidInput('Invalid USGS DEM integer')
  return Number(field)
}
function checkEnd(bytes: Uint8Array, end: number, size: number) {
  if ((size > 1024 && bytes[end - 1] !== 10) || (size === 1026 && bytes[end - 2] !== 13))
    throw invalidInput('Inconsistent USGS DEM record separator')
}

function parseHeader(a: string, size: number) {
  if (
    integer(a, 144) !== 1 ||
    integer(a, 150) !== 1 ||
    integer(a, 156) !== 1 ||
    integer(a, 528) !== 2 ||
    integer(a, 534) !== 2 ||
    integer(a, 540) !== 4 ||
    numberAt(a, 786) !== 0 ||
    integer(a, 810) !== 0 ||
    numberAt(a, 840, 12) !== 1 ||
    integer(a, 852) !== 1
  )
    throw unsupportedOperation(
      'Expected level 1 unrotated UTM profiles in whole metres without accuracy records',
    )
  const zone = integer(a, 162)
  if (zone < 1 || zone > 60) throw unsupportedOperation('Expected a northern UTM zone')
  const horizontalDatum = a.slice(890, 892).trim() ? integer(a, 890, 2) : 0
  const verticalDatum = a.slice(888, 890).trim() ? integer(a, 888, 2) : 0
  const width = integer(a, 858),
    dx = numberAt(a, 816, 12),
    dy = numberAt(a, 828, 12)
  const west = numberAt(a, 546),
    south = numberAt(a, 570),
    north = numberAt(a, 618),
    east = numberAt(a, 642)
  if (
    width < 2 ||
    !(dx > 0 && dy > 0 && north > south && east > west && south >= 0) ||
    !Number.isFinite(dx * width)
  )
    throw invalidInput('Invalid USGS DEM dimensions or spacing')
  if (
    numberAt(a, 594) !== west ||
    numberAt(a, 666) !== north ||
    numberAt(a, 690) !== east ||
    numberAt(a, 714) !== south ||
    Math.abs((east - west) / dx - (width - 1)) > 1e-6
  )
    throw unsupportedOperation('Expected a rectangular USGS DEM with regular profile eastings')
  // Projected DEMs align the north and south bounds outwards to the
  // posting interval. Profiles need not fill this entire point grid.
  const bottom = Math.floor(south / dy),
    top = Math.ceil(north / dy)
  const height = top - bottom + 1
  if (!Number.isSafeInteger(top) || !Number.isFinite(top * dy) || height > 4096)
    throw limitExceeded('USGS DEM exceeds the 4096 row limit')
  gridSize(width, height, 2147483647)
  const recordBytes = size / (width + 1)
  if (recordBytes !== 1024 && recordBytes !== 1025 && recordBytes !== 1026)
    throw unsupportedOperation(
      'Expected one 1024-byte record per USGS DEM profile with optional LF or CRLF',
    )
  return {
    width,
    height,
    recordBytes,
    west,
    south,
    north,
    bottomY: bottom * dy,
    top,
    dx,
    dy,
    zone,
    horizontalDatum,
    verticalDatum,
  }
}
type Header = ReturnType<typeof parseHeader>

function reference(id: string, h: Header) {
  const { zone, horizontalDatum: datum } = h
  const base =
    datum === 3 ? 32600 : datum === 1 && zone <= 22 ? 26700 : datum === 4 && zone <= 23 ? 26900 : 0
  if (!base) return gridReference(id, descriptor.format)
  const unit = { name: 'metre', symbol: 'm' }
  const name = datum === 1 ? 'NAD27' : datum === 4 ? 'NAD83' : 'WGS 84'
  return normalizeGeoSpatialReference({
    schemaVersion: geoRasterSchemaVersion,
    coordinateSystemType: 'projected',
    state: 'complete',
    authority: 'EPSG',
    name: `${name} / UTM zone ${zone}N`,
    code: base + zone,
    horizontalUnit: unit,
    formalAxes: [
      { name: 'Easting', direction: 'east', unit, order: 0 },
      { name: 'Northing', direction: 'north', unit, order: 1 },
    ],
    applicationAxes: {
      x: { name: 'Easting', formalAxisIndex: 0 },
      y: { name: 'Northing', formalAxisIndex: 1 },
    },
    evidence: [{ kind: 'embedded', sourceId: id, locator: 'USGS DEM Type A' }],
    diagnostics: [],
  })
}

function elevation(bytes: Uint8Array, offset: number) {
  const end = offset + 6
  while (offset < end && bytes[offset] === 32) offset++
  const negative = bytes[offset] === 45
  if (negative || bytes[offset] === 43) offset++
  if (offset >= end) throw invalidInput('Missing USGS DEM elevation')
  let value = 0
  for (; offset < end; offset++) {
    const digit = (bytes[offset] ?? 0) - 48
    if (digit < 0 || digit > 9) throw invalidInput('Invalid USGS DEM elevation')
    value = value * 10 + digit
  }
  if (value > (negative ? 32768 : 32767)) throw invalidInput('USGS DEM elevation exceeds int16')
  return negative ? -value : value
}

function heights(source: ImageSource, h: Header): ScientificDataset {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: h.width, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: h.height, coordinates: { type: 'index' } },
    ],
    components: [{ id: 'elevation', kind: 'scalar' }],
    sampleType: 'int16',
    noDataValue: missing,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const format = Object.freeze({ sampleType: 'int16', channels: 1, planar: false })
  return {
    descriptor,
    async *readPlane(request) {
      const region = normalizeScientificPlaneReadRequest(descriptor, request)
      const { y, height, signal } = region
      const end = region.x + region.width
      const options = signal ? { signal } : {}
      for (let x = region.x; x < end; x += 64) {
        throwIfAborted(signal)
        const width = Math.min(64, end - x)
        const bytes = await readExactly(
          source,
          (x + 1) * h.recordBytes,
          width * h.recordBytes,
          options,
        )
        const data = new Uint8Array(width * height * 2)
        const out = new DataView(data.buffer)
        for (let i = 0; i < width * height; i++) out.setInt16(i * 2, missing)
        for (let col = 0; col < width; col++) {
          const pos = col * h.recordBytes
          checkEnd(bytes, pos + h.recordBytes, h.recordBytes)
          const b = ascii(bytes.subarray(pos, pos + 144))
          if (integer(b, 0) !== 1 || integer(b, 6) !== x + col + 1 || integer(b, 18) !== 1)
            throw invalidInput('Invalid USGS DEM profile index')
          const count = integer(b, 12)
          if (count > 146 || numberAt(b, 72) !== 0)
            throw unsupportedOperation(
              'Expected single-record profiles with zero local datum offset',
            )
          const delta = (numberAt(b, 24) - h.west) / h.dx
          const startY = numberAt(b, 48)
          // Match GDAL's rounding of the distance from the southern
          // grid point. Dividing an absolute northing can shift ties.
          const first = h.height - 1 - Math.floor((startY - h.bottomY) / h.dy + 0.5)
          if (
            count < 1 ||
            Math.abs(delta - (x + col)) > 1e-6 ||
            startY < h.south - 1e-6 * h.dy ||
            startY + (count - 1) * h.dy > h.north + 1e-6 * h.dy ||
            first >= h.height ||
            first < count - 1
          )
            throw invalidInput('USGS DEM profile outside grid')
          // Type B elevations run from the southernmost point northwards.
          const start = Math.max(0, first - (y + height - 1))
          const stop = Math.min(count, first - y + 1)
          for (let j = start; j < stop; j++) {
            const value = elevation(bytes, pos + 144 + 6 * j)
            out.setInt16(2 * ((first - j - y) * width + col), value)
          }
        }
        yield { x, y, width, height, stride: width * 2, format, data }
      }
    },
  }
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    throwIfAborted(context.signal)
    const { source, name } = context.primary
    if (!name?.toLowerCase().endsWith('.dem') || source.size < 2048) return { confidence: 0 }
    const head = ascii(await readExactly(source, 144, 24, context))
    return { confidence: /^ {5}[123] {5}[12] {5}[01] {3,5}-?\d{1,2}$/u.test(head) ? 0.96 : 0 }
  },
  async open(context) {
    throwIfAborted(context.signal)
    const { source, id } = context.primary
    if (source.size < 2048) throw invalidInput('Incomplete USGS DEM records')
    const h = parseHeader(ascii(await readExactly(source, 0, 1024, context)), source.size)
    const separator = h.recordBytes - 1024
    if (separator)
      checkEnd(await readExactly(source, 1024, separator, context), separator, h.recordBytes)
    const { width, height, zone, horizontalDatum, verticalDatum, recordBytes } = h
    const arrays = await arrayDocument(
      context,
      descriptor,
      [{ id: 'grid', name: 'Elevation', dataset: heights(source, h) }],
      { width, height, zone, horizontalDatum, verticalDatum, recordBytes },
    )
    const grid = createGeoDatasetFromScientific(await arrays.openDataset('grid'), {
      id: 'grid',
      title: 'Elevation',
      pixelRegistration: 'pixel-is-point',
      pixelToWorld: [h.dx, 0, h.west, 0, -h.dy, h.top * h.dy],
      spatialReference: reference(id, h),
      sourceFormat: { id: 'usgsdem', name: descriptor.format },
      formatEvidence: arrays.metadata,
      noData: { kind: 'scalar', value: missing },
      bands: [
        {
          sourceComponentIndex: 0,
          name: 'Elevation',
          unit: 'm',
          colorInterpretation: 'elevation',
          categorical: false,
          dataType: 'int16',
          noData: missing,
        },
      ],
      storage: {
        organization: 'contiguous',
        byteOrder: 'not-applicable',
        compression: 'none',
        metadata: arrays.metadata,
      },
    })
    return Object.freeze({
      reader: arrays.reader,
      format: descriptor.format,
      metadata: arrays.metadata,
      datasets: Object.freeze([
        Object.freeze({
          id: 'grid',
          name: 'Elevation',
          descriptor: grid.descriptor,
          diagnostics: grid.descriptor.diagnostics,
        }),
      ]),
      async openDataset(key: string, options?: { readonly signal?: AbortSignal }) {
        throwIfAborted(options?.signal ?? context.signal)
        if (key !== 'grid') throw invalidInput('Unknown USGS DEM grid')
        return grid
      },
    })
  },
}
export const usgsDemReader = Object.freeze(reader)
