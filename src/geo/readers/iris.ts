import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../../scientific/dataset.ts'
import { arrayDocument } from '../../scientific/reader.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  type GeoAffineTransform,
  geoRasterSchemaVersion,
  normalizeGeoSpatialReference,
} from '../contracts.ts'
import type { GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/iris',
  version: '1.0.0',
  format: 'Vaisala IRIS CAPPI reflectivity',
  extensions: Object.freeze(['dat']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

const headerBytes = 640
const missing = -9999
const radius = 6371000

function productHeader(v: DataView) {
  // Little-endian product_hdr v8, product_configuration v6.
  return (
    v.getUint16(0, true) === 27 &&
    v.getUint16(2, true) === 8 &&
    v.getUint16(12, true) === 26 &&
    v.getUint16(14, true) === 6 &&
    v.getInt32(16, true) === 320
  )
}

function header(v: DataView, size: number) {
  if (!productHeader(v)) throw unsupportedOperation('Expected an IRIS v8 product header')
  // Offsets are relative to the file. The configuration starts at 12
  // and product_end at 332. Only one unextended DB_DBZ plane is validated.
  if (
    v.getUint16(24, true) !== 3 ||
    v.getUint16(142, true) !== 2 ||
    v.getUint16(156, true) !== 2 ||
    v.getInt32(120, true) !== 1 ||
    v.getInt16(618, true) !== 0 ||
    v.getUint32(632, true) !== 0
  )
    throw unsupportedOperation(
      'Expected single-level IRIS CAPPI byte reflectivity without extensions',
    )
  const width = v.getInt32(112, true)
  const height = v.getInt32(116, true)
  if (width < 1 || height < 1) throw invalidInput('Invalid IRIS dimensions')
  if (width > 1048576 || height > 1048576 || width * height > 2147483647 - headerBytes)
    throw limitExceeded('IRIS grid exceeds the dimension or product size limit')
  if (v.getInt32(4, true) !== size || size !== headerBytes + width * height)
    throw invalidInput('IRIS product length does not match the plane')

  const earth = v.getUint32(552, true)
  if (
    v.getUint8(158) !== 1 ||
    (earth !== 0 && earth !== radius * 100) ||
    v.getUint32(556, true) !== 0 ||
    v.getUint32(544, true) !== 0 ||
    v.getUint32(548, true) !== 0 ||
    v.getUint32(572, true) !== 0 ||
    v.getUint32(576, true) !== 0
  )
    throw unsupportedOperation('Expected IRIS spherical Mercator with a zero projection reference')

  // Match GDAL's IRIS binary angle convention and signed longitude wrap.
  const angle = (2 * Math.PI) / 0xffffffff
  const lat = v.getUint32(440, true) * angle
  let lon = v.getUint32(444, true) * angle
  if (lon > Math.PI) lon -= 2 * Math.PI
  const xStep = v.getInt32(100, true) / 100
  const yStep = v.getInt32(104, true) / 100
  const xLocation = v.getInt32(124, true) / 1000
  const yLocation = v.getInt32(128, true) / 1000
  if (
    xStep <= 0 ||
    yStep <= 0 ||
    xLocation < 0 ||
    xLocation > width ||
    yLocation < 0 ||
    yLocation > height
  )
    throw invalidInput('Invalid IRIS spacing or reference pixel')
  if (lat + yStep / radius >= Math.PI / 2 || xStep / radius >= Math.PI / 2)
    throw unsupportedOperation('IRIS requires a northern grid away from the pole')

  // Project one eastward great-circle step and one northward step at
  // the center. Header spacing is ground distance, not Mercator distance.
  const north = radius * Math.asinh(Math.tan(lat))
  const dx = radius * Math.atan(Math.tan(xStep / radius) / Math.cos(lat))
  const dy = radius * Math.asinh(Math.tan(lat + yStep / radius)) - north
  const left = radius * lon - xLocation * dx
  if (left < -Math.PI * radius || left + width * dx > Math.PI * radius)
    throw unsupportedOperation('IRIS grids crossing the antimeridian are unsupported')
  const transform: GeoAffineTransform = [dx, 0, left, 0, -dy, north + yLocation * dy]
  return {
    width,
    height,
    transform,
    metadata: {
      product: 'CAPPI',
      dataType: 'DB_DBZ',
      heightAboveReferenceMetres: v.getInt32(180, true) / 100,
      radiusMetres: radius,
      xStepMetres: xStep,
      yStepMetres: yStep,
      xLocation,
      yLocation,
      centerLatitudeDegrees: (lat * 180) / Math.PI,
      centerLongitudeDegrees: (lon * 180) / Math.PI,
      missingCode: 0,
      unscannedCode: 255,
      saturationCode: 254,
      storageOrder: 'south-first',
    },
  }
}

function reflectivity(source: ImageSource, cols: number, rows: number): ScientificDataset {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: cols, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: rows, coordinates: { type: 'index' } },
    ],
    components: [{ id: 'reflectivity', kind: 'scalar', unit: 'dBZ' }],
    sampleType: 'float32',
    noDataValue: missing,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const format = Object.freeze({ sampleType: 'float32' as const, channels: 1, planar: false })
  return {
    descriptor,
    async *readPlane(request) {
      const { x, y, width, height } = normalizeScientificPlaneReadRequest(descriptor, request)
      const stride = width * 4
      if (stride * height > 64 * 1024 * 1024) throw limitExceeded('IRIS plane exceeds 64 MiB')
      const blockRows = Math.min(32, Math.floor(4194304 / stride))
      for (let top = y; top < y + height; top += blockRows) {
        throwIfAborted(request.signal)
        const count = Math.min(blockRows, y + height - top)
        const data = new Uint8Array(stride * count)
        const out = new DataView(data.buffer)
        for (let row = 0; row < count; row++) {
          const start = headerBytes + (rows - 1 - top - row) * cols + x
          const input = await readExactly(source, start, width, request)
          throwIfAborted(request.signal)
          // IRIS Programming Guide 4.4.31. Product codes 0 and 255 are
          // missing and unscanned respectively. 254 is a valid lower bound.
          for (let i = 0, pos = row * stride; i < width; i++, pos += 4) {
            const code = input[i] ?? 0
            out.setFloat32(pos, code === 0 || code === 255 ? missing : (code - 64) * 0.5)
          }
        }
        yield { x, y: top, width, height: count, stride, format, data }
      }
    },
  }
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    throwIfAborted(context.signal)
    const { source } = context.primary
    if (source.size < headerBytes) return { confidence: 0 }
    const b = await readExactly(source, 0, 20, context)
    return { confidence: productHeader(new DataView(b.buffer, b.byteOffset, b.length)) ? 0.98 : 0 }
  },
  async open(context) {
    throwIfAborted(context.signal)
    const { id, source } = context.primary
    if (source.size < headerBytes) throw invalidInput('Truncated IRIS product header')
    const b = await readExactly(source, 0, headerBytes, context)
    const { width, height, transform, metadata } = header(
      new DataView(b.buffer, b.byteOffset, b.length),
      source.size,
    )
    const arrays = await arrayDocument(
      context,
      descriptor,
      [{ id: 'grid', name: 'Reflectivity', dataset: reflectivity(source, width, height) }],
      metadata,
    )
    const grid = createGeoDatasetFromScientific(await arrays.openDataset('grid'), {
      id: 'grid',
      title: 'Reflectivity',
      pixelRegistration: 'unknown',
      pixelToWorld: transform,
      spatialReference: normalizeGeoSpatialReference({
        schemaVersion: geoRasterSchemaVersion,
        coordinateSystemType: 'projected',
        state: 'incomplete',
        confidence: 0.7,
        name: 'IRIS spherical Mercator',
        horizontalUnit: { name: 'metre', symbol: 'm' },
        formalAxes: [],
        applicationAxes: { x: { name: 'Easting' }, y: { name: 'Northing' } },
        evidence: [
          {
            kind: 'derived',
            sourceId: id,
            locator: 'IRIS product_configuration and product_end',
            metadata: arrays.metadata,
          },
        ],
        diagnostics: [
          {
            severity: 'warning',
            code: 'incomplete-crs',
            path: 'header',
            message: 'The IRIS sphere and projection are known. No geodetic datum is declared.',
          },
        ],
      }),
      sourceFormat: { id: 'iris', name: descriptor.format },
      formatEvidence: arrays.metadata,
      noData: { kind: 'scalar', value: missing },
      bands: [
        {
          sourceComponentIndex: 0,
          name: 'Reflectivity',
          unit: 'dBZ',
          colorInterpretation: 'undefined',
          categorical: false,
          dataType: 'float32',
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
          name: 'Reflectivity',
          descriptor: grid.descriptor,
          diagnostics: grid.descriptor.diagnostics,
        }),
      ]),
      async openDataset(key: string, options?: { readonly signal?: AbortSignal }) {
        throwIfAborted(options?.signal ?? context.signal)
        if (key !== 'grid') throw invalidInput('Unknown IRIS grid')
        return grid
      },
    })
  },
}
export const irisReader = Object.freeze(reader)
